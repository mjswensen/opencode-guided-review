import { GuidePanel } from "./panel.tsx"
import { GuideSettings } from "./settings.tsx"
import { createGuides, type Where } from "./state.ts"

const plugin = require("@opencode/plugin")

/** The panel's id; its tab's key is `opencode-guided-review:guide`. */
const PANEL = "guide"

module.exports = plugin.defineWindow((ctx: WindowContext) => {
  const { I18n, Layout, Sessions } = ctx.services
  const guides = createGuides(ctx)

  /** The Guide button: shows the panel, then loads the cached guide or writes one. */
  const guide = (at: Where) => {
    Layout.OpenPanel(PANEL, { sessionId: at.sessionId, mode: "select" })
    void guides.generate(at)
  }

  /** The routed session, as the guide state addresses it. */
  const routed = (): Where | undefined => {
    const session = Sessions.Routed()
    return session ? guides.where(session.id) : undefined
  }

  ctx.AddPanel({
    id: PANEL,
    title: I18n.T("title"),
    icon: "checklist",
    // The rail sits beside its diff, so ask for room.
    wide: true,
    launcher: false,
    mobile: { title: I18n.T("title"), order: 46, kind: "menu", icon: "checklist" },
    render: (_view, props) => GuidePanel(ctx, guides, props),
    onFocus: (props) => {
      const at = guides.where(props.sessionId)
      if (at) void guides.refresh(at)
    },
  })

  // The Guide button at the end of the side region's tab strip.
  ctx.AddSlot({
    id: "guide-button",
    at: "session.panel.end",
    render: (_view, props) => {
      const at = props.sessionId ? guides.where(props.sessionId) : undefined
      if (!at) return null
      if (guides.entry(at).phase === "generating") return <loader size={14} help={I18n.T("rail.generating")} />
      return (
        <iconButton
          icon="checklist"
          size="small"
          label={I18n.T("command.guide")}
          help={I18n.T("command.guide")}
          keybind={`${ctx.id}.guide`}
          pressed={Layout.PanelState(PANEL, at.sessionId) === "visible"}
          onPress={() => guide(at)}
        />
      )
    },
  })

  ctx.AddMenuItem({
    menu: "session.panel",
    id: PANEL,
    title: I18n.T("menu.open"),
    icon: "checklist",
    keybind: `${ctx.id}.guide`,
    opened: (sessionId) => Layout.PanelState(PANEL, sessionId) !== "closed",
    run: (sessionId) => {
      const at = sessionId ? guides.where(sessionId) : undefined
      if (at) guide(at)
    },
  })

  ctx.AddCommand({
    id: "guide",
    title: I18n.T("command.guide"),
    keywords: "review diff walkthrough steps",
    section: "session",
    requiresSession: true,
    run: () => {
      const at = routed()
      if (at) guide(at)
    },
  })

  for (const [id, delta] of [
    ["next", 1],
    ["previous", -1],
  ] as const) {
    ctx.AddCommand({
      id,
      title: I18n.T(`command.${id}`),
      section: "session",
      requiresSession: true,
      enabled: () => {
        guides.changed.Version() // re-checked as guides load
        const at = routed()
        return !!at && !!guides.entry(at).guide
      },
      run: () => {
        const at = routed()
        if (at) guides.moveStep(at, delta)
      },
    })
  }

  ctx.AddSettingsPage({
    id: "opencode-guided-review",
    icon: "checklist",
    title: I18n.T("settings.title"),
    description: I18n.T("settings.description"),
    entries: [
      {
        id: "model",
        title: I18n.T("settings.model"),
        description: I18n.T("settings.model.description"),
        keywords: "model guide review llm",
      },
    ],
    render: () => GuideSettings(ctx, guides),
  })
})
