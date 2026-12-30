import type { PiWebSettings } from "../app/types.js";

/**
 * The Helper model page of Preferences: one select that chooses the model
 * pi-web and its extensions ask for quick side tasks. Empty means each
 * session's own model.
 */

type ListedModel = { provider: string; id: string; name?: string };
type Chosen = { provider: string; id: string };

const token = (model: Chosen) => `${model.provider}:${model.id}`;
export const ownModelLabel = "Each session's own model";

/** The label for the chosen model, as shown on the page and in the navigation. */
export function helperModelLabel(chosen: Chosen | undefined, listed: readonly ListedModel[] = []) {
  if (!chosen) return ownModelLabel;
  return listed.find((model) => token(model) === token(chosen))?.name || `${chosen.provider}/${chosen.id}`;
}

export function createHelperModelSettings(options: {
  select: HTMLSelectElement;
  /** The models Preferences offers; the same list extension settings use. */
  fetchModels: () => Promise<unknown[]>;
  patchSettings: (patch: { helper: { model: Chosen | null } }) => Promise<void>;
  onError: (message: string) => void;
  /** Called with the label to show for the page in the navigation. */
  onSummary: (label: string) => void;
}) {
  const { select } = options;
  let listed: ListedModel[] | undefined;
  let chosen: Chosen | undefined;
  let loading = false;

  function draw() {
    const models = listed ?? [];
    const option = (value: string, label: string) => Object.assign(document.createElement("option"), { value, textContent: label });
    // A choice that is no longer offered stays in the list, so the page shows what is stored.
    const missing = chosen && !models.some((model) => token(model) === token(chosen!));
    select.replaceChildren(
      option("", ownModelLabel),
      ...(missing ? [option(token(chosen!), `${chosen!.provider}/${chosen!.id}${listed ? " (not available)" : ""}`)] : []),
      ...models.map((model) => option(token(model), model.name || `${model.provider}/${model.id}`)),
    );
    select.value = chosen ? token(chosen) : "";
    options.onSummary(helperModelLabel(chosen, models));
  }

  select.addEventListener("change", () => {
    const separator = select.value.indexOf(":");
    const model = separator > 0 ? { provider: select.value.slice(0, separator), id: select.value.slice(separator + 1) } : null;
    options.patchSettings({ helper: { model } }).catch((error) => options.onError(error instanceof Error ? error.message : String(error)));
  });

  return {
    /** Show the stored choice. Works before the list of models has arrived. */
    render(settings: PiWebSettings) {
      chosen = settings.helper.model;
      draw();
    },
    /** Ask for the list of models again, so one signed in since the last look appears. */
    async load() {
      if (loading) return;
      loading = true;
      try {
        const models = await options.fetchModels();
        listed = models.filter((model): model is ListedModel =>
          typeof (model as ListedModel)?.provider === "string" && typeof (model as ListedModel)?.id === "string");
        draw();
      } catch { /* The stored choice stays shown; the list is asked for again next time. */ }
      finally { loading = false; }
    },
  };
}
