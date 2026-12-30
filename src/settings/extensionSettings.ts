import { iconElement } from "../app/icons.js";
import type { SettingsSearchFieldTarget } from "./settingsSearch.js";
import type { ApiClient } from "../app/api.js";
import type {
  AppState,
  WebFieldDescriptor,
  WebSelectOption,
  WebSettingsSchema,
  WebSettingsValidationError,
} from "../app/types.js";

type ModelOption = { provider: string; id: string; name?: string };

type Values = Record<string, unknown>;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  const { class: className, ...rest } = props as Record<string, unknown>;
  if (className) node.className = String(className);
  Object.assign(node, rest);
  for (const child of children) node.append(typeof child === "string" ? document.createTextNode(child) : child);
  return node;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function fieldDefault(field: WebFieldDescriptor): unknown {
  if (field.default !== undefined) return field.default;
  switch (field.type) {
    case "toggle": return false;
    case "number": return field.min ?? 0;
    case "list": return [];
    default: return "";
  }
}

function defaultsFor(schema: WebSettingsSchema): Values {
  const out: Values = {};
  for (const f of schema.fields) out[f.key] = fieldDefault(f);
  return out;
}

let rowSeq = 0;
function newRowId(): string {
  rowSeq += 1;
  return `r${Date.now().toString(36)}${rowSeq.toString(36)}`;
}

function newRow(itemFields: WebFieldDescriptor[]): Values {
  const row: Values = { __id: newRowId() };
  for (const f of itemFields) row[f.key] = fieldDefault(f);
  return row;
}

export type ExtensionSettingsController = {
  render: () => void;
  destination: (id: string) => { pageId: string; target: HTMLElement } | undefined;
};

