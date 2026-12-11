import { execFile } from "node:child_process"
import { Plugin } from "@opencode/plugin"
import {
  buildPrompt,
  checkSteps,
  DEFAULT_BUDGET,
  extractJson,
  GuideParseError,
  isGuide,
  normalizeSteps,
  parseModel,
  retryPrompt,
  type ChangedFile,
  type Guide,
  type ModelRef,
} from "./guide.ts"
import { GuidedDiff } from "./rpc.ts"

/**
 * Options in opencode.json:
 *   { "package": "opencode-guided-diff", "options": { "model": "anthropic/claude-haiku-5-5" } }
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

    await ctx.rpc.register(GuidedDiff, {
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
    })
  },
})

class NoChanges extends Error {}

class ModelFailed extends Error {
  constructor(readonly reason: string) {
    super(reason)
  }
}
