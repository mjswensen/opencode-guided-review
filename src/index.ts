import { execFile } from "node:child_process"
import { Plugin } from "@opencode/plugin"
import { fingerprints } from "./git.ts"
import {
  buildPrompt,
  checkSteps,
  DEFAULT_BUDGET,
  extractJson,
  GuideParseError,
  guideFiles,
  isGuide,
  isSha,
  normalizeSteps,
  parseModel,
  recordReviewed,
  retryPrompt,
  reviewedAt,
  reviewedList,
  reviewLog,
  type ChangedFile,
  type Guide,
  type ModelRef,
} from "./guide.ts"
import { GuidedReview } from "./rpc.ts"

/**
 * Options in opencode.json:
 *   { "package": "opencode-guided-review", "options": { "model": "anthropic/claude-haiku-5-5" } }
 * The desktop Settings page overrides `model` per call.
 */
interface Options {
  model?: string
  maxPromptChars?: number
}

export default Plugin.define({
  id: "opencode-guided-review",
  async setup(ctx) {
    const options = ctx.options as Options
    const directory = ctx.location.directory
    const project = ctx.location.project.id
    const inflight = new Map<string, Promise<Guide>>()

    const cacheKey = (head: string) => `guide/${project}/${head}`

    const readHead = () =>
      new Promise<string | null>((resolve) => {
        execFile("git", ["rev-parse", "--verify", "--quiet", "HEAD"], { cwd: directory }, (error, stdout) =>
          resolve(error ? null : stdout.trim() || null),
        )
      })

    const cached = async (head: string): Promise<Guide | null> => {
      const value = await ctx.storage.get(cacheKey(head))
      return isGuide(value) ? value : null
    }

    const write = async (head: string, model: ModelRef | undefined, signal: AbortSignal): Promise<Guide> => {
      // Committed changes: the branch's merge base to HEAD. Uncommitted work is not part of the guide.
      const diff = await ctx.vcs.diff({ mode: "committed", context: 3 }, { signal })
      const files = diff.data as readonly ChangedFile[]
      if (files.length === 0) throw new NoChanges()

      const paths = files.map((file) => file.file)
      const budget = options.maxPromptChars
        ? { ...DEFAULT_BUDGET, total: options.maxPromptChars }
        : DEFAULT_BUDGET
      const prompt = buildPrompt(files, budget)

      let attempt = prompt
      let problem = ""
      for (let tries = 0; tries < 2; tries++) {
        const reply = await ctx.experimental.generate.text({ prompt: attempt, model: model ?? null }, { signal })
        try {
          const steps = normalizeSteps(extractJson(reply.text), paths)
          const issue = checkSteps(steps, paths)
          if (!issue) {
            const guide: Guide = { version: 1, head, model: model ?? null, createdAt: Date.now(), steps }
            await ctx.storage.set(cacheKey(head), guide as never)
            return guide
          }
          problem = issue
        } catch (error) {
          if (!(error instanceof GuideParseError)) throw error
          problem = error.message
        }
        attempt = retryPrompt(prompt, problem)
      }
      throw new ModelFailed(problem)
    }

    // Review progress is one log per project of the file diffs checked off (see `ReviewLog`), so a new
    // commit, amend or rebase unchecks only the files whose diff changed.
    const logKey = `review-log/${project}`
    /** Before the log, progress was a list of paths per head commit. Read once, folded into the log, then removed. */
    const legacyKey = (head: string) => `reviewed/${project}/${head}`
    const readLog = async () => reviewLog(await ctx.storage.get(logKey))

    const baseRef = async (): Promise<string | undefined> => {
      try {
        return (await ctx.vcs.base()).data?.ref
      } catch {
        return undefined
      }
    }

    /** Fingerprints at `head` of the guide's files, or of `extra` too when given. */
    const fingerprintsAt = async (head: string, extra: readonly string[] = []) => {
      const guide = await cached(head)
      const files = [...(guide ? guideFiles(guide) : []), ...extra]
      return fingerprints(directory, await baseRef(), head, files)
    }

    /** Log updates run one at a time, so concurrent clicks never lose an update. */
    let queue: Promise<unknown> = Promise.resolve()
    const serial = <T>(task: () => Promise<T>): Promise<T> => {
      const next = queue.catch(() => undefined).then(task)
      queue = next
      return next
    }

    /** Reads the reviewed files at `head`, first folding in any legacy list saved for it. */
    const reviewedFiles = (head: string) =>
      serial(async () => {
        const legacy = await ctx.storage.get(legacyKey(head))
        if (legacy === undefined) return reviewedAt(await readLog(), await fingerprintsAt(head))
        const files = reviewedList(legacy)
        const current = await fingerprintsAt(head, files)
        const log = recordReviewed(await readLog(), current, files, true)
        await ctx.storage.set(logKey, log as never)
        await ctx.storage.remove(legacyKey(head))
        return reviewedAt(log, current)
      })

    const registration = await ctx.rpc.register(GuidedReview, {
      get: async () => {
        const head = await readHead()
        return { head, guide: head ? await cached(head) : null }
      },

      generate: async (input, context) => {
        const { model: requested, force } = (input ?? {}) as { model?: ModelRef; force?: boolean }
        const head = await readHead()
        if (!head) return context.error("no_head", "This repository has no commits yet", {})

        if (!force) {
          const hit = await cached(head)
          if (hit) return { guide: hit }
        }

        // One generation per head at a time, shared by every window that asks.
        let pending = inflight.get(head)
        if (!pending) {
          const model = requested ?? parseModel(options.model)
          const controller = new AbortController()
          pending = write(head, model, controller.signal).finally(() => inflight.delete(head))
          inflight.set(head, pending)
        }

        try {
          return { guide: await pending }
        } catch (error) {
          if (error instanceof NoChanges) {
            return context.error("no_changes", "No committed changes on this branch to guide", {})
          }
          const reason = error instanceof ModelFailed ? error.reason : (error as Error).message
          return context.error("model_failed", `Couldn't write the guide: ${reason}`, { reason })
        }
      },

      progress: async (input) => {
        const { head } = input as { head: string }
        if (!isSha(head)) return { reviewed: [] }
        return { reviewed: await reviewedFiles(head) }
      },

      mark: async (input, context) => {
        const { head, files, reviewed } = input as { head: string; files: string[]; reviewed: boolean }
        if (!isSha(head)) return context.error("invalid_head", "Not a full commit SHA", {})
        await reviewedFiles(head) // folds in any legacy list first
        const list = await serial(async () => {
          const current = await fingerprintsAt(head, files)
          const log = recordReviewed(await readLog(), current, files, reviewed)
          await ctx.storage.set(logKey, log as never)
          return reviewedAt(log, current)
        })
        void registration.events.emit("progress", { head, reviewed: list }).catch(() => undefined)
        return { reviewed: list }
      },
    })
  },
})

class NoChanges extends Error {}

class ModelFailed extends Error {
  constructor(readonly reason: string) {
    super(reason)
  }
}
