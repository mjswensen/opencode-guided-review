import { Schema } from "effect"
import { Plugin, Store } from "@opencode/plugin/gui"
import { en } from "./i18n.ts"

export const definition = Plugin.define({
  stores: {
    /** App-wide preferences. `model` is `provider/id`, or "" for the plugin option / server default. */
    settings: Store.global(Schema.Struct({ model: Schema.String, tipDismissed: Schema.Boolean }), {
      model: "",
      tipDismissed: false,
    }),
    /** The step the user last opened, per session. */
    view: Store.session(Schema.Struct({ step: Schema.String }), { step: "" }),
  },
  i18n: { en },
})
