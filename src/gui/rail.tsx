import { createEffect, createMemo, For, Match, on, onCleanup, Show, Switch } from "solid-js"
import { createKeyed, usePanel, type MountedSession, type SessionScreen } from "@opencode/plugin/gui"
import { formatModel, guideFiles, stepCheckState, stepOf, type Guide, type Step } from "../guide.ts"
import type { Ctx, Guides } from "./state.ts"

export function GuideRail(props: {
  readonly ctx: Ctx
  readonly guides: Guides
  readonly session: MountedSession
  readonly screen: SessionScreen
}) {
  const { ctx, guides } = props
  const ui = ctx.ui
  const panel = usePanel()

  // Keep the review's diffs and the uncommitted changes loaded while the rail shows them.
  createKeyed(guides.changes, (changes) => {
    onCleanup(changes.watch(props.screen, "files"))
    onCleanup(changes.watch(props.screen, "details"))
  })

  const directory = () => props.session.directory
  const entry = () => guides.entry(directory())
  const guide = () => entry().guide

  const uncommitted = () => {
    const live = guides.changes()
    return live.status === "active" ? (live.value.details(props.session)?.length ?? 0) : 0
  }

  // Re-read the head when the rail comes into view, the session's directory changes, or the
  // uncommitted set changes (a commit usually changes it).
  createEffect(
    on([() => panel.visible(), directory, uncommitted], ([visible, dir]) => {
      if (visible && dir) void guides.refresh(dir)
    }),
  )

  // Follow the review panel: when it shows a file from another step, that step becomes active.
  createEffect(
    on(
      () => guides.reviewActive(props.session),
      (file) => {
        const current = guide()
        const step = current && stepOf(current, file)
        if (step) guides.setActiveStep(props.session, step.id)
      },
    ),
  )

  // Load the review progress for the guide on screen (which may be older than the head).
  createEffect(
    on([() => panel.visible(), directory, () => guide()?.head], ([visible, dir, head]) => {
      if (visible && dir && head) void guides.loadProgress(dir, head)
    }),
  )

  const headChanged = () => {
    const current = guide()
    const head = entry().head
    return !!current && !!head && current.head !== head
  }

  return (
    <div class="gd-rail">
      <header class="gd-header">
        <div class="gd-heading">
          <span class="gd-heading-title">{ctx.t("rail.heading")}</span>
          <Show when={guide()}>
            {(current) => (
              <span class="gd-meta">
                {current().head.slice(0, 7)} ·{" "}
                {current().model ? formatModel(current().model!) : ctx.t("rail.defaultModel")} ·{" "}
                {ctx.t("rail.progress", {
                  done: guideFiles(current()).filter((file) => guides.reviewed(current().head).has(file)).length,
                  total: guideFiles(current()).length,
                })}
              </span>
            )}
          </Show>
        </div>
        <Show when={guide()}>
          <ui.Tooltip value={ctx.t("rail.regenerate")}>
            <ui.IconButton
              icon="refresh"
              label={ctx.t("rail.regenerate")}
              variant="ghost"
              size="small"
              busy={entry().phase === "generating"}
              onClick={() => void guides.generate(directory(), true)}
            />
          </ui.Tooltip>
        </Show>
      </header>

      <Show when={!ctx.stores.settings.value.tipDismissed}>
        <div class="gd-note">
          <span>{ctx.t("rail.tip")}</span>
          <ui.IconButton
            icon="close-small"
            label={ctx.t("rail.tip.dismiss")}
            variant="ghost-muted"
            size="small"
            onClick={() => ctx.stores.settings.update((draft) => void (draft.tipDismissed = true))}
          />
        </div>
      </Show>

      <Show when={guide() && headChanged() && entry().phase !== "generating"}>
        <div class="gd-note gd-note-warn">
          <span>{ctx.t("rail.stale.head", { head: guide()!.head.slice(0, 7) })}</span>
          <ui.Button size="small" variant="neutral" onClick={() => void guides.generate(directory())}>
            {ctx.t("rail.stale.update")}
          </ui.Button>
        </div>
      </Show>

      <Show when={guide() && !headChanged() && uncommitted() > 0}>
        <div class="gd-note gd-note-warn">{ctx.plural("rail.stale.dirty", uncommitted())}</div>
      </Show>

      <Switch>
        <Match when={entry().phase === "generating"}>
          <div class="gd-status">
            <ui.Loader size="normal" />
            <span>{ctx.t("rail.generating")}</span>
          </div>
        </Match>
        <Match when={entry().phase === "error" && entry().error}>
          {(error) => (
            <div class="gd-status">
              <span>
                {error().kind === "no_head"
                  ? ctx.t("rail.noHead")
                  : error().kind === "no_changes"
                    ? ctx.t("rail.noChanges")
                    : error().message}
              </span>
              <Show when={error().kind === "failed"}>
                <ui.Button size="small" variant="neutral" onClick={() => void guides.generate(directory())}>
                  {ctx.t("rail.retry")}
                </ui.Button>
              </Show>
            </div>
          )}
        </Match>
        <Match when={guide()}>{(current) => <Steps {...props} guide={current()} />}</Match>
        <Match when={entry().phase === "loading" || entry().head === undefined}>
          <div class="gd-status">
            <ui.Loader size="normal" />
          </div>
        </Match>
        <Match when={true}>
          <div class="gd-empty">
            <p>{ctx.t("rail.empty")}</p>
            <ui.Button variant="contrast" icon="checklist" onClick={() => void guides.generate(directory())}>
              {ctx.t("rail.guide")}
            </ui.Button>
          </div>
        </Match>
      </Switch>
    </div>
  )
}

