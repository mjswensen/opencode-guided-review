// src/guide.ts
var LOCKFILES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lock",
  "bun.lockb",
  "deno.lock",
  "Cargo.lock",
  "Gemfile.lock",
  "poetry.lock",
  "Pipfile.lock",
  "uv.lock",
  "pdm.lock",
  "composer.lock",
  "go.sum",
  "mix.lock",
  "flake.lock",
  "Podfile.lock",
  "Package.resolved",
  "pubspec.lock",
  "gradle.lockfile",
  "packages.lock.json"
]);
function stepOf(guide, file) {
  if (!file)
    return;
  return guide.steps.find((step) => step.files.includes(file));
}
function guideFiles(guide) {
  return guide.steps.flatMap((step) => step.files);
}
function stepCheckState(step, reviewed) {
  const done = step.files.filter((file) => reviewed.has(file)).length;
  if (done === 0)
    return "unchecked";
  return done === step.files.length ? "checked" : "mixed";
}
function applyReviewed(current, files, reviewed) {
  if (!reviewed) {
    const drop = new Set(files);
    return current.filter((file) => !drop.has(file));
  }
  const next = [...current];
  const seen = new Set(current);
  for (const file of files) {
    if (seen.has(file))
      continue;
    seen.add(file);
    next.push(file);
  }
  return next;
}
function reviewedList(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}
function parseModel(value) {
  if (!value)
    return;
  const slash = value.indexOf("/");
  if (slash <= 0 || slash === value.length - 1)
    return;
  return { providerID: value.slice(0, slash), id: value.slice(slash + 1) };
}
function formatModel(model) {
  return `${model.providerID}/${model.id}`;
}
function isGuide(value) {
  if (!value || typeof value !== "object")
    return false;
  const guide = value;
  return guide.version === 1 && typeof guide.head === "string" && Array.isArray(guide.steps);
}

