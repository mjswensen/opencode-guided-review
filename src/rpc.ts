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

/**
 * The server part implements this; the GUI calls it with `{ location: { directory: session.directory } }`
 * so each call runs in the session's repository.
 */
export const GuidedDiff = Rpc.define({
  id: "guided-diff",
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
  },
  events: {},
})