function Steps(props: {
  readonly ctx: Ctx
  readonly guides: Guides
  readonly session: MountedSession
  readonly guide: Guide
}) {
  const { ctx, guides } = props
  const active = () => guides.activeStep(props.session)
  const shown = () => guides.reviewable(props.session)
  const current = () => guides.reviewActive(props.session)

  const kinds = () => {
    const live = guides.changes()
    return live.status === "active" ? live.value.kinds(props.session) : new Map()
  }

  const label = (step: Step) =>
    step.skim ? "≈" : String(props.guide.steps.filter((other) => !other.skim).indexOf(step) + 1)

  const reviewed = createMemo(() => guides.reviewed(props.guide.head))
  const mark = (files: readonly string[], done: boolean) =>
    void guides.markReviewed(props.session.directory, props.guide.head, files, done)

  return (
    <ol class="gd-steps">
      <For each={props.guide.steps}>
        {(step: Step) => {
          const state = () => stepCheckState(step, reviewed())
          return (
            <li
              class="gd-step"
              data-active={active()?.id === step.id ? "" : undefined}
              data-skim={step.skim ? "" : undefined}
              data-reviewed={state() === "checked" ? "" : undefined}
            >
              <div class="gd-step-row">
                <Checkbox
                  checked={state() === "checked"}
                  indeterminate={state() === "mixed"}
                  label={ctx.t("rail.reviewed.step", { step: step.title })}
                  // A mixed step checks every file, like a tree view's parent box.
                  onChange={(done) => mark(step.files, done)}
                />
                <button type="button" class="gd-step-head" onClick={() => guides.openStep(props.session, step)}>
                  <span class="gd-step-num">{label(step)}</span>
                  <span class="gd-step-title">{step.title}</span>
                  <span class="gd-step-count">{ctx.plural("rail.files", step.files.length)}</span>
                </button>
              </div>
              <Show when={step.explanation}>
                <p class="gd-step-explanation">{step.explanation}</p>
              </Show>
              <ul class="gd-files">
                <For each={step.files}>
                  {(file) => {
                    const slash = file.lastIndexOf("/")
                    return (
                      <li class="gd-file-row" data-reviewed={reviewed().has(file) ? "" : undefined}>
                        <Checkbox
                          checked={reviewed().has(file)}
                          label={ctx.t("rail.reviewed.file", { file })}
                          onChange={(done) => mark([file], done)}
                        />
                        <button
                          type="button"
                          class="gd-file"
                          data-current={current() === file ? "" : undefined}
                          data-missing={shown().has(file) ? undefined : ""}
                          data-kind={kinds().get(file)}
                          title={shown().has(file) ? file : `${file}\n${ctx.t("rail.notInReview")}`}
                          onClick={() => {
                            guides.setActiveStep(props.session, step.id)
                            guides.showFile(props.session, file)
                          }}
                        >
                          <span class="gd-file-name">{file.slice(slash + 1)}</span>
                          <Show when={slash > 0}>
                            <span class="gd-file-dir">{file.slice(0, slash)}</span>
                          </Show>
                        </button>
                      </li>
                    )
                  }}
                </For>
              </ul>
            </li>
          )
        }}
      </For>
    </ol>
  )
}

/**
 * A native checkbox: the plugin UI kit has no checkbox, and the native one supports the
 * indeterminate state, which is a DOM property rather than an attribute.
 */
function Checkbox(props: {
  readonly checked: boolean
  readonly indeterminate?: boolean
  readonly label: string
  readonly onChange: (checked: boolean) => void
}) {
  let input!: HTMLInputElement
  createEffect(() => {
    input.checked = props.checked
    input.indeterminate = !!props.indeterminate
  })
  return (
    <input
      ref={input}
      type="checkbox"
      class="gd-check"
      aria-label={props.label}
      title={props.label}
      onChange={(event) => {
        const next = event.currentTarget.checked
        // Stay in step with the props until the store catches up.
        event.currentTarget.checked = props.checked
        event.currentTarget.indeterminate = !!props.indeterminate
        props.onChange(next)
      }}
    />
  )
}
