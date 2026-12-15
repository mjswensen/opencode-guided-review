/**
 * Pure guide logic shared by the server part (prompting, parsing) and the GUI (types, lookups).
 * No Node, Solid or OpenCode runtime imports: the GUI bundle includes this file.
 */

/** One changed file as OpenCode's VCS diff reports it. */
export interface ChangedFile {
  readonly file: string
  readonly patch: string
  readonly additions: number
  readonly deletions: number
  readonly status: "added" | "deleted" | "modified"
  /** The server truncated the patch. */
  readonly more?: true
}

export interface ModelRef {
  readonly providerID: string
  readonly id: string
}

export interface Step {
  /** Stable within one guide: `step-1`, `step-2`, …, or `skim`. */
  readonly id: string
  readonly title: string
  readonly explanation: string
  /** Changed files, in reading order. Every changed file belongs to exactly one step. */
  readonly files: readonly string[]
  readonly skim: boolean
}

export interface Guide {
  readonly version: 1
  /** The commit the guide was written for. */
  readonly head: string
  /** The model that wrote it; null when the server default was used. */
  readonly model: ModelRef | null
  readonly createdAt: number
  readonly steps: readonly Step[]
}

export const SKIM_ID = "skim"
export const OTHER_ID = "other"

// ---------------------------------------------------------------------------
// Skim heuristics: files we never send to the model in full and always skim.

const LOCKFILES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lock",
  "bun.lockb",
  "deno.lock",
  "Cargo.lock",
  "Gemfile.lock",
  "poetry.lock",
  "Pipfile.lock",
  "uv.lock",
  "pdm.lock",
  "composer.lock",
  "go.sum",
  "mix.lock",
  "flake.lock",
  "Podfile.lock",
  "Package.resolved",
  "pubspec.lock",
  "gradle.lockfile",
  "packages.lock.json",
])

const GENERATED = [
  /(^|\/)(dist|build|out|vendor|node_modules|\.next|coverage)\//,
  /(^|\/)__snapshots__\//,
  /\.snap$/,
  /\.min\.(js|css)$/,
  /\.map$/,
  /(^|[./_-])generated([./_-]|$)/i,
  /\.g\.(dart|cs)$/,
  /\.pb\.(go|cc|h)$/,
  /_pb2(_grpc)?\.pyi?$/,
  /\.designer\.cs$/,
]

/** Why a file is skimmed without asking the model, or undefined when the model should decide. */
export function autoSkimReason(file: string): "lockfile" | "generated" | undefined {
  const name = file.slice(file.lastIndexOf("/") + 1)
  if (LOCKFILES.has(name)) return "lockfile"
  if (GENERATED.some((pattern) => pattern.test(file))) return "generated"
  return undefined
}

// ---------------------------------------------------------------------------
// Prompt

export interface PromptBudget {
  /** Patch characters per file before it is cut. */
  readonly perFile: number
  /** Patch characters across all files; later files get stats only once it is spent. */
  readonly total: number
}

export const DEFAULT_BUDGET: PromptBudget = { perFile: 6_000, total: 120_000 }

export function buildPrompt(files: readonly ChangedFile[], budget: PromptBudget = DEFAULT_BUDGET): string {
  let remaining = budget.total
  const sections: string[] = []

  for (const file of files) {
    const header = `### ${file.file} (${file.status}, +${file.additions} -${file.deletions})`
    const skim = autoSkimReason(file.file)
    if (skim) {
      sections.push(`${header}\n[${skim}: patch omitted, will be skimmed]`)
      continue
    }
    if (remaining <= 0) {
      sections.push(`${header}\n[patch omitted: diff too large]`)
      continue
    }
    const limit = Math.min(budget.perFile, remaining)
    const cut = file.patch.length > limit
    const patch = cut ? file.patch.slice(0, limit) : file.patch
    remaining -= patch.length
    const note = cut || file.more ? "\n[patch truncated]" : ""
    sections.push(`${header}\n\`\`\`diff\n${patch}\n\`\`\`${note}`)
  }

  return `You are preparing a guided code review. Split the changed files below into an ordered sequence of review steps that a reviewer reads top to bottom.

Rules:
- Every changed file goes in exactly one step, or in "skim". Never list a file twice. Never invent paths; copy them exactly.
- Order steps so each builds on the previous: types, schemas and interfaces first, then core logic, then callers and UI, then tests.
- Group files that implement one idea together. Use 2 to 7 steps; a very small change may need only 1.
- Each step has a "title" of at most 8 words and an "explanation" of one or two plain sentences saying what changed and why it matters. Don't restate file names.
- Put files that only need skimming in "skim": lockfiles, generated code, snapshots, vendored code, pure formatting, and mechanical renames or moves. Files marked as skimmed below must go there.
- "skimNote" is one short sentence describing what is in "skim", or "" when it is empty.

Reply with only a JSON object, no prose and no code fence:
{"steps":[{"title":"...","explanation":"...","files":["path/a.ts"]}],"skim":["package-lock.json"],"skimNote":"..."}

Changed files (${files.length}):

${sections.join("\n\n")}
`
}

