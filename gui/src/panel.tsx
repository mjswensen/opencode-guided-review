import { formatModel, guideFiles, stepCheckState, type Guide, type Step } from "../../src/guide.ts"
import type { Guides, Kind, Where } from "./state.ts"

/** Below this width the rail sits above the diff instead of beside it. */
const SIDE_BY_SIDE = 640

/** The Guide panel: the rail of steps beside the branch diff of the file it shows. */
export function GuidePanel(ctx: WindowContext, guides: Guides, props: PanelProps) {
  const { Diff, Store } = ctx.services
  const at = guides.where(props.sessionId) ?? {
    sessionId: props.sessionId,
    server: ctx.services.Servers.Current() ?? "local",
    directory: props.directory,
  }
  const layout = Store.Value("layout", { rail: 300, railHeight: 260 })

  // Read the head the first time a directory shows here.
  const entry = guides.entry(at)
  if (entry.head === undefined && entry.phase === "idle") task.defer(() => void guides.refresh(at))

  const rail = <Rail ctx={ctx} guides={guides} at={at} />
  const doc = guides.changes(at).branch
  const file = entry.guide ? guides.activeFile(at) : undefined
  const diff = file ? (
    <diffView diff={doc} mode={Diff.Mode()} file={file} grow={1} />
  ) : (
    <col grow={1} center pad={24}>
      <text color="text-weak" textAlign="center">
        {ctx.services.I18n.T("diff.empty")}
      </text>
    </col>
  )

  if (props.placement === "mobile") return rail

  const wide = props.width >= SIDE_BY_SIDE
  return (
    <splitPane
      w="full"
      h="full"
      dir={wide ? "horizontal" : "vertical"}
      size={wide ? layout.Get().rail : layout.Get().railHeight}
      minSize={wide ? 220 : 120}
      maxSize={wide ? Math.max(220, props.width - 280) : Math.max(120, props.height - 160)}
      onResize={(event) => {
        if (event.size === undefined) return
        layout.Set(wide ? { ...layout.Get(), rail: event.size } : { ...layout.Get(), railHeight: event.size })
      }}
    >
      {rail}
      {diff}
    </splitPane>
  )
}

function Rail(props: { ctx: WindowContext; guides: Guides; at: Where }) {
  const { ctx, guides, at } = props
  const { I18n } = ctx.services
  const entry = guides.entry(at)
  const guide = entry.guide
  const generating = entry.phase === "generating"
  const headChanged = !!guide && !!entry.head && guide.head !== entry.head
  const dirty = guides.uncommitted(at)

  let body: JSX.Element
  if (generating) {
    body = (
      <col center gap={10} py={24}>
        <loader />
        <text color="text-weak">{I18n.T("rail.generating")}</text>
      </col>
    )
  } else if (entry.phase === "error" && entry.error) {
    const error = entry.error
    body = (
      <col center gap={10} py={24} px={8}>
        <text color="text-weak" textAlign="center">
          {error.kind === "no_head"
            ? I18n.T("rail.noHead")
            : error.kind === "no_changes"
              ? I18n.T("rail.noChanges")
              : error.message}
        </text>
        {error.kind === "failed" && (
          <button
            size="small"
            variant="neutral"
            text={I18n.T("rail.retry")}
            onPress={() => void guides.generate(at)}
          />
        )}
      </col>
    )
  } else if (guide) {
    body = <Steps ctx={ctx} guides={guides} at={at} guide={guide} />
  } else if (entry.phase === "loading" || entry.head === undefined) {
    body = (
      <col center py={24}>
        <loader />
      </col>
    )
  } else {
    body = (
      <col center gap={10} py={24} px={8}>
        <text color="text-weak" textAlign="center" maxW={260}>
          {I18n.T("rail.empty")}
        </text>
        <button
          variant="contrast"
          icon="checklist"
          text={I18n.T("rail.guide")}
          onPress={() => void guides.generate(at)}
        />
      </col>
    )
  }

  return (
    <col w="full" h="full" scrollY gap={8} pt={10} px={12} pb={16}>
      <row align="center" gap={8}>
        <col grow={1} shrink>
          <text weight="semibold">{I18n.T("rail.heading")}</text>
          {guide && <Meta ctx={ctx} guides={guides} guide={guide} />}
        </col>
        {guide &&
          (generating ? (
            <loader help={I18n.T("rail.generating")} />
          ) : (
            <iconButton
              icon="refresh"
              size="small"
              label={I18n.T("rail.regenerate")}
              help={I18n.T("rail.regenerate")}
              onPress={() => void guides.generate(at, true)}
            />
          ))}
      </row>

      {guide && headChanged && !generating && (
        <row align="center" gap={8} py={6} px={8} radius={6} fill="status-warning-bg">
          <text size={12} grow={1} shrink>
            {I18n.T("rail.stale.head", { head: guide.head.slice(0, 7) })}
          </text>
          <button
            size="small"
            variant="neutral"
            text={I18n.T("rail.stale.update")}
            onPress={() => void guides.generate(at)}
          />
        </row>
      )}

      {guide && !headChanged && dirty > 0 && (
        <box py={6} px={8} radius={6} fill="status-warning-bg">
          <text size={12}>{I18n.T("rail.stale.dirty", { count: dirty })}</text>
        </box>
      )}

      {body}
    </col>
  )
}

