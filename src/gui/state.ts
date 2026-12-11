import { createStore } from "solid-js/store"
import type { SessionRef, MountedSession, SetupContext } from "@opencode/plugin/gui"
import { Changes } from "@opencode/plugin/gui/review"
import { applyReviewed, isGuide, parseModel, reviewedList, stepOf, type Guide, type Step } from "../guide.ts"
import { GuidedDiff } from "../rpc.ts"
import type { definition } from "./definition.ts"

export type Ctx = SetupContext<typeof definition>

export type Phase = "idle" | "loading" | "generating" | "error"

/** What the rail knows about one repository directory. */
export interface Entry {
  readonly phase: Phase
  /** The current head commit; undefined before the first load, null without commits. */
  readonly head: string | null | undefined
  /** The newest guide seen here. Its `head` may be older than `head`. */
  readonly guide: Guide | null
  readonly error?: { readonly kind: "no_head" | "no_changes" | "failed"; readonly message: string }
}

const initial: Entry = { phase: "idle", head: undefined, guide: null }

/**
 * Per-window guide state keyed by session directory, and the actions the rail, commands and
 * strip button share.
 */
export function createGuides(ctx: Ctx) {
  const [entries, setEntries] = createStore<Record<string, Entry>>({})
  const changes = ctx.use(Changes)

  const entry = (directory: string): Entry => entries[directory] ?? initial
  const rpc = () => ctx.client.rpc(GuidedDiff)
  const at = (directory: string) => ({ location: { directory } })

  /** Reads the head commit and its cached guide. Keeps an older guide on screen when there is none yet. */
  async function refresh(directory: string) {
    if (entry(directory).phase === "generating") return
    if (entry(directory).head === undefined) setEntries(directory, { ...initial, phase: "loading" })
    try {
      const result = (await rpc().get({}, at(directory))) as { head?: unknown; guide?: unknown }
      const guide = isGuide(result.guide) ? result.guide : null
      setEntries(directory, (current) => ({
        ...(current ?? initial),
        phase: current?.phase === "generating" ? "generating" : "idle",
        head: typeof result.head === "string" ? result.head : null,
        guide: guide ?? current?.guide ?? null,
        error: undefined,
      }))
    } catch (error) {
      setEntries(directory, (current) => ({ ...(current ?? initial), phase: "error", error: failure(error) }))
    }
  }

  /** Returns the cached guide for the head commit, or asks the model for one. */
  async function generate(directory: string, force = false) {
    if (entry(directory).phase === "generating") return
    setEntries(directory, (current) => ({ ...(current ?? initial), phase: "generating", error: undefined }))
    const model = parseModel(ctx.stores.settings.value.model)
    try {
      const result = (await rpc().generate(
        { ...(model ? { model } : {}), ...(force ? { force } : {}) },
        at(directory),
      )) as { guide?: unknown }
      if (!isGuide(result.guide)) throw new Error("The server returned an unexpected guide")
      const guide = result.guide
      setEntries(directory, { phase: "idle", head: guide.head, guide, error: undefined })
    } catch (error) {
      setEntries(directory, (current) => ({ ...(current ?? initial), phase: "error", error: failure(error) }))
    }
  }

  // --- Steps and the review panel -----------------------------------------------------------

  const view = (session: SessionRef) => ctx.stores.view(session)

  const activeStep = (session: MountedSession): Step | undefined => {
    const guide = entry(session.directory).guide
    if (!guide) return undefined
    const id = view(session).value?.step
    return guide.steps.find((step) => step.id === id)
  }

  const setActiveStep = (session: SessionRef, id: string) => {
    if (view(session).value?.step !== id) view(session).set({ step: id })
  }

  /** Paths the review panel can show in its current mode. */
  const reviewable = (session: SessionRef): Set<string> => {
    const live = changes()
    return new Set(live.status === "active" ? live.value.diffs(session).map((diff) => diff.file) : [])
  }

  const reviewActive = (session: SessionRef): string | undefined => {
    const live = changes()
    return live.status === "active" ? live.value.active(session) : undefined
  }

  /** Shows a file in the review panel, or explains why it can't. */
  function showFile(session: SessionRef, file: string) {
    const live = changes()
    if (live.status !== "active") return
    if (!reviewable(session).has(file)) {
      ctx.toast.show({
        title: ctx.t("toast.notInReview.title"),
        description: ctx.t("toast.notInReview.description"),
      })
      return
    }
    live.value.focus(session, file)
  }

  /** Makes the step active and shows its first file the review panel can display. */
  function openStep(session: SessionRef, step: Step) {
    setActiveStep(session, step.id)
    const shown = reviewable(session)
    const first = step.files.find((file) => shown.has(file)) ?? step.files[0]
    if (first) showFile(session, first)
  }

  /** Moves to the next or previous step from the active one (or the one holding the review's file). */
  function moveStep(session: MountedSession, delta: 1 | -1) {
    const guide = entry(session.directory).guide
    if (!guide || guide.steps.length === 0) return
    const current = activeStep(session) ?? stepOf(guide, reviewActive(session))
    const index = current ? guide.steps.indexOf(current) : -1
    const next = guide.steps[Math.min(guide.steps.length - 1, Math.max(0, index + delta))]
    if (next) openStep(session, next)
  }

  // --- Review progress ------------------------------------------------------------------------

  /** Checked-off files per head commit. Absent until loaded. */
  const [progress, setProgress] = createStore<Record<string, readonly string[]>>({})
  /** Marks still in flight per head; server replies only land once the last one settles. */
  const pending = new Map<string, number>()

  const reviewed = (head: string): ReadonlySet<string> => new Set(progress[head] ?? [])

  /** Loads the progress for a guide's head commit. */
  async function loadProgress(directory: string, head: string) {
    try {
      const result = (await rpc().progress({ head }, at(directory))) as { reviewed?: unknown }
      if (!pending.get(head)) setProgress(head, reviewedList(result.reviewed))
    } catch {
      // Keep whatever is on screen; the next load or mark tries again.
    }
  }

  /** Checks `files` off (or clears them) right away, then saves. */
  async function markReviewed(directory: string, head: string, files: readonly string[], done: boolean) {
    if (files.length === 0) return
    setProgress(head, (current) => applyReviewed(current ?? [], files, done))
    pending.set(head, (pending.get(head) ?? 0) + 1)
    let saved: string[] | undefined
    try {
      const result = (await rpc().mark({ head, files: [...files], reviewed: done }, at(directory))) as {
        reviewed?: unknown
      }
      saved = reviewedList(result.reviewed)
    } catch (error) {
      ctx.toast.show({ title: ctx.t("toast.progress.title"), description: failure(error).message })
    } finally {
      const left = (pending.get(head) ?? 1) - 1
      if (left > 0) pending.set(head, left)
      else pending.delete(head)
    }
    if (pending.get(head)) return
    if (saved) setProgress(head, saved)
    else void loadProgress(directory, head)
  }

  // Follow progress saved from other windows.
  rpc().events.on(
    "progress",
    (event) => {
      const data = event.data as { head?: unknown; reviewed?: unknown }
      if (typeof data.head !== "string" || !(data.head in progress) || pending.get(data.head)) return
      setProgress(data.head, reviewedList(data.reviewed))
    },
    { signal: ctx.signal },
  )

  return {
    entry,
    refresh,
    generate,
    reviewed,
    loadProgress,
    markReviewed,
    activeStep,
    setActiveStep,
    reviewable,
    reviewActive,
    showFile,
    openStep,
    moveStep,
    changes,
  }
}

export type Guides = ReturnType<typeof createGuides>

function failure(error: unknown): NonNullable<Entry["error"]> {
  const value = error as { type?: string; message?: string } | undefined
  const message = value?.message || String(error)
  if (value?.type === "no_head") return { kind: "no_head", message }
  if (value?.type === "no_changes") return { kind: "no_changes", message }
  return { kind: "failed", message }
}