// gui/src/panel.tsx
var SIDE_BY_SIDE = 640;
function GuidePanel(ctx, guides, props) {
  const { Diff, Store } = ctx.services;
  const at = guides.where(props.sessionId) ?? {
    sessionId: props.sessionId,
    server: ctx.services.Servers.Current() ?? "local",
    directory: props.directory
  };
  const layout = Store.Value("layout", { rail: 300, railHeight: 260 });
  const entry = guides.entry(at);
  if (entry.head === undefined && entry.phase === "idle")
    task.defer(() => void guides.refresh(at));
  const rail = /* @__PURE__ */ __rune_jsx(Rail, {
    ctx,
    guides,
    at
  });
  const doc = guides.changes(at).branch;
  const file = entry.guide ? guides.activeFile(at) : undefined;
  const diff = file ? /* @__PURE__ */ __rune_jsx("diffView", {
    diff: doc,
    mode: Diff.Mode(),
    file,
    grow: 1
  }) : /* @__PURE__ */ __rune_jsx("col", {
    grow: 1,
    center: true,
    pad: 24
  }, /* @__PURE__ */ __rune_jsx("text", {
    color: "text-weak",
    textAlign: "center"
  }, ctx.services.I18n.T("diff.empty")));
  if (props.placement === "mobile")
    return rail;
  const wide = props.width >= SIDE_BY_SIDE;
  return /* @__PURE__ */ __rune_jsx("splitPane", {
    w: "full",
    h: "full",
    dir: wide ? "horizontal" : "vertical",
    size: wide ? layout.Get().rail : layout.Get().railHeight,
    minSize: wide ? 220 : 120,
    maxSize: wide ? Math.max(220, props.width - 280) : Math.max(120, props.height - 160),
    onResize: (event) => {
      if (event.size === undefined)
        return;
      layout.Set(wide ? { ...layout.Get(), rail: event.size } : { ...layout.Get(), railHeight: event.size });
    }
  }, rail, diff);
}
function Rail(props) {
  const { ctx, guides, at } = props;
  const { I18n } = ctx.services;
  const entry = guides.entry(at);
  const guide = entry.guide;
  const generating = entry.phase === "generating";
  const headChanged = !!guide && !!entry.head && guide.head !== entry.head;
  const dirty = guides.uncommitted(at);
  let body;
  if (generating) {
    body = /* @__PURE__ */ __rune_jsx("col", {
      center: true,
      gap: 10,
      py: 24
    }, /* @__PURE__ */ __rune_jsx("loader", null), /* @__PURE__ */ __rune_jsx("text", {
      color: "text-weak"
    }, I18n.T("rail.generating")));
  } else if (entry.phase === "error" && entry.error) {
    const error = entry.error;
    body = /* @__PURE__ */ __rune_jsx("col", {
      center: true,
      gap: 10,
      py: 24,
      px: 8
    }, /* @__PURE__ */ __rune_jsx("text", {
      color: "text-weak",
      textAlign: "center"
    }, error.kind === "no_head" ? I18n.T("rail.noHead") : error.kind === "no_changes" ? I18n.T("rail.noChanges") : error.message), error.kind === "failed" && /* @__PURE__ */ __rune_jsx("button", {
      size: "small",
      variant: "neutral",
      text: I18n.T("rail.retry"),
      onPress: () => void guides.generate(at)
    }));
  } else if (guide) {
    body = /* @__PURE__ */ __rune_jsx(Steps, {
      ctx,
      guides,
      at,
      guide
    });
  } else if (entry.phase === "loading" || entry.head === undefined) {
    body = /* @__PURE__ */ __rune_jsx("col", {
      center: true,
      py: 24
    }, /* @__PURE__ */ __rune_jsx("loader", null));
  } else {
    body = /* @__PURE__ */ __rune_jsx("col", {
      center: true,
      gap: 10,
      py: 24,
      px: 8
    }, /* @__PURE__ */ __rune_jsx("text", {
      color: "text-weak",
      textAlign: "center",
      maxW: 260
    }, I18n.T("rail.empty")), /* @__PURE__ */ __rune_jsx("button", {
      variant: "contrast",
      icon: "checklist",
      text: I18n.T("rail.guide"),
      onPress: () => void guides.generate(at)
    }));
  }
  return /* @__PURE__ */ __rune_jsx("col", {
    w: "full",
    h: "full",
    scrollY: true,
    gap: 8,
    pt: 10,
    px: 12,
    pb: 16
  }, /* @__PURE__ */ __rune_jsx("row", {
    align: "center",
    gap: 8
  }, /* @__PURE__ */ __rune_jsx("col", {
    grow: 1,
    shrink: true
  }, /* @__PURE__ */ __rune_jsx("text", {
    weight: "semibold"
  }, I18n.T("rail.heading")), guide && /* @__PURE__ */ __rune_jsx(Meta, {
    ctx,
    guides,
    guide
  })), guide && (generating ? /* @__PURE__ */ __rune_jsx("loader", {
    help: I18n.T("rail.generating")
  }) : /* @__PURE__ */ __rune_jsx("iconButton", {
    icon: "refresh",
    size: "small",
    label: I18n.T("rail.regenerate"),
    help: I18n.T("rail.regenerate"),
    onPress: () => void guides.generate(at, true)
  }))), guide && headChanged && !generating && /* @__PURE__ */ __rune_jsx("row", {
    align: "center",
    gap: 8,
    py: 6,
    px: 8,
    radius: 6,
    fill: "status-warning-bg"
  }, /* @__PURE__ */ __rune_jsx("text", {
    size: 12,
    grow: 1,
    shrink: true
  }, I18n.T("rail.stale.head", { head: guide.head.slice(0, 7) })), /* @__PURE__ */ __rune_jsx("button", {
    size: "small",
    variant: "neutral",
    text: I18n.T("rail.stale.update"),
    onPress: () => void guides.generate(at)
  })), guide && !headChanged && dirty > 0 && /* @__PURE__ */ __rune_jsx("box", {
    py: 6,
    px: 8,
    radius: 6,
    fill: "status-warning-bg"
  }, /* @__PURE__ */ __rune_jsx("text", {
    size: 12
  }, I18n.T("rail.stale.dirty", { count: dirty }))), body);
}
function Meta(props) {
  const { I18n } = props.ctx.services;
  const { guide } = props;
  const files = guideFiles(guide);
  const done = props.guides.reviewed(guide.head);
  const model = guide.model ? formatModel(guide.model) : I18n.T("rail.defaultModel");
  const counts = I18n.T("rail.progress", { done: files.filter((file) => done.has(file)).length, total: files.length });
  return /* @__PURE__ */ __rune_jsx("text", {
    size: 12,
    color: "text-weak",
    tabular: true,
    truncate: true
  }, `${guide.head.slice(0, 7)} · ${model} · ${counts}`);
}
function Steps(props) {
  const { ctx, guides, at, guide } = props;
  const { I18n } = ctx.services;
  guides.ensureProgress(at, guide.head);
  const active = guides.activeStep(at);
  const current = guides.activeFile(at);
  const listed = guides.branchFiles(at);
  const reviewed = guides.reviewed(guide.head);
  const numbered = guide.steps.filter((step2) => !step2.skim);
  const mark = (files, done) => void guides.markReviewed(at, guide.head, files, done);
  const step = (step2) => {
    const state = stepCheckState(step2, reviewed);
    const isActive = active?.id === step2.id;
    return /* @__PURE__ */ __rune_jsx("col", {
      key: step2.id,
      gap: 2,
      pt: 4,
      pb: 6,
      pl: 8,
      pr: 6,
      corners: [0, 6, 6, 0],
      fill: isActive ? "surface-1" : undefined,
      border: isActive ? "accent" : undefined,
      borderWidth: isActive ? 2 : 0,
      role: "listitem"
    }, /* @__PURE__ */ __rune_jsx("row", {
      align: "center",
      gap: 6
    }, /* @__PURE__ */ __rune_jsx("checkbox", {
      text: "",
      label: I18n.T("rail.reviewed.step", { step: step2.title }),
      checked: state === "checked",
      indeterminate: state === "mixed",
      onChange: (event) => mark(step2.files, !!event.checked)
    }), /* @__PURE__ */ __rune_jsx("row", {
      grow: 1,
      shrink: true,
      gap: 8,
      align: "start",
      py: 2,
      role: "button",
      cursor: "pointer",
      onPress: () => guides.openStep(at, step2)
    }, /* @__PURE__ */ __rune_jsx("text", {
      minW: 16,
      color: isActive ? "accent" : "text-weak",
      tabular: true
    }, step2.skim ? "≈" : String(numbered.indexOf(step2) + 1)), /* @__PURE__ */ __rune_jsx("text", {
      grow: 1,
      shrink: true,
      weight: "medium",
      color: state === "checked" ? "text-weak" : "text-strong"
    }, step2.title), /* @__PURE__ */ __rune_jsx("text", {
      size: 11,
      color: "text-weak",
      noWrap: true
    }, I18n.T("rail.files", { count: step2.files.length })))), step2.explanation && /* @__PURE__ */ __rune_jsx("text", {
      color: "text-weak",
      ml: 46
    }, step2.explanation), /* @__PURE__ */ __rune_jsx("col", {
      ml: 22,
      mt: 2,
      role: "list"
    }, step2.files.map((file) => /* @__PURE__ */ __rune_jsx(FileRow, {
      key: file,
      ctx,
      file,
      kind: listed?.get(file),
      missing: !!listed && !listed.has(file),
      current: current === file,
      reviewed: reviewed.has(file),
      onMark: (done) => mark([file], done),
      onOpen: () => {
        guides.setActiveStep(at, step2.id);
        guides.showFile(at, file);
      }
    }))));
  };
  return /* @__PURE__ */ __rune_jsx("col", {
    gap: 2,
    role: "list"
  }, guide.steps.map(step));
}
var KIND_COLOR = {
  add: "status-success",
  del: "status-danger",
  mix: "status-warning"
};
function FileRow(props) {
  const { I18n } = props.ctx.services;
  const slash = props.file.lastIndexOf("/");
  return /* @__PURE__ */ __rune_jsx("row", {
    align: "center",
    gap: 6,
    role: "listitem"
  }, /* @__PURE__ */ __rune_jsx("checkbox", {
    text: "",
    label: I18n.T("rail.reviewed.file", { file: props.file }),
    checked: props.reviewed,
    onChange: (event) => props.onMark(!!event.checked)
  }), /* @__PURE__ */ __rune_jsx("row", {
    grow: 1,
    shrink: true,
    align: "center",
    gap: 6,
    py: 2,
    px: 4,
    radius: 4,
    role: "button",
    cursor: "pointer",
    hover: "surface-hover",
    selected: props.current,
    opacity: props.missing ? 0.5 : 1,
    help: props.missing ? `${props.file}
${I18n.T("rail.notInBranch")}` : props.file,
    onPress: props.onOpen
  }, /* @__PURE__ */ __rune_jsx("box", {
    w: 6,
    h: 6,
    radius: 3,
    fill: props.kind ? KIND_COLOR[props.kind] : "border-base"
  }), /* @__PURE__ */ __rune_jsx("text", {
    size: 12,
    noWrap: true,
    color: props.reviewed ? "text-weak" : "text-base"
  }, props.file.slice(slash + 1)), slash > 0 && /* @__PURE__ */ __rune_jsx("text", {
    size: 12,
    color: "text-weak",
    grow: 1,
    shrink: true,
    truncate: true
  }, props.file.slice(0, slash))));
}