export function retryPrompt(previous: string, problem: string): string {
  return `${previous}

Your previous reply could not be used: ${problem}
Reply again with only the JSON object.`
}

// ---------------------------------------------------------------------------
// Parsing and normalization

interface RawStep {
  title?: unknown
  explanation?: unknown
  files?: unknown
}

interface RawGuide {
  steps?: unknown
  skim?: unknown
  skimNote?: unknown
}

export class GuideParseError extends Error {}

/** Extracts the first JSON object from a model reply, tolerating code fences and surrounding prose. */
export function extractJson(text: string): RawGuide {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/)
  const body = fenced ? fenced[1]! : text
  const start = body.indexOf("{")
  const end = body.lastIndexOf("}")
  if (start === -1 || end <= start) throw new GuideParseError("the reply contained no JSON object")
  try {
    const value: unknown = JSON.parse(body.slice(start, end + 1))
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new GuideParseError("the JSON was not an object")
    return value as RawGuide
  } catch (error) {
    if (error instanceof GuideParseError) throw error
    throw new GuideParseError(`the JSON did not parse (${(error as Error).message})`)
  }
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "")

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []

/**
 * Turns a model reply into steps where every changed file appears exactly once:
 * unknown paths are dropped, duplicates keep their first step, auto-skim files always go to Skim,
 * and files the model left out go to an "Other changes" step (or Skim, if they look skimmable).
 */
export function normalizeSteps(raw: RawGuide, changed: readonly string[]): Step[] {
  const known = new Map(changed.map((file) => [stripPrefix(file), file]))
  const resolve = (path: string) => known.get(stripPrefix(path.trim()))
  const placed = new Set<string>()
  const skim: string[] = []

  const take = (path: string): string | undefined => {
    const file = resolve(path)
    if (!file || placed.has(file)) return undefined
    placed.add(file)
    return file
  }

  // Auto-skim files first, so the model cannot pull them into a step.
  for (const file of changed) if (autoSkimReason(file)) take(file) && skim.push(file)

  const steps: Step[] = []
  const rawSteps = Array.isArray(raw.steps) ? (raw.steps as RawStep[]) : []
  for (const rawStep of rawSteps) {
    if (!rawStep || typeof rawStep !== "object") continue
    const files = strings(rawStep.files).flatMap((path) => take(path) ?? [])
    if (files.length === 0) continue
    steps.push({
      id: `step-${steps.length + 1}`,
      title: text(rawStep.title) || `Step ${steps.length + 1}`,
      explanation: text(rawStep.explanation),
      files,
      skim: false,
    })
  }

  for (const path of strings(raw.skim)) {
    const file = take(path)
    if (file) skim.push(file)
  }

  const leftover = changed.filter((file) => !placed.has(file))
  if (leftover.length > 0) {
    steps.push({
      id: OTHER_ID,
      title: "Other changes",
      explanation: "Files the guide did not place in a step.",
      files: leftover,
      skim: false,
    })
  }

  if (skim.length > 0) {
    steps.push({
      id: SKIM_ID,
      title: "Skim",
      explanation: text(raw.skimNote) || "Lockfiles, generated code and mechanical changes.",
      files: skim,
      skim: true,
    })
  }

  return steps
}

/** Rejects replies too poor to keep, so the server can retry once. */
export function checkSteps(steps: readonly Step[], changed: readonly string[]): string | undefined {
  const reviewable = changed.filter((file) => !autoSkimReason(file))
  if (reviewable.length === 0) return undefined
  const other = steps.find((step) => step.id === OTHER_ID)
  if (other && other.files.length === reviewable.length) return "no step listed any of the changed file paths"
  if (other && other.files.length > reviewable.length / 2) {
    return `more than half of the files were left out of the steps, for example ${other.files.slice(0, 3).join(", ")}`
  }
  return undefined
}

