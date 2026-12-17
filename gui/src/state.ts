import { applyReviewed, isGuide, parseModel, reviewedList, stepOf, type Guide, type Step } from "../../src/guide.ts"

/** The server part's RPC id (`GuidedReview` in src/rpc.ts). */
const RPC = "opencode-guided-review"

export type Phase = "idle" | "loading" | "generating" | "error"

/** What the rail knows about one repository directory on one server. */
export interface Entry {
  readonly phase: Phase
  /** The current head commit; undefined before the first load, null without commits. */
  readonly head: string | null | undefined
  /** The newest guide seen here. Its `head` may be older than `head`. */
  readonly guide: Guide | null
  readonly error?: { readonly kind: "no_head" | "no_changes" | "failed"; readonly message: string }
}

/** A session, as the guide state addresses it: its server and repository directory. */
export interface Where {
  readonly sessionId: string
  readonly server: string
  readonly directory: string
}

export type Kind = "add" | "del" | "mix"

const initial: Entry = { phase: "idle", head: undefined, guide: null }

class RpcFailure extends Error {
  constructor(
    readonly type: string,
    message: string,
  ) {
    super(message)
  }
}

/**
 * Per-window guide state keyed by server and directory, and the actions the panel, commands and
 * strip button share. Every change fires `changed`, which redraws the window.
 */