// gui/src/settings.tsx
function GuideSettings(ctx, guides) {
  const { I18n, Models } = ctx.services;
  const chosen = guides.settings.Get().model;
  const models = Models.List().map((model) => {
    const value = `${model.providerId}/${model.modelId}`;
    return { value, label: `${model.name} (${value})` };
  }).sort((a, b) => a.label.localeCompare(b.label));
  const options = [{ value: "", label: I18n.T("settings.model.default") }, ...models];
  if (chosen && !options.some((option) => option.value === chosen))
    options.push({ value: chosen, label: chosen });
  return /* @__PURE__ */ __rune_jsx("col", {
    gap: 16
  }, /* @__PURE__ */ __rune_jsx("settingsList", null, /* @__PURE__ */ __rune_jsx("settingsRow", {
    id: "model",
    title: I18n.T("settings.model"),
    description: I18n.T("settings.model.description")
  }, /* @__PURE__ */ __rune_jsx("select", {
    label: I18n.T("settings.model"),
    options,
    value: chosen,
    onChange: (event) => guides.settings.Set({ ...guides.settings.Get(), model: event.value ?? "" })
  }))));
}

// gui/src/state.ts
var RPC = "opencode-guided-review";
var initial = { phase: "idle", head: undefined, guide: null };

class RpcFailure extends Error {
  type;
  constructor(type, message) {
    super(message);
    this.type = type;
  }
}
function createGuides(ctx) {
  const { Server, Sessions, Toast, I18n, Store, Diff } = ctx.services;
  const changed = ctx.CreateSignal();
  const settings = Store.Value("settings", { model: "" });
  const view = Store.SessionValue("view", { step: "" });
  const entries = new Map;
  const keyOf = (where2) => `${where2.server}
${where2.directory}`;
  const entry = (where2) => entries.get(keyOf(where2)) ?? initial;
  const put = (where2, update) => {
    entries.set(keyOf(where2), update(entry(where2)));
    changed.Fire();
  };
  const where = (sessionId) => {
    const session = Sessions.Get(sessionId);
    return session ? { sessionId, server: session.serverId, directory: session.directory } : undefined;
  };
  async function call(at, method, input) {
    const response = await Server.RpcAsync(RPC, method, input, { server: at.server, directory: at.directory });
    if (response.ok)
      return response.json?.output;
    const body = response.json ?? {};
    throw new RpcFailure(typeof body.type === "string" ? body.type : "failed", typeof body.message === "string" ? body.message : response.error || response.text || `HTTP ${response.status}`);
  }
  const docs = new Map;
  function changes(at) {
    let pair = docs.get(at.sessionId);
    if (!pair) {
      pair = {
        branch: Diff.Open({ sessionId: at.sessionId, source: "branch" }),
        uncommitted: Diff.Open({ sessionId: at.sessionId, source: "git" })
      };
      docs.set(at.sessionId, pair);
      pair.branch.Changed.Connect(() => changed.Fire());
      pair.uncommitted.Changed.Connect(() => void refresh(at));
    }
    return pair;
  }
  function branchFiles(at) {
    const doc = changes(at).branch;
    if (doc.Status() !== "ready")
      return;
    return new Map(doc.Files().map((file) => [file.path, kindOf(file.status)]));
  }
  const uncommitted = (at) => {
    const doc = changes(at).uncommitted;
    return doc.Status() === "ready" ? doc.Files().length : 0;
  };
  const activeFile = (at) => changes(at).branch.Active() ?? undefined;
  async function refresh(at) {
    if (entry(at).phase === "generating")
      return;
    if (entry(at).head === undefined)
      put(at, () => ({ ...initial, phase: "loading" }));
    try {
      const result = await call(at, "get", {}) ?? {};
      const guide = isGuide(result.guide) ? result.guide : null;
      put(at, (current) => ({
        ...current,
        phase: current.phase === "generating" ? "generating" : "idle",
        head: typeof result.head === "string" ? result.head : null,
        guide: guide ?? current.guide,
        error: undefined
      }));
    } catch (error) {
      put(at, (current) => ({ ...current, phase: "error", error: failure(error) }));
    }
  }
  async function generate(at, force = false) {
    if (entry(at).phase === "generating")
      return;
    put(at, (current) => ({ ...current, phase: "generating", error: undefined }));
    const model = parseModel(settings.Get().model);
    try {
      const result = await call(at, "generate", {
        ...model ? { model } : {},
        ...force ? { force } : {}
      }) ?? {};
      if (!isGuide(result.guide))
        throw new Error("The server returned an unexpected guide");
      const guide = result.guide;
      put(at, () => ({ phase: "idle", head: guide.head, guide, error: undefined }));
    } catch (error) {
      put(at, (current) => ({ ...current, phase: "error", error: failure(error) }));
    }
  }
  const activeStep = (at) => {
    const guide = entry(at).guide;
    if (!guide)
      return;
    const id = view.Get(at.sessionId).step;
    return guide.steps.find((step) => step.id === id);
  };
  const setActiveStep = (at, id) => {
    if (view.Get(at.sessionId).step !== id)
      view.Set(at.sessionId, { step: id });
  };
  function showFile(at, file) {
    const listed = branchFiles(at);
    if (listed && !listed.has(file)) {
      Toast.Info(I18n.T("toast.notInBranch.title"), I18n.T("toast.notInBranch.description"));
      return;
    }
    changes(at).branch.Focus(file);
    changed.Fire();
  }
  function openStep(at, step) {
    setActiveStep(at, step.id);
    const listed = branchFiles(at);
    const first = step.files.find((file) => !listed || listed.has(file)) ?? step.files[0];
    if (first)
      showFile(at, first);
  }
  function moveStep(at, delta) {
    const guide = entry(at).guide;
    if (!guide || guide.steps.length === 0)
      return;
    const current = activeStep(at) ?? stepOf(guide, activeFile(at));
    const index = current ? guide.steps.indexOf(current) : -1;
    const next = guide.steps[Math.min(guide.steps.length - 1, Math.max(0, index + delta))];
    if (next)
      openStep(at, next);
  }
  const progress = new Map;
  const pending = new Map;
  const requested = new Set;
  const setProgress = (head, files) => {
    progress.set(head, files);
    changed.Fire();
  };
  const reviewed = (head) => new Set(progress.get(head) ?? []);
  async function loadProgress(at, head) {
    requested.add(head);
    try {
      const result = await call(at, "progress", { head }) ?? {};
      if (!pending.get(head))
        setProgress(head, reviewedList(result.reviewed));
    } catch {}
  }
  function ensureProgress(at, head) {
    if (!requested.has(head))
      task.defer(() => void loadProgress(at, head));
    requested.add(head);
  }
  async function markReviewed(at, head, files, done) {
    if (files.length === 0)
      return;
    setProgress(head, applyReviewed(progress.get(head) ?? [], files, done));
    pending.set(head, (pending.get(head) ?? 0) + 1);
    let saved;
    try {
      const result = await call(at, "mark", { head, files: [...files], reviewed: done }) ?? {};
      saved = reviewedList(result.reviewed);
    } catch (error) {
      Toast.Error(I18n.T("toast.progress.title"), failure(error).message);
    } finally {
      const left = (pending.get(head) ?? 1) - 1;
      if (left > 0)
        pending.set(head, left);
      else
        pending.delete(head);
    }
    if (pending.get(head))
      return;
    if (saved)
      setProgress(head, saved);
    else
      loadProgress(at, head);
  }
  Server.OnEvent(`rpc.${RPC}.progress`, { server: "*" }).Connect((event) => {
    const data = event.data ?? {};
    if (typeof data.head !== "string" || !progress.has(data.head) || pending.get(data.head))
      return;
    setProgress(data.head, reviewedList(data.reviewed));
  });
  return {
    changed,
    settings,
    where,
    entry,
    refresh,
    generate,
    changes,
    branchFiles,
    uncommitted,
    activeFile,
    activeStep,
    setActiveStep,
    showFile,
    openStep,
    moveStep,
    reviewed,
    ensureProgress,
    markReviewed
  };
}
function kindOf(status) {
  if (status === "added")
    return "add";
  if (status === "deleted")
    return "del";
  return "mix";
}
function failure(error) {
  const message = error instanceof Error ? error.message : String(error);
  const type = error instanceof RpcFailure ? error.type : undefined;
  if (type === "no_head")
    return { kind: "no_head", message };
  if (type === "no_changes")
    return { kind: "no_changes", message };
  return { kind: "failed", message };
}