/** Diff paths sometimes carry `a/` or `b/` prefixes or a leading `./`. */
function stripPrefix(path: string): string {
  return path.replace(/^\.\//, "").replace(/^[ab]\//, "")
}

// ---------------------------------------------------------------------------
// Lookups used by the rail

export function stepOf(guide: Guide, file: string | undefined): Step | undefined {
  if (!file) return undefined
  return guide.steps.find((step) => step.files.includes(file))
}

export function guideFiles(guide: Guide): string[] {
  return guide.steps.flatMap((step) => step.files)
}

// ---------------------------------------------------------------------------
// Review progress: the files the reviewer has checked off.

export type CheckState = "checked" | "unchecked" | "mixed"

/** A step is checked when all its files are, unchecked when none are, and mixed otherwise. */
export function stepCheckState(step: Step, reviewed: ReadonlySet<string>): CheckState {
  const done = step.files.filter((file) => reviewed.has(file)).length
  if (done === 0) return "unchecked"
  return done === step.files.length ? "checked" : "mixed"
}

/** Marks `files` reviewed or not in `current`, keeping the existing order and adding new files at the end. */
export function applyReviewed(current: readonly string[], files: readonly string[], reviewed: boolean): string[] {
  if (!reviewed) {
    const drop = new Set(files)
    return current.filter((file) => !drop.has(file))
  }
  const next = [...current]
  const seen = new Set(current)
  for (const file of files) {
    if (seen.has(file)) continue
    seen.add(file)
    next.push(file)
  }
  return next
}

/**
 * Saved review progress: for each path, the fingerprints of the diffs the reviewer checked off.
 * A fingerprint is `<base blob>:<head blob>` (`-` when the file is absent on that side), so it names
 * exactly what the file's branch diff showed. A file counts as reviewed at a head when its fingerprint
 * there is in the log: new commits, amends and rebases uncheck only the files whose diff changed.
 */
export type ReviewLog = Readonly<Record<string, readonly string[]>>

/** Fingerprints kept per path, newest first, so switching between branches keeps both reviews. */
export const MAX_FINGERPRINTS = 8

export function fingerprint(baseBlob: string | undefined, headBlob: string | undefined): string {
  return `${baseBlob ?? "-"}:${headBlob ?? "-"}`
}

/** Narrows a stored review log, dropping anything malformed. */
export function reviewLog(value: unknown): ReviewLog {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {}
  const log: Record<string, string[]> = {}
  for (const [path, prints] of Object.entries(value)) {
    const list = reviewedList(prints)
    if (list.length > 0) log[path] = list
  }
  return log
}

/** The files in `current` (path to fingerprint at some head) whose diff there was checked off, in `current`'s order. */
export function reviewedAt(log: ReviewLog, current: ReadonlyMap<string, string>): string[] {
  return [...current].filter(([path, print]) => log[path]?.includes(print)).map(([path]) => path)
}

/**
 * Checks `files` off (or clears them) at the fingerprints in `current`. Files without a fingerprint
 * there are not in the diff and are left alone. Returns a new log.
 */
export function recordReviewed(
  log: ReviewLog,
  current: ReadonlyMap<string, string>,
  files: readonly string[],
  reviewed: boolean,
): ReviewLog {
  const next: Record<string, readonly string[]> = { ...log }
  for (const file of new Set(files)) {
    const print = current.get(file)
    if (!print) continue
    const others = (next[file] ?? []).filter((item) => item !== print)
    const list = reviewed ? [print, ...others].slice(0, MAX_FINGERPRINTS) : others
    if (list.length > 0) next[file] = list
    else delete next[file]
  }
  return next
}

/** A full commit SHA (SHA-1 or SHA-256), safe to use in a storage key. */
export function isSha(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(value)
}

/** Narrows stored or RPC progress to a list of paths. */
export function reviewedList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []
}

export function parseModel(value: string | undefined): ModelRef | undefined {
  if (!value) return undefined
  const slash = value.indexOf("/")
  if (slash <= 0 || slash === value.length - 1) return undefined
  return { providerID: value.slice(0, slash), id: value.slice(slash + 1) }
}

export function formatModel(model: ModelRef): string {
  return `${model.providerID}/${model.id}`
}

/** Narrows the RPC's untyped guide output. */
export function isGuide(value: unknown): value is Guide {
  if (!value || typeof value !== "object") return false
  const guide = value as Partial<Guide>
  return guide.version === 1 && typeof guide.head === "string" && Array.isArray(guide.steps)
}
