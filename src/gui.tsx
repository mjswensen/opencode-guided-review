import {
  Command,
  MenuItem,
  Panel,
  Plugin,
  SettingsPage,
  Slot,
  Style,
  type PanelTab,
  type SessionRef,
} from "@opencode/plugin/gui"
import { definition } from "./gui/definition.ts"
import { GuideRail } from "./gui/rail.tsx"
import css from "./gui/rail.css?inline"
import { GuideSettings } from "./gui/settings.tsx"
import { createGuides, type Ctx } from "./gui/state.ts"

const TAB = "guide"

const setup = (ctx: Ctx) => {
  const guides = createGuides(ctx)
  const key = `${ctx.id}:${TAB}`
  const ui = ctx.ui

  /** The Guide button: shows the rail, then loads the cached guide or writes one. */
  const guide = (session: SessionRef & { directory: string }) => {
    ctx.layout.open(key, session, { tab: "select" })
    void guides.generate(session.directory)
  }

  ctx.add(Style, css)

  const tab: PanelTab = {
    id: TAB,
    get title() {
      return ctx.t("title")
    },
    closable: "hover",
  }

  ctx.add(Panel, {
    id: TAB,
    region: "side",
    width: 320,
    mobile: {
      get title() {
        return ctx.t("title")
      },
      order: 46,
      kind: "menu",
      icon: "checklist",
    },
    list: (input) => (input.open.includes(TAB) ? [tab] : []),
    render: (props) => <GuideRail ctx={ctx} guides={guides} session={props.session} screen={props.screen} />,
  })

  // The Guide button at the end of the side region's tab strip.
  ctx.add(Slot, {
    at: "session.panel.end",
    render: (input) => (
      <ui.Tooltip value={ctx.t("command.guide")}>
        <ui.IconButton
          icon="checklist"
          label={ctx.t("command.guide")}
          variant="ghost"
          size="small"
          pressed={ctx.layout.state(key, input.session) === "visible"}
          busy={guides.entry(input.session.directory).phase === "generating"}
          onClick={() => guide(input.session)}
        />
      </ui.Tooltip>
    ),
  })

  ctx.add(MenuItem, (): MenuItem | undefined => {
    const session = ctx.sessions.current()
    if (!session) return undefined
    return {
      menu: "session.panel",
      id: TAB,
      title: ctx.t("menu.open"),
      icon: "checklist",
      keybind: `${ctx.id}.guide`,
      opened: ctx.layout.state(key, session) !== "closed",
      run: () => guide(session),
    }
  })

  ctx.add(Command, (): Command => {
    const session = ctx.sessions.current()
    return {
      id: "guide",
      title: ctx.t("command.guide"),
      keywords: "review diff walkthrough steps",
      section: "session",
      enabled: !!session,
      run: () => {
        if (session) guide(session)
      },
    }
  })

  for (const [id, delta] of [
    ["next", 1],
    ["previous", -1],
  ] as const) {
    ctx.add(Command, (): Command => {
      const session = ctx.sessions.current()
      return {
        id,
        title: ctx.t(`command.${id}`),
        section: "session",
        enabled: !!session && !!guides.entry(session.directory).guide,
        run: () => {
          if (session) guides.moveStep(session, delta)
        },
      }
    })
  }

  ctx.add(SettingsPage, {
    id: "guided-diff",
    icon: "checklist",
    get title() {
      return ctx.t("settings.title")
    },
    get entries() {
      return [{ id: "model", title: ctx.t("settings.model"), keywords: "model guide review llm" }]
    },
    render: (input) => <GuideSettings ctx={ctx} target={input.target} />,
  })
}

export default Plugin.define({ ...definition, setup })