function Meta(props: { ctx: WindowContext; guides: Guides; guide: Guide }) {
  const { I18n } = props.ctx.services
  const { guide } = props
  const files = guideFiles(guide)
  const done = props.guides.reviewed(guide.head)
  const model = guide.model ? formatModel(guide.model) : I18n.T("rail.defaultModel")
  const counts = I18n.T("rail.progress", { done: files.filter((file) => done.has(file)).length, total: files.length })
  return (
    <text size={12} color="text-weak" tabular truncate>
      {`${guide.head.slice(0, 7)} · ${model} · ${counts}`}
    </text>
  )
}

function Steps(props: { ctx: WindowContext; guides: Guides; at: Where; guide: Guide }) {
  const { ctx, guides, at, guide } = props
  const { I18n } = ctx.services
  guides.ensureProgress(at, guide.head)

  const active = guides.activeStep(at)
  const current = guides.activeFile(at)
  const listed = guides.branchFiles(at)
  const reviewed = guides.reviewed(guide.head)
  const numbered = guide.steps.filter((step) => !step.skim)
  const mark = (files: readonly string[], done: boolean) => void guides.markReviewed(at, guide.head, files, done)

  const step = (step: Step) => {
    const state = stepCheckState(step, reviewed)
    const isActive = active?.id === step.id
    return (
      <col
        key={step.id}
        gap={2}
        pt={4}
        pb={6}
        pl={8}
        pr={6}
        corners={[0, 6, 6, 0]}
        fill={isActive ? "surface-1" : undefined}
        border={isActive ? "accent" : undefined}
        borderWidth={isActive ? 2 : 0}
        role="listitem"
      >
        <row align="center" gap={6}>
          <checkbox
            text=""
            label={I18n.T("rail.reviewed.step", { step: step.title })}
            checked={state === "checked"}
            indeterminate={state === "mixed"}
            // A mixed step checks every file, like a tree view's parent box.
            onChange={(event) => mark(step.files, !!event.checked)}
          />
          <row
            grow={1}
            shrink
            gap={8}
            align="start"
            py={2}
            role="button"
            cursor="pointer"
            onPress={() => guides.openStep(at, step)}
          >
            <text minW={16} color={isActive ? "accent" : "text-weak"} tabular>
              {step.skim ? "≈" : String(numbered.indexOf(step) + 1)}
            </text>
            <text grow={1} shrink weight="medium" color={state === "checked" ? "text-weak" : "text-strong"}>
              {step.title}
            </text>
            <text size={11} color="text-weak" noWrap>
              {I18n.T("rail.files", { count: step.files.length })}
            </text>
          </row>
        </row>
        {step.explanation && (
          <text color="text-weak" ml={46}>
            {step.explanation}
          </text>
        )}
        <col ml={22} mt={2} role="list">
          {step.files.map((file) => (
            <FileRow
              key={file}
              ctx={ctx}
              file={file}
              kind={listed?.get(file)}
              missing={!!listed && !listed.has(file)}
              current={current === file}
              reviewed={reviewed.has(file)}
              onMark={(done) => mark([file], done)}
              onOpen={() => {
                guides.setActiveStep(at, step.id)
                guides.showFile(at, file)
              }}
            />
          ))}
        </col>
      </col>
    )
  }

  return (
    <col gap={2} role="list">
      {guide.steps.map(step)}
    </col>
  )
}

const KIND_COLOR: Record<Kind, Color> = {
  add: "status-success",
  del: "status-danger",
  mix: "status-warning",
}

function FileRow(props: {
  ctx: WindowContext
  file: string
  kind: Kind | undefined
  missing: boolean
  current: boolean
  reviewed: boolean
  onMark: (done: boolean) => void
  onOpen: () => void
}) {
  const { I18n } = props.ctx.services
  const slash = props.file.lastIndexOf("/")
  return (
    <row align="center" gap={6} role="listitem">
      <checkbox
        text=""
        label={I18n.T("rail.reviewed.file", { file: props.file })}
        checked={props.reviewed}
        onChange={(event) => props.onMark(!!event.checked)}
      />
      <row
        grow={1}
        shrink
        align="center"
        gap={6}
        py={2}
        px={4}
        radius={4}
        role="button"
        cursor="pointer"
        hover="surface-hover"
        selected={props.current}
        opacity={props.missing ? 0.5 : 1}
        help={props.missing ? `${props.file}\n${I18n.T("rail.notInBranch")}` : props.file}
        onPress={props.onOpen}
      >
        <box w={6} h={6} radius={3} fill={props.kind ? KIND_COLOR[props.kind] : "border-base"} />
        <text size={12} noWrap color={props.reviewed ? "text-weak" : "text-base"}>
          {props.file.slice(slash + 1)}
        </text>
        {slash > 0 && (
          <text size={12} color="text-weak" grow={1} shrink truncate>
            {props.file.slice(0, slash)}
          </text>
        )}
      </row>
    </row>
  )
}
