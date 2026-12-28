import {
  brief,
  defaults,
  loadSettings,
  parseScene,
  saveSettings,
  type SceneMode,
  type SceneSettings,
} from "./settings.js";
import css from "./panel.css?inline";
import markup from "./panel.html?raw";

interface PanelOptions {
  button: HTMLButtonElement;
  chooser: HTMLElement;
  update: (style: SceneSettings, mode: SceneMode, photo: string | null) => void;
  restoreFocus: () => void;
}
interface Selection {
  style: SceneSettings;
  mode: SceneMode;
  photo: string | null;
}

/** Isolated, settings-only UI. Neither the agent nor the conversation is accessed. */
export function installPanel({ button, chooser, update, restoreFocus }: PanelOptions): {
  isOpen: () => boolean;
  setMotionSupported: (supported: boolean) => void;
} {
  const host = document.createElement("div");
  host.id = "backgroundAppearance";
  document.body.append(host);
  const root = host.attachShadow({ mode: "open" });
  const stylesheet = document.createElement("style");
  stylesheet.textContent = css;
  const template = document.createElement("template");
  // Bundled, static markup only; imported settings and file contents never become HTML.
  template.innerHTML = markup;
  root.append(stylesheet, template.content.cloneNode(true));
  installIcons(root);
  const get = <T extends HTMLElement = HTMLElement>(id: string): T => {
    const element = root.getElementById(id);
    if (!element) throw Error(`Missing Stillwater control: ${id}`);
    return element as T;
  };
  const sheet = get<HTMLDialogElement>("sheet");
  const note = get("notice");
  const input = get<HTMLTextAreaElement>("json");
  const apply = get<HTMLButtonElement>("apply");
  const manual = get<HTMLTextAreaElement>("manual");
  const dim = get<HTMLInputElement>("dim");
  const motion = get<HTMLButtonElement>("motion");
  let { style, mode } = loadSettings();
  let photo: string | null = null;
  let original: Selection | null = null;
  let serial = 0;
  let editing = false;
  let motionSupported = true;

  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("aria-expanded", "false");
  function status(message = "", error = false): void {
    note.textContent = message;
    note.hidden = !message;
    note.classList.toggle("error", error);
  }
  function renderMotionControl(): void {
    motion.disabled = !motionSupported || mode !== "lake";
    motion.setAttribute("aria-checked", String(!motion.disabled && style.motion));
    motion.title =
      mode !== "lake" ? "Still image" : motionSupported ? "Animate Stillwater" : "Reduced motion or no WebGL 2";
  }
  function render(): void {
    // Pass a copy so a rendering consumer cannot mutate the pending/committed settings.
    update({ ...style }, mode, photo);
    for (const key of ["mascot", "keepInChat"] as const) get(key).setAttribute("aria-checked", String(style[key]));
    renderMotionControl();
    for (const key of ["lake", "photo", "plain"]) get(key).setAttribute("aria-pressed", String(key === mode));
    dim.value = String(style.dim);
    get("level").textContent = style.dim + "%";
    dim.disabled = get<HTMLButtonElement>("keepInChat").disabled = mode === "plain";
  }
  function place(): void {
    if (!sheet.open) return;
    const desired = window.innerHeight - chooser.getBoundingClientRect().bottom + 6;
    // Installed windows can reserve a title bar above the app.
    const appTop = chooser.closest(".app")?.getBoundingClientRect().top ?? 0;
    const maxBottom = window.innerHeight - appTop - sheet.offsetHeight - 8;
    sheet.style.setProperty("--bottom", Math.max(8, Math.min(maxBottom, desired)) + "px");
  }
  function panel(custom: boolean): void {
    serial++;
    editing = custom;
    status();
    get("main").hidden = custom;
    get("agent").hidden = !custom;
    get("back").hidden = !custom;
    get("reset").hidden = custom;
    get("title").textContent = custom ? "Customize Stillwater" : "Background";
    apply.textContent = custom ? "Preview" : "Done";
    apply.disabled = custom;
    manual.hidden = true;
    manual.value = "";
    input.value = "";
    sheet.scrollTop = 0;
    place();
    if (sheet.open) get(custom ? "back" : "custom").focus({ preventScroll: true });
  }
  function close(save = false): void {
    if (!sheet.open || !original) return;
    serial++;
    if (save) saveSettings(style, mode);
    else {
      ({ style, mode, photo } = original);
      render();
    }
    original = null;
    sheet.close();
    button.setAttribute("aria-expanded", "false");
    restoreFocus();
  }
  function preview(): void {
    try {
      style = parseScene(input.value, style);
      mode = "lake";
      panel(false);
      render();
      status("Previewing your settings. Done keeps them here.");
    } catch (error) {
      status(message(error), true);
    }
  }
  button.addEventListener("click", () => {
    if (sheet.open || chooser.hidden) return;
    original = { style: { ...style }, mode, photo };
    panel(false);
    sheet.showModal();
    button.setAttribute("aria-expanded", "true");
    place();
    get("close").focus({ preventScroll: true });
  });
  get("close").addEventListener("click", () => close());
  apply.addEventListener("click", () => (editing ? preview() : close(true)));
  get("reset").addEventListener("click", () => {
    serial++;
    style = { ...defaults };
    mode = "lake";
    photo = null;
    status();
    render();
  });
  get("custom").addEventListener("click", () => panel(true));
  get("back").addEventListener("click", () => panel(false));
  for (const key of ["mascot", "motion", "keepInChat"] as const)
    get(key).addEventListener("click", () => {
      serial++;
      style = { ...style, [key]: !style[key] };
      render();
    });
  dim.addEventListener("input", () => {
    serial++;
    style = { ...style, dim: Number(dim.value) };
    render();
  });
  for (const kind of ["lake", "plain"] as const)
    get(kind).addEventListener("click", () => {
      serial++;
      mode = kind;
      status();
      render();
    });
  get("photo").addEventListener("click", () => {
    serial++;
    get<HTMLInputElement>("file").click();
  });
  const fileInput = get<HTMLInputElement>("file");
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (!file || !sheet.open) return;
    const ticket = ++serial;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size > 24 * 1024 * 1024 || file.size === 0) {
      status("Choose a JPG, PNG or WebP under 24 MB.", true);
      return;
    }
    try {
      const bitmap = await createImageBitmap(file);
      try {
        if (serial !== ticket || !sheet.open) return;
        // Bound decoded dimensions as well as encoded size before allocating a canvas.
        if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 64_000_000)
          throw Error("Choose an image with at most 64 megapixels.");
        const factor = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(bitmap.width * factor));
        canvas.height = Math.max(1, Math.round(bitmap.height * factor));
        const context = canvas.getContext("2d");
        if (!context) throw Error("This image could not be opened.");
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        photo = canvas.toDataURL("image/webp", 0.92);
        mode = "photo";
        status("Photos stay in memory only. Reloading restores Stillwater.");
        render();
      } finally {
        bitmap.close();
      }
    } catch (error) {
      if (ticket === serial)
        status(
          error instanceof Error && error.message.includes("64 megapixels")
            ? error.message
            : "This image could not be opened.",
          true,
        );
    }
  });
  get("copy").addEventListener("click", async () => {
    const instructions = brief(style);
    const ticket = ++serial;
    let copied = false;
    try {
      await navigator.clipboard.writeText(instructions);
      copied = true;
    } catch {
      /* Manual fallback below. */
    }
    if (ticket !== serial || !sheet.open || !editing) return;
    if (!copied) {
      manual.value = instructions;
      manual.hidden = false;
      manual.focus();
      manual.select();
      try {
        copied = document.execCommand("copy");
      } catch {
        /* Keep selectable instructions visible. */
      }
      manual.hidden = copied;
      if (copied) get("copy").focus({ preventScroll: true });
    }
    status(
      copied
        ? "Copied. Add your request when you paste this into your agent."
        : "Select and copy the instructions above.",
    );
  });
  get("import").addEventListener("click", () => {
    serial++;
    get<HTMLInputElement>("recipe").click();
  });
  const recipe = get<HTMLInputElement>("recipe");
  recipe.addEventListener("change", async () => {
    const file = recipe.files?.[0];
    recipe.value = "";
    if (!file || !sheet.open || !editing) return;
    const ticket = ++serial;
    try {
      if (file.size > 4096) throw Error("Use a settings file up to 4 KB.");
      const text = await file.text();
      if (ticket !== serial || !sheet.open || !editing) return;
      input.value = text;
      apply.disabled = !text.trim();
      preview();
    } catch (error) {
      if (ticket === serial) status(message(error), true);
    }
  });
  input.addEventListener("input", () => {
    serial++;
    status();
    apply.disabled = !input.value.trim();
  });
  // Keep application shortcuts out of text inputs and switches; native dialog handles Escape.
  for (const event of ["keydown", "keyup", "keypress"]) root.addEventListener(event, (e) => e.stopPropagation());
  sheet.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  sheet.addEventListener("click", (event) => {
    if (event.target !== sheet) return;
    const bounds = sheet.getBoundingClientRect();
    if (
      event.clientX < bounds.left ||
      event.clientX > bounds.right ||
      event.clientY < bounds.top ||
      event.clientY > bounds.bottom
    )
      close();
  });
  new MutationObserver(() => {
    if (chooser.hidden) close();
  }).observe(chooser, { attributes: true, attributeFilter: ["hidden"] });
  new ResizeObserver(place).observe(sheet);
  window.addEventListener("resize", place);
  render();
  return {
    isOpen: () => sheet.open,
    setMotionSupported: (supported) => {
      motionSupported = supported;
      // Do not call update here: renderers may report support from their update callback.
      renderMotionControl();
    },
  };
}
function message(error: unknown): string {
  return error instanceof Error ? error.message : "These settings could not be opened.";
}

