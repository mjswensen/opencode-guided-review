import { Rpc } from "@opencode/plugin/rpc"

const empty = { type: "object", additionalProperties: false } as const

const model = {
  type: "object",
  properties: { providerID: { type: "string" }, id: { type: "string" } },
  required: ["providerID", "id"],
  additionalProperties: false,
} as const

/** A `Guide` from `./guide.ts`; narrow it with `isGuide`. */
const guide = { type: "object" } as const

/** A full commit SHA. The server checks the format: the RPC schemas don't allow `pattern`. */
const head = { type: "string" } as const

const files = { type: "array", items: { type: "string" } } as const

const reviewed = {
  type: "object",
  properties: { reviewed: files },
  required: ["reviewed"],
  additionalProperties: false,
} as const

/**
 * The server part implements this; the GUI calls it with `{ location: { directory: session.directory } }`
 * so each call runs in the session's repository.
 */
export const GuidedReview = Rpc.define({
  id: "opencode-guided-review",
  methods: {
    /** The current head commit and its cached guide, if any. Never generates. */
    get: {
      input: empty,
      output: {
        type: "object",
        properties: {
          head: { type: ["string", "null"] },
          guide: { anyOf: [guide, { type: "null" }] },
        },
        required: ["head", "guide"],
        additionalProperties: false,
      },
    },
    /** Returns the cached guide for the head commit, or writes one. `force` writes a new one. */
    generate: {
      input: {
        type: "object",
        properties: { model, force: { type: "boolean" } },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { guide },
        required: ["guide"],
        additionalProperties: false,
      },
      errors: {
        no_head: empty,
        no_changes: empty,
        model_failed: {
          type: "object",
          properties: { reason: { type: "string" } },
          required: ["reason"],
          additionalProperties: false,
        },
      },
    },
    /** The files checked off as reviewed for a head commit. */
    progress: {
      input: {
        type: "object",
        properties: { head },
        required: ["head"],
        additionalProperties: false,
      },
      output: reviewed,
    },
    /** Checks `files` off as reviewed (or clears them) for a head commit, and returns the new list. */
    mark: {
      input: {
        type: "object",
        properties: { head, files, reviewed: { type: "boolean" } },
        required: ["head", "files", "reviewed"],
        additionalProperties: false,
      },
      output: reviewed,
      errors: { invalid_head: empty },
    },
  },
  events: {
    /** Review progress changed for `head`, so other windows can follow. */
    progress: {
      schema: {
        type: "object",
        properties: { head, reviewed: files },
        required: ["head", "reviewed"],
        additionalProperties: false,
      },
    },
  },
})