export function createExtensionSettings(options: {
  container: HTMLElement;
  api: ApiClient;
  state: AppState;
  fetchModels: () => Promise<ModelOption[]>;
  setStatus: (message: string, isError?: boolean) => void;
  notifyError: (message: string) => void;
  onStructureChange: () => void;
  openExtensionHealth: () => void;
}): ExtensionSettingsController {
  const { container, api, state, fetchModels, setStatus, notifyError, onStructureChange, openExtensionHealth } = options;
  const panel = container.closest<HTMLElement>("#settingsPanel")!;
  const navigation = panel.querySelector<HTMLElement>("#extensionSettingsNavigation")!;
  const destinations = new Map<string, { pageId: string; target: HTMLElement }>();

  // Per-owner editable draft + last-seen errors, keyed by owner id.
  const drafts = new Map<string, Values>();
  const errors = new Map<string, WebSettingsValidationError[]>();
  const openRows = new Set<string>();
  let modelOptions: WebSelectOption[] | undefined;
  let modelsLoading = false;
  let lastRenderStructureKey: string | undefined;

  function storedFor(id: string) {
    return state.settings.extensions?.[id];
  }

  function ensureDraft(schema: WebSettingsSchema): Values {
    let draft = drafts.get(schema.id);
    if (!draft) {
      const stored = storedFor(schema.id)?.values;
      draft = isRecord(stored) ? structuredClone(stored) : defaultsFor(schema);
      drafts.set(schema.id, draft);
    }
    return draft;
  }

  function ensureModels() {
    if (modelOptions || modelsLoading) return;
    modelsLoading = true;
    fetchModels().then((models) => {
      modelOptions = models.map((m) => ({ value: `${m.provider}:${m.id}`, label: m.name ? `${m.name}` : `${m.provider}/${m.id}` }));
      modelsLoading = false;
      render();
    }).catch(() => { modelsLoading = false; });
  }

  function optionsForSelect(field: WebFieldDescriptor, ownerDraft: Values): WebSelectOption[] {
    if (field.options) return field.options;
    if (field.optionsSource === "models") { ensureModels(); return modelOptions ?? []; }
    if (field.optionsFromField) {
      const [listKey, itemKey] = field.optionsFromField.split(".");
      const list = ownerDraft[listKey];
      if (!Array.isArray(list) || !itemKey) return [];
      return list
        .filter((r): r is Values => isRecord(r) && typeof r[itemKey] === "string" && Boolean((r[itemKey] as string).trim()))
        .map((r) => ({ value: r[itemKey] as string }));
    }
    return [];
  }

  function errorAt(id: string, path: string): string | undefined {
    return errors.get(id)?.find((e) => e.path === path)?.message;
  }

  function addAriaDescription(control: HTMLElement, descriptionId: string): void {
    const ids = new Set((control.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean));
    ids.add(descriptionId);
    control.setAttribute("aria-describedby", Array.from(ids).join(" "));
  }

  function markRequired(control: HTMLElement, required: boolean | undefined): void {
    if (!required) return;
    control.setAttribute("aria-required", "true");
    if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement) {
      control.required = true;
    }
  }

  function fieldRow(labelText: string, control: HTMLElement, descr: string | undefined, errText: string | undefined): HTMLElement {
    const label = el("label", { class: "settingsField extSettingsField" });
    label.append(el("span", {}, [labelText]));
    label.append(control);
    const input = control.matches("input, select, textarea") ? control : control.querySelector("input, select, textarea");
    input?.setAttribute("aria-label", labelText);
    if (descr) label.append(el("span", { class: "settingsHint extSettingsHint" }, [descr]));
    if (errText) {
      const err = el("span", { class: "extSettingsError" }, [errText]);
      err.setAttribute("role", "alert");
      const ctrlId = control.id || `ext-${Math.random().toString(36).slice(2)}`;
      control.id = ctrlId;
      err.id = `${ctrlId}-err`;
      control.setAttribute("aria-invalid", "true");
      addAriaDescription(control, err.id);
      label.append(err);
    }
    return label;
  }

  // Render one scalar/select control bound to obj[field.key]. `onValueChanged`
  // runs in the same event as the assignment, before a structural re-render.
  function scalarControl(
    id: string,
    field: WebFieldDescriptor,
    obj: Values,
    ownerDraft: Values,
    onStructural: () => void,
    onValueChanged?: (value: unknown) => void,
  ): HTMLElement {
    const value = obj[field.key];
    const assign = (next: unknown) => {
      obj[field.key] = next;
      onValueChanged?.(next);
    };
    if (field.type === "toggle") {
      const input = el("input", { type: "checkbox", checked: Boolean(value) });
      markRequired(input, field.required);
      input.addEventListener("change", () => { assign(input.checked); });
      const wrap = el("span", { class: "extSettingsToggle" }, [input]);
      if (field.required) wrap.setAttribute("aria-required", "true");
      return wrap;
    }
    if (field.type === "select") {
      const select = el("select");
      markRequired(select, field.required);
      const opts = optionsForSelect(field, ownerDraft);
      select.append(el("option", { value: "" }, [field.required ? "Select…" : "— none —"]));
      for (const o of opts) select.append(el("option", { value: o.value }, [o.label ?? o.value]));
      select.value = typeof value === "string" ? value : "";
      // keep an unavailable stored value visible
      if (typeof value === "string" && value && select.value !== value) {
        select.append(el("option", { value }, [`${value} (unavailable)`]));
        select.value = value;
      }
      select.addEventListener("change", () => { assign(select.value); });
      return select;
    }
    if (field.type === "list") {
      let serialized: string;
      try {
        serialized = JSON.stringify(value, null, 2) ?? "[]";
      } catch {
        serialized = "(value could not be displayed)";
      }
      const placeholder = el("textarea", {
        value: `Nested list editing is unavailable here.\n${serialized}`,
        rows: 3,
        disabled: true,
        readOnly: true,
        title: "Nested lists cannot be edited in this control",
      });
      placeholder.setAttribute("aria-disabled", "true");
      placeholder.setAttribute("aria-readonly", "true");
      return placeholder;
    }
    if (field.type === "textarea") {
      const ta = el("textarea", { value: typeof value === "string" ? value : "", rows: 3 });
      markRequired(ta, field.required);
      if (field.maxLength) ta.maxLength = field.maxLength;
      ta.addEventListener("input", () => { assign(ta.value); });
      return ta;
    }
    if (field.type === "number") {
      const input = el("input", { type: "number", value: value === undefined || value === null ? "" : String(value) });
      markRequired(input, field.required);
      if (field.min !== undefined) input.min = String(field.min);
      if (field.max !== undefined) input.max = String(field.max);
      input.addEventListener("input", () => { assign(input.value === "" ? undefined : input.valueAsNumber); });
      return input;
    }
    // text
    const input = el("input", { type: "text", value: typeof value === "string" ? value : "" });
    markRequired(input, field.required);
    if (field.maxLength) input.maxLength = field.maxLength;
    // Keep controls mounted through blur: change fires between pointerdown and
    // click, so a structural redraw here would swallow Save or a search jump.
    // References and list titles follow the draft synchronously without a redraw.
    input.addEventListener("input", () => { assign(input.value); });
    input.addEventListener("change", () => {
      assign(input.value);
    });
    return input;
  }

  // A default-ref is a top-level select whose options come from a list column
  // (optionsFromField). We render it as a per-row star toggle instead of a
  // separate dropdown, and skip the standalone select.
  type DefaultRef = { selectKey: string; itemKey: string; label: string; required?: boolean };

  function domIdPart(value: string): string {
    return value.replace(/[^a-zA-Z0-9_-]/g, "-");
  }

  function listControl(schema: WebSettingsSchema, field: WebFieldDescriptor, ownerDraft: Values, defaultRef?: DefaultRef): HTMLElement {
    const wrap = el("div", { class: "extSettingsList" });
    wrap.setAttribute("role", "group");
    wrap.setAttribute("aria-label", field.label);
    if (field.required) wrap.setAttribute("aria-required", "true");
    const rows = (Array.isArray(ownerDraft[field.key]) ? ownerDraft[field.key] : []) as Values[];
    // Older persisted rows may predate ids; establish identity before resolving
    // a value-based reference so the same row is tracked through its edit.
    for (const row of rows) {
      if (isRecord(row) && typeof row.__id !== "string") row.__id = newRowId();
    }
    const itemFields = field.itemFields ?? [];
    const rerender = () => render(true);
    const titleField = itemFields.find((f) => f.type === "text");
    const metaField = itemFields.find((f) => f.type === "select");
    // Resolve the referenced row once, before any edit. The stable id remains
    // valid while input/change events update the row's referenced column.
    const referencedRowIdBeforeEdit = defaultRef
      ? rows.find((r) => isRecord(r) && r[defaultRef.itemKey] === ownerDraft[defaultRef.selectKey] && r[defaultRef.itemKey] !== "")?.__id
      : undefined;
    const referenceError = defaultRef ? errorAt(schema.id, defaultRef.selectKey) : undefined;
    const referenceErrorId = `ext-${domIdPart(schema.id)}-${domIdPart(defaultRef?.selectKey ?? field.key)}-ref-err`;

    rows.forEach((row, i) => {
      if (!isRecord(row)) return;
      const rid = row.__id as string;
      const open = openRows.has(rid);
      const hasError = itemFields.some((f) => errorAt(schema.id, `${field.key}[${i}].${f.key}`));
      const isDefault = Boolean(defaultRef) && ownerDraft[defaultRef!.selectKey] === row[defaultRef!.itemKey] && row[defaultRef!.itemKey] !== "";
      const rowEl = el("div", { class: `extAccRow${open ? " open" : ""}${hasError ? " hasError" : ""}` });
      rowEl.dataset.settingsListRow = rid;

      const headRow = el("div", { class: "extAccHeadRow" });
      const titleText = String((titleField && row[titleField.key]) || "").trim() || "(unnamed)";
      if (defaultRef) {
        const star = el("button", { type: "button", class: `extAccStar${isDefault ? " on" : ""}`, title: isDefault ? `Default ${defaultRef.label}` : `Make default ${defaultRef.label}` }, [isDefault ? "★" : "☆"]);
        star.dataset.settingsListField = `reference:${defaultRef.selectKey}`;
        star.setAttribute("aria-label", `${isDefault ? "Default" : "Make default"} ${defaultRef.label}: ${titleText}`);
        star.setAttribute("aria-pressed", String(isDefault));
        if (defaultRef.required) star.setAttribute("aria-required", "true");
        if (referenceError) {
          star.setAttribute("aria-invalid", "true");
          addAriaDescription(star, referenceErrorId);
        }
        star.addEventListener("click", () => { ownerDraft[defaultRef.selectKey] = row[defaultRef.itemKey]; rerender(); });
        headRow.append(star);
      }
      const head = el("button", { type: "button", class: "extAccHead" });
      head.setAttribute("aria-expanded", String(open));
      head.setAttribute("aria-label", `Edit ${field.label}: ${titleText}`);
      head.append(el("span", { class: "extAccName" }, [titleText]));
      if (metaField) {
        const val = row[metaField.key];
        const opts = optionsForSelect(metaField, ownerDraft);
        const label = typeof val === "string" && val ? (opts.find((o) => o.value === val)?.label ?? val) : "—";
        head.append(el("span", { class: "extAccMeta" }, [label]));
      }
      head.append(el("span", { class: "extAccChev" }, ["⌄"]));
      head.addEventListener("click", () => { if (open) openRows.delete(rid); else openRows.add(rid); rerender(); });
      headRow.append(head);
      rowEl.append(headRow);

      function updateTitle() {
        const title = String((titleField && row[titleField.key]) || "").trim() || "(unnamed)";
        head.querySelector(".extAccName")!.textContent = title;
        head.setAttribute("aria-label", `Edit ${field.label}: ${title}`);
        if (defaultRef) {
          for (const button of rowEl.querySelectorAll(".extAccStar, .extAccRowActions .extSettingsLink:not(.danger)")) {
            button.setAttribute("aria-label", `${isDefault ? "Default" : "Make default"} ${defaultRef.label}: ${title}`);
          }
        }
        rowEl.querySelector(".extAccRowActions .danger")?.setAttribute("aria-label", `Delete ${field.label} item: ${title}`);
      }

      if (open) {
        const body = el("div", { class: "extAccBody" });
        for (const item of itemFields) {
          const followsReference = Boolean(defaultRef)
            && item.key === defaultRef!.itemKey
            && rid === referencedRowIdBeforeEdit;
          const ctrl = scalarControl(
            schema.id,
            item,
            row,
            ownerDraft,
            rerender,
            next => {
              if (followsReference) ownerDraft[defaultRef!.selectKey] = next;
              if (item.key === titleField?.key) updateTitle();
            },
          );
          const itemRow = fieldRow(item.label, ctrl, item.description, errorAt(schema.id, `${field.key}[${i}].${item.key}`));
          itemRow.dataset.settingsListField = `item:${item.key}`;
          body.append(itemRow);
        }
        const actions = el("div", { class: "extAccRowActions" });
        if (defaultRef) {
          const mk = el("button", { type: "button", class: "extSettingsLink", disabled: isDefault }, [isDefault ? "★ Default" : "☆ Make default"]);
          mk.setAttribute("aria-label", `${isDefault ? "Default" : "Make default"} ${defaultRef.label}: ${titleText}`);
          if (defaultRef.required) mk.setAttribute("aria-required", "true");
          if (referenceError) {
            mk.setAttribute("aria-invalid", "true");
            addAriaDescription(mk, referenceErrorId);
          }
          mk.addEventListener("click", () => { ownerDraft[defaultRef.selectKey] = row[defaultRef.itemKey]; rerender(); });
          actions.append(mk);
        }
        const remove = el("button", { type: "button", class: "extSettingsLink danger" }, ["Delete"]);
        remove.setAttribute("aria-label", `Delete ${field.label} item: ${titleText}`);
        remove.addEventListener("click", () => {
          // Keep a deleted row's reference intact. Validation reports the
          // dangling value on the referencing field for the user to resolve.
          rows.splice(i, 1); openRows.delete(rid); rerender();
        });
        actions.append(remove);
        body.append(actions);
        rowEl.append(body);
      }
      wrap.append(rowEl);
    });

    const listErr = errorAt(schema.id, field.key);
    if (listErr) {
      const e = el("span", { class: "extSettingsError" }, [listErr]);
      e.id = `ext-${domIdPart(schema.id)}-${domIdPart(field.key)}-list-err`;
      e.setAttribute("role", "alert");
      wrap.setAttribute("aria-invalid", "true");
      addAriaDescription(wrap, e.id);
      wrap.append(e);
    }
    if (referenceError) {
      const e = el("span", { class: "extSettingsError" }, [referenceError]);
      e.id = referenceErrorId;
      e.setAttribute("role", "alert");
      wrap.setAttribute("aria-invalid", "true");
      addAriaDescription(wrap, e.id);
      wrap.append(e);
    }

    const atMax = field.maxItems !== undefined && rows.length >= field.maxItems;
    const singular = field.label.replace(/ies$/i, "y").replace(/s$/i, "");
    const add = el("button", { type: "button", class: "extSettingsAdd", disabled: atMax }, [`+ Add ${singular.toLowerCase()}`]);
    add.addEventListener("click", () => {
      const r = newRow(itemFields);
      rows.push(r);
      ownerDraft[field.key] = rows;
      openRows.add(r.__id as string); // open the new row for immediate editing
      rerender();
    });
    wrap.append(add);
    return wrap;
  }

  function applyResponseSettings(data: unknown): boolean {
    if (!isRecord(data) || !isRecord(data.settings)) return false;
    state.settings = data.settings as AppState["settings"];
    return true;
  }

  async function reloadSettingsFromServer(): Promise<void> {
    const res = await fetch("/api/settings", { headers: api.headers() });
    const data: unknown = await res.json().catch(() => ({}));
    if (!res.ok || !applyResponseSettings(data)) {
      const message = isRecord(data) && typeof data.error === "string" ? data.error : `HTTP ${res.status}`;
      throw new Error(message);
    }
  }

  async function save(schema: WebSettingsSchema) {
    const draft = ensureDraft(schema);
    const expectedRevision = storedFor(schema.id)?.revision ?? 0;
    setStatus("Saving…");
    try {
      const res = await fetch(`/api/settings/extensions/${encodeURIComponent(schema.id)}`, {
        method: "PATCH",
        headers: api.headers(),
        body: JSON.stringify({ values: draft, expectedRevision }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 422 && Array.isArray(data.errors)) {
        errors.set(schema.id, data.errors);
        render(true);
        setStatus(`Fix ${data.errors.length} field${data.errors.length === 1 ? "" : "s"}`, true);
        return;
      }
      if (res.status === 409) {
        errors.delete(schema.id);
        drafts.delete(schema.id);
        try {
          // Current conflict responses only carry the latest revision. Prefer
          // settings on the response when available, otherwise fetch them.
          if (!applyResponseSettings(data)) await reloadSettingsFromServer();
        } finally {
          render(true);
        }
        setStatus("Changed elsewhere — reloaded latest", true);
        return;
      }
      if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
      errors.delete(schema.id);
      if (applyResponseSettings(data)) {
        // Recreate from the canonical server response (trimmed/coerced values
        // and the new revision) rather than waiting for a broadcast.
        drafts.delete(schema.id);
        render(true);
      }
      setStatus("Saved");
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setStatus(msg, true);
      notifyError(msg);
    }
  }

  async function reset(id: string) {
    setStatus("Resetting…");
    try {
      const expectedRevision = storedFor(id)?.revision ?? 0;
      const res = await fetch(`/api/settings/extensions/${encodeURIComponent(id)}/reset`, {
        method: "POST",
        headers: api.headers(),
        body: JSON.stringify({ expectedRevision }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409) {
        errors.delete(id);
        drafts.delete(id);
        try {
          if (!applyResponseSettings(data)) await reloadSettingsFromServer();
        } finally {
          render(true);
        }
        setStatus("Changed elsewhere — reloaded latest", true);
        return;
      }
      if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
      if (!applyResponseSettings(data)) await reloadSettingsFromServer();
      drafts.delete(id);
      errors.delete(id);
      render(true);
      setStatus("Reset");
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setStatus(msg, true);
      notifyError(msg);
    }
  }

  function renderSchema(schema: WebSettingsSchema): HTMLElement {
    const draft = ensureDraft(schema);
    const section = el("section", { class: "settingsSection extSettingsSection" });
    section.dataset.extensionSettingsId = schema.id;
    section.append(el("div", { class: "extSettingsSectionHeader" }, [el("h4", {}, [schema.title]), extensionTag(schema.id)]));
    if (schema.migrationError) {
      const warning = el("div", { class: "extSettingsError extSettingsMigrationWarning" }, [
        "Your stored settings were reset to defaults because migration failed. The previous values were kept as a backup. ",
        schema.migrationError,
      ]);
      warning.setAttribute("role", "alert");
      section.append(warning);
    }

    // Detect default-ref selects (rendered as per-row stars on their list).
    const defaultRefByList = new Map<string, DefaultRef>();
    const skipSelectKeys = new Set<string>();
    for (const f of schema.fields) {
      if (f.type === "select" && f.optionsFromField) {
        const [lk, ik] = f.optionsFromField.split(".");
        if (lk && ik) {
          defaultRefByList.set(lk, { selectKey: f.key, itemKey: ik, label: f.label, required: f.required });
          skipSelectKeys.add(f.key);
        }
      }
    }

    for (const field of schema.fields) {
      if (field.type === "select" && skipSelectKeys.has(field.key)) continue; // shown as row stars
      if (field.type === "list") {
        const group: SettingsSearchFieldTarget = el("div", { class: "extSettingsFieldGroup" });
        const referenced = defaultRefByList.get(field.key);
        // Item fields and top-level references have separately scoped schema keys.
        group.dataset.settingsSearchFields = JSON.stringify([
          ...(field.itemFields ?? []).map(item => ({ key: `item:${item.key}`, label: item.label, keywords: `${item.key} ${item.description || ""}` })),
          ...(referenced ? [{ key: `reference:${referenced.selectKey}`, label: referenced.label, keywords: referenced.selectKey }] : []),
        ]);
        group.resolveSettingsSearchField = key => {
          const rows = draft[field.key];
          const first = Array.isArray(rows) ? rows.find(isRecord) : undefined;
          if (!first) return group;
          openRows.add(first.__id as string);
          group.querySelector(".extSettingsList")!.replaceWith(listControl(schema, field, draft, referenced));
          return group.querySelector<HTMLElement>(`[data-settings-list-row] [data-settings-list-field="${CSS.escape(key)}"]`) || group;
        };
        group.append(el("span", { class: "extSettingsGroupLabel" }, [field.label]));
        if (field.description) group.append(el("span", { class: "settingsHint extSettingsHint" }, [field.description]));
        group.append(listControl(schema, field, draft, defaultRefByList.get(field.key)));
        section.append(group);
      } else {
        const ctrl = scalarControl(schema.id, field, draft, draft, () => render(true));
        const row = fieldRow(field.label, ctrl, field.description, errorAt(schema.id, field.key));
        row.dataset.settingsSearchTerms = field.key;
        section.append(row);
      }
    }
    const actions = el("div", { class: "settingsActions" });
    const saveBtn = el("button", { type: "button" }, ["Save"]);
    saveBtn.addEventListener("click", () => void save(schema));
    const resetBtn = el("button", { type: "button" }, ["Reset"]);
    resetBtn.addEventListener("click", () => void reset(schema.id));
    actions.append(saveBtn, resetBtn);
    section.append(actions);
    return section;
  }

  // "Data retained" card for owners with stored values but no live schema.
  function renderRetained(id: string, valueCount: number): HTMLElement {
    const section = el("section", { class: "settingsSection extSettingsSection extSettingsRetained" });
    section.dataset.extensionSettingsId = id;
    section.append(el("div", { class: "extSettingsSectionHeader" }, [el("h4", {}, [id]), extensionTag(id, true)]));
    section.append(el("p", { class: "settingsHint" }, [`Extension not loaded — ${valueCount} value${valueCount === 1 ? "" : "s"} retained. Load the extension to edit.`]));
    const actions = el("div", { class: "settingsActions" });
    const resetBtn = el("button", { type: "button" }, ["Reset"]);
    resetBtn.addEventListener("click", () => void reset(id));
    actions.append(resetBtn);
    section.append(actions);
    return section;
  }

  function extensionTag(id: string, notLoaded = false) {
    const name = id.split(".")[0];
    const tag = el("button", { type: "button", class: "extSettingsSourceTag" }, [notLoaded ? `${name} · Not loaded` : name]);
    // Schemas do not carry a source path. Runtime health paths cannot reliably
    // identify their registrant, so never infer health from an id prefix.
    tag.setAttribute("aria-label", `${name}, ${notLoaded ? "not loaded" : "health unavailable"}. Open System status, Extensions`);
    tag.addEventListener("click", openExtensionHealth);
    return tag;
  }

  function ownPage(id: string, title: string, summary: string) {
    const pageId = `extension:${id}`;
    const page = el("section", { class: "settingsPage", hidden: true });
    page.dataset.settingsPage = pageId;
    page.id = `extension-settings-page-${id}`;
    const heading = el("h3", { class: "settingsPageTitle", tabIndex: -1, id: `${page.id}-title` }, [title]);
    page.setAttribute("aria-labelledby", heading.id);
    page.append(el("header", { class: "settingsPageHeader" }, [el("span", {}, ["Extension settings"]), heading]));
    const button = el("button", { type: "button", class: "settingsNavButton" });
    button.dataset.settingsPageTarget = pageId;
    button.dataset.settingsSearch = `${title} ${id}`;
    button.setAttribute("aria-controls", page.id);
    button.append(el("span", { class: "settingsNavIcon" }, [iconElement("settings")]), el("span", { class: "settingsNavCopy" }, [el("span", { class: "settingsNavTitle" }, [title]), el("span", { class: "settingsNavSummary" }, [summary])]), el("span", { class: "settingsNavChevron" }, ["›"]));
    navigation.append(button);
    container.append(page);
    return { pageId, page };
  }

  function render(force = false) {
    const schemas = state.webSettingsSchemas ?? [];
    const stored = state.settings.extensions ?? {};
    // Realtime broadcasts often carry no structural change (for example when
    // another session registers the same schemas). Preserve the live controls
    // in that case so an in-progress edit keeps its focus, caret and selection.
    const structureKey = JSON.stringify({ schemas, ownerIds: Object.keys(stored).sort() });
    const active = document.activeElement;
    if (!force && structureKey === lastRenderStructureKey && active instanceof Element && active.closest(".extSettingsSection")) return;

    const registeredIds = new Set(schemas.map((s) => s.id));
    panel.querySelectorAll(".extSettingsSection").forEach(section => section.remove());
    container.replaceChildren();
    navigation.querySelectorAll("button").forEach(button => button.remove());
    destinations.clear();
    lastRenderStructureKey = structureKey;

    for (const schema of [...schemas].sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))) {
      const section = renderSchema(schema);
      const host = schema.placement && panel.querySelector<HTMLElement>(`[data-settings-page="${CSS.escape(schema.placement.page)}"]`);
      if (host) {
        host.append(section);
        destinations.set(schema.id, { pageId: schema.placement!.page, target: section });
      } else {
        const { pageId, page } = ownPage(schema.id, schema.title, schema.id.split(".")[0]);
        page.append(section);
        destinations.set(schema.id, { pageId, target: section });
      }
    }

    const retained = Object.entries(stored).filter(([id]) => !registeredIds.has(id)).sort(([a], [b]) => a.localeCompare(b));
    if (retained.length) {
      const { pageId, page } = ownPage("not-loaded", "Not loaded", "Retained settings · read-only");
      for (const [id, rec] of retained) {
        const section = renderRetained(id, Object.keys(rec?.values ?? {}).length);
        page.append(section);
        destinations.set(id, { pageId, target: section });
      }
    }
    onStructureChange();

    // Drop drafts for owners no longer present so a fresh open re-syncs.
    for (const id of Array.from(drafts.keys())) {
      if (!registeredIds.has(id)) drafts.delete(id);
    }
  }

  return { render, destination: id => destinations.get(id) };
}
