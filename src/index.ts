import { execFile } from "node:child_process"
import { Plugin } from "@opencode/plugin"
import {
  applyReviewed,
  buildPrompt,
  checkSteps,
  DEFAULT_BUDGET,
  extractJson,
  GuideParseError,
  isGuide,
  isSha,
  normalizeSteps,
  parseModel,
  retryPrompt,
  reviewedList,
  type ChangedFile,
  type Guide,
  type ModelRef,
} from "./guide.ts"
import { GuidedDiff } from "./rpc.ts"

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
  id: "guided-diff",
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

    // Review progress lives beside the guide cache, keyed by the same head, so it outlives regenerating the guide.
    const progressKey = (head: string) => `reviewed/${project}/${head}`
    const readReviewed = async (head: string) => reviewedList(await ctx.storage.get(progressKey(head)))
    /** Marks run one at a time per head, so concurrent clicks never lose an update. */
    const marking = new Map<string, Promise<string[]>>()

    const registration = await ctx.rpc.register(GuidedDiff, {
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
        await marking.get(head)?.catch(() => undefined)
        return { reviewed: await readReviewed(head) }
      },

      mark: async (input, context) => {
        const { head, files, reviewed } = input as { head: string; files: string[]; reviewed: boolean }
        if (!isSha(head)) return context.error("invalid_head", "Not a full commit SHA", {})
        const previous = marking.get(head) ?? Promise.resolve([])
        const next = previous
          .catch(() => undefined)
          .then(async () => {
            const list = applyReviewed(await readReviewed(head), files, reviewed)
            await ctx.storage.set(progressKey(head), list)
            return list
          })
        marking.set(head, next)
        void next.finally(() => marking.get(head) === next && marking.delete(head)).catch(() => undefined)
        const list = await next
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