// gui/src/init.tsx
var plugin = require("@opencode/plugin");
var PANEL = "guide";
module.exports = plugin.defineWindow((ctx) => {
  const { I18n, Layout, Sessions } = ctx.services;
  const guides = createGuides(ctx);
  const guide = (at) => {
    Layout.OpenPanel(PANEL, { sessionId: at.sessionId, mode: "select" });
    guides.generate(at);
  };
  const routed = () => {
    const session = Sessions.Routed();
    return session ? guides.where(session.id) : undefined;
  };
  ctx.AddPanel({
    id: PANEL,
    title: I18n.T("title"),
    icon: "checklist",
    wide: true,
    launcher: false,
    mobile: { title: I18n.T("title"), order: 46, kind: "menu", icon: "checklist" },
    render: (_view, props) => GuidePanel(ctx, guides, props),
    onFocus: (props) => {
      const at = guides.where(props.sessionId);
      if (at)
        guides.refresh(at);
    }
  });
  ctx.AddSlot({
    id: "guide-button",
    at: "session.panel.end",
    render: (_view, props) => {
      const at = props.sessionId ? guides.where(props.sessionId) : undefined;
      if (!at)
        return null;
      if (guides.entry(at).phase === "generating")
        return /* @__PURE__ */ __rune_jsx("loader", {
          size: 14,
          help: I18n.T("rail.generating")
        });
      return /* @__PURE__ */ __rune_jsx("iconButton", {
        icon: "checklist",
        size: "small",
        label: I18n.T("command.guide"),
        help: I18n.T("command.guide"),
        keybind: `${ctx.id}.guide`,
        pressed: Layout.PanelState(PANEL, at.sessionId) === "visible",
        onPress: () => guide(at)
      });
    }
  });
  ctx.AddMenuItem({
    menu: "session.panel",
    id: PANEL,
    title: I18n.T("menu.open"),
    icon: "checklist",
    keybind: `${ctx.id}.guide`,
    opened: (sessionId) => Layout.PanelState(PANEL, sessionId) !== "closed",
    run: (sessionId) => {
      const at = sessionId ? guides.where(sessionId) : undefined;
      if (at)
        guide(at);
    }
  });
  ctx.AddCommand({
    id: "guide",
    title: I18n.T("command.guide"),
    keywords: "review diff walkthrough steps",
    section: "session",
    requiresSession: true,
    run: () => {
      const at = routed();
      if (at)
        guide(at);
    }
  });
  for (const [id, delta] of [
    ["next", 1],
    ["previous", -1]
  ]) {
    ctx.AddCommand({
      id,
      title: I18n.T(`command.${id}`),
      section: "session",
      requiresSession: true,
      enabled: () => {
        guides.changed.Version();
        const at = routed();
        return !!at && !!guides.entry(at).guide;
      },
      run: () => {
        const at = routed();
        if (at)
          guides.moveStep(at, delta);
      }
    });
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
        keywords: "model guide review llm"
      }
    ],
    render: () => GuideSettings(ctx, guides)
  });
});