export function createGuides(ctx: WindowContext) {
  const { Server, Sessions, Toast, I18n, Store, Diff } = ctx.services
  const changed = ctx.CreateSignal<[]>()

  const settings = Store.Value("settings", { model: "" })
  const view = Store.SessionValue("view", { step: "" })

  const entries = new Map<string, Entry>()
  const keyOf = (where: Where) => `${where.server}\n${where.directory}`
  const entry = (where: Where): Entry => entries.get(keyOf(where)) ?? initial
  const put = (where: Where, update: (current: Entry) => Entry) => {
    entries.set(keyOf(where), update(entry(where)))
    changed.Fire()
  }

  /** The session's server and directory, or undefined while the app doesn't hold it. */
  const where = (sessionId: string): Where | undefined => {
    const session = Sessions.Get(sessionId)
    return session ? { sessionId, server: session.serverId, directory: session.directory } : undefined
  }

  async function call(at: Where, method: string, input: unknown): Promise<unknown> {
    const response = await Server.RpcAsync(RPC, method, input, { server: at.server, directory: at.directory })
    if (response.ok) return (response.json as { output?: unknown } | undefined)?.output
    const body = (response.json ?? {}) as { type?: unknown; message?: unknown }
    throw new RpcFailure(
      typeof body.type === "string" ? body.type : "failed",
      typeof body.message === "string" ? body.message : response.error || response.text || `HTTP ${response.status}`,
    )
  }

  // --- Changes ----------------------------------------------------------------------------------

  /** Per session: the branch's changes, which the panel draws, and the uncommitted ones, which only count. */
  const docs = new Map<string, { branch: DiffDocument; uncommitted: DiffDocument }>()

  function changes(at: Where) {
    let pair = docs.get(at.sessionId)
    if (!pair) {
      pair = {
        branch: Diff.Open({ sessionId: at.sessionId, source: "branch" }),
        uncommitted: Diff.Open({ sessionId: at.sessionId, source: "git" }),
      }
      docs.set(at.sessionId, pair)
      pair.branch.Changed.Connect(() => changed.Fire())
      // A commit changes the uncommitted set, and usually the head: read it again.
      pair.uncommitted.Changed.Connect(() => void refresh(at))
    }
    return pair
  }

  /** Paths the branch diff lists, or undefined while it isn't read yet. */
  function branchFiles(at: Where): Map<string, Kind> | undefined {
    const doc = changes(at).branch
    if (doc.Status() !== "ready") return undefined
    return new Map(doc.Files().map((file) => [file.path, kindOf(file.status)]))
  }

  const uncommitted = (at: Where): number => {
    const doc = changes(at).uncommitted
    return doc.Status() === "ready" ? doc.Files().length : 0
  }

  /** The file the panel's diff shows. */
  const activeFile = (at: Where): string | undefined => changes(at).branch.Active() ?? undefined

  // --- Guides -----------------------------------------------------------------------------------

  /** Reads the head commit and its cached guide. Keeps an older guide on screen when there is none yet. */
  async function refresh(at: Where) {
    if (entry(at).phase === "generating") return
    if (entry(at).head === undefined) put(at, () => ({ ...initial, phase: "loading" }))
    try {
      const result = ((await call(at, "get", {})) ?? {}) as { head?: unknown; guide?: unknown }
      const guide = isGuide(result.guide) ? result.guide : null
      put(at, (current) => ({
        ...current,
        phase: current.phase === "generating" ? "generating" : "idle",
        head: typeof result.head === "string" ? result.head : null,
        guide: guide ?? current.guide,
        error: undefined,
      }))
    } catch (error) {
      put(at, (current) => ({ ...current, phase: "error", error: failure(error) }))
    }
  }

  /** Returns the cached guide for the head commit, or asks the model for one. */
  async function generate(at: Where, force = false) {
    if (entry(at).phase === "generating") return
    put(at, (current) => ({ ...current, phase: "generating", error: undefined }))
    const model = parseModel(settings.Get().model)
    try {
      const result = ((await call(at, "generate", {
        ...(model ? { model } : {}),
        ...(force ? { force } : {}),
      })) ?? {}) as { guide?: unknown }
      if (!isGuide(result.guide)) throw new Error("The server returned an unexpected guide")
      const guide = result.guide
      put(at, () => ({ phase: "idle", head: guide.head, guide, error: undefined }))
    } catch (error) {
      put(at, (current) => ({ ...current, phase: "error", error: failure(error) }))
    }
  }

  // --- Steps --------------------------------------------------------------------------------------

  const activeStep = (at: Where): Step | undefined => {
    const guide = entry(at).guide
    if (!guide) return undefined
    const id = view.Get(at.sessionId).step
    return guide.steps.find((step) => step.id === id)
  }

  const setActiveStep = (at: Where, id: string) => {
    if (view.Get(at.sessionId).step !== id) view.Set(at.sessionId, { step: id })
  }

  /** Shows a file in the panel's diff, or explains why it can't. */
  function showFile(at: Where, file: string) {
    const listed = branchFiles(at)
    if (listed && !listed.has(file)) {
      Toast.Info(I18n.T("toast.notInBranch.title"), I18n.T("toast.notInBranch.description"))
      return
    }
    changes(at).branch.Focus(file)
    changed.Fire()
  }

  /** Makes the step active and shows its first file the branch diff lists. */
  function openStep(at: Where, step: Step) {
    setActiveStep(at, step.id)
    const listed = branchFiles(at)
    const first = step.files.find((file) => !listed || listed.has(file)) ?? step.files[0]
    if (first) showFile(at, first)
  }

  /** Moves to the next or previous step from the active one (or the one holding the shown file). */
  function moveStep(at: Where, delta: 1 | -1) {
    const guide = entry(at).guide
    if (!guide || guide.steps.length === 0) return
    const current = activeStep(at) ?? stepOf(guide, activeFile(at))
    const index = current ? guide.steps.indexOf(current) : -1
    const next = guide.steps[Math.min(guide.steps.length - 1, Math.max(0, index + delta))]
    if (next) openStep(at, next)
  }

  // --- Review progress ----------------------------------------------------------------------------

  /** Checked-off files per head commit. Absent until loaded. */
  const progress = new Map<string, readonly string[]>()
  /** Marks still in flight per head; server replies only land once the last one settles. */
  const pending = new Map<string, number>()
  /** Heads whose progress was asked for, so a redraw asks only once. */
  const requested = new Set<string>()

  const setProgress = (head: string, files: readonly string[]) => {
    progress.set(head, files)
    changed.Fire()
  }

  const reviewed = (head: string): ReadonlySet<string> => new Set(progress.get(head) ?? [])

  /** Loads the progress for a guide's head commit. */
  async function loadProgress(at: Where, head: string) {
    requested.add(head)
    try {
      const result = ((await call(at, "progress", { head })) ?? {}) as { reviewed?: unknown }
      if (!pending.get(head)) setProgress(head, reviewedList(result.reviewed))
    } catch {
      // Keep whatever is on screen; the next load or mark tries again.
    }
  }

  /** Loads a head's progress the first time the panel draws it. */
  function ensureProgress(at: Where, head: string) {
    if (!requested.has(head)) task.defer(() => void loadProgress(at, head))
    requested.add(head)
  }

  /** Checks `files` off (or clears them) right away, then saves. */
  async function markReviewed(at: Where, head: string, files: readonly string[], done: boolean) {
    if (files.length === 0) return
    setProgress(head, applyReviewed(progress.get(head) ?? [], files, done))
    pending.set(head, (pending.get(head) ?? 0) + 1)
    let saved: string[] | undefined
    try {
      const result = ((await call(at, "mark", { head, files: [...files], reviewed: done })) ?? {}) as {
        reviewed?: unknown
      }
      saved = reviewedList(result.reviewed)
    } catch (error) {
      Toast.Error(I18n.T("toast.progress.title"), failure(error).message)
    } finally {
      const left = (pending.get(head) ?? 1) - 1
      if (left > 0) pending.set(head, left)
      else pending.delete(head)
    }
    if (pending.get(head)) return
    if (saved) setProgress(head, saved)
    else void loadProgress(at, head)
  }

  // Follow progress saved from other windows, on any server.
  Server.OnEvent(`rpc.${RPC}.progress`, { server: "*" }).Connect((event) => {
    const data = (event.data ?? {}) as { head?: unknown; reviewed?: unknown }
    if (typeof data.head !== "string" || !progress.has(data.head) || pending.get(data.head)) return
    setProgress(data.head, reviewedList(data.reviewed))
  })

  return {
    changed,
    settings,
    where,
    entry,
    refresh,
    generate,
    changes,
    branchFiles,
    uncommitted,
    activeFile,
    activeStep,
    setActiveStep,
    showFile,
    openStep,
    moveStep,
    reviewed,
    ensureProgress,
    markReviewed,
  }
}

export type Guides = ReturnType<typeof createGuides>

function kindOf(status: string): Kind {
  if (status === "added") return "add"
  if (status === "deleted") return "del"
  return "mix"
}

function failure(error: unknown): NonNullable<Entry["error"]> {
  const message = error instanceof Error ? error.message : String(error)
  const type = error instanceof RpcFailure ? error.type : undefined
  if (type === "no_head") return { kind: "no_head", message }
  if (type === "no_changes") return { kind: "no_changes", message }
  return { kind: "failed", message }
}