const icons: Record<string, readonly [string, Record<string, string>][]> = {
  lake: [
    ["path", { d: "m2 17 6.6-10L13 14l3-4.5L22 17M3 20h18" }],
    ["path", { d: "M17 2v5m-2.5-2.5h5" }],
  ],
  photo: [
    ["rect", { x: "3", y: "3", width: "18", height: "18", rx: "4" }],
    ["path", { d: "m3 17 5-5 4 4 5-6 4 5M9 20l3-4" }],
    ["circle", { cx: "9", cy: "8", r: "1.2" }],
  ],
  plain: [
    ["circle", { cx: "12", cy: "12", r: "8.5" }],
    ["path", { d: "M6 18 18 6" }],
  ],
  spark: [["path", { d: "M10 3Q11 12 19 13Q11 14 10 22Q9 14 1 13Q9 12 10 3ZM19 2V8M16 5H22" }]],
  x: [["path", { d: "m6 6 12 12M18 6 6 18" }]],
  back: [["path", { d: "M19 12H5m7-7-7 7 7 7" }]],
  next: [["path", { d: "m9 6 6 6-6 6" }]],
  copy: [
    ["rect", { x: "8", y: "8", width: "13", height: "13", rx: "3" }],
    ["path", { d: "M4 16a2 2 0 0 1-2-2V5a3 3 0 0 1 3-3h9a2 2 0 0 1 2 2" }],
  ],
  file: [["path", { d: "M5 3h8l6 6v12H5ZM13 3v6h6M9 13h6m-6 4h4" }]],
};
function installIcons(root: ShadowRoot): void {
  const namespace = "http://www.w3.org/2000/svg";
  for (const target of root.querySelectorAll<HTMLElement>("[data-icon]")) {
    const svg = document.createElementNS(namespace, "svg");
    for (const [key, value] of Object.entries({
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.7",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    }))
      svg.setAttribute(key, value);
    for (const [tag, attributes] of icons[target.dataset.icon ?? ""] ?? []) {
      const shape = document.createElementNS(namespace, tag);
      for (const [key, value] of Object.entries(attributes)) shape.setAttribute(key, value);
      svg.append(shape);
    }
    target.append(svg);
  }
}
