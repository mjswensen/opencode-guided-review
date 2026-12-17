import type { Guides } from "./state.ts"

/** Settings › opencode-guided-review: the model that writes the guides. */
export function GuideSettings(ctx: WindowContext, guides: Guides) {
  const { I18n, Models } = ctx.services
  const chosen = guides.settings.Get().model

  const models = Models.List()
    .map((model) => {
      const value = `${model.providerId}/${model.modelId}`
      return { value, label: `${model.name} (${value})` }
    })
    .sort((a, b) => a.label.localeCompare(b.label))
  const options = [{ value: "", label: I18n.T("settings.model.default") }, ...models]
  // Keep a saved model selectable even if its provider is currently unavailable.
  if (chosen && !options.some((option) => option.value === chosen)) options.push({ value: chosen, label: chosen })

  return (
    <col gap={16}>
      <settingsList>
        <settingsRow id="model" title={I18n.T("settings.model")} description={I18n.T("settings.model.description")}>
          <select
            label={I18n.T("settings.model")}
            options={options}
            value={chosen}
            onChange={(event) => guides.settings.Set({ ...guides.settings.Get(), model: event.value ?? "" })}
          />
        </settingsRow>
      </settingsList>
    </col>
  )
}
