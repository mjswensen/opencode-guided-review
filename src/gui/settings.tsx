import { createLatest } from "@opencode/plugin/gui"
import { formatModel } from "../guide.ts"
import type { Ctx } from "./state.ts"

export function GuideSettings(props: { readonly ctx: Ctx; readonly target?: string }) {
  const { ctx } = props
  const ui = ctx.ui

  const models = createLatest(
    () => true,
    async () => {
      const result = await ctx.client.model.list({ types: ["chat"] })
      return result.data
        .map((model) => ({ value: formatModel(model), label: `${model.name} (${formatModel(model)})` }))
        .sort((a, b) => a.label.localeCompare(b.label))
    },
  )

  const options = () => {
    const list = [{ value: "", label: ctx.t("settings.model.default") }, ...(models.latest ?? [])]
    const chosen = ctx.stores.settings.value.model
    // Keep a saved model selectable even if its provider is currently unavailable.
    return chosen && !list.some((option) => option.value === chosen) ? [...list, { value: chosen, label: chosen }] : list
  }

  return (
    <ui.SettingsLayout title={ctx.t("settings.title")} description={ctx.t("settings.description")}>
      <ui.SettingsSection>
        <ui.SettingsRow id="model" title={ctx.t("settings.model")} description={ctx.t("settings.model.description")}>
          <ui.Select
            label={ctx.t("settings.model")}
            options={options()}
            value={ctx.stores.settings.value.model}
            disabled={models.loading && !models.latest}
            onChange={(value) => ctx.stores.settings.update((draft) => void (draft.model = value))}
          />
        </ui.SettingsRow>
      </ui.SettingsSection>
    </ui.SettingsLayout>
  )
}
