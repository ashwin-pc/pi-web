import type { SceneSettings, SceneMode } from "./settings.js";
import "./stage.css";
export interface StageLayout {
  w: number;
  h: number;
  stretch: number;
  diameter: number;
}
export interface StageArt {
  land: HTMLCanvasElement;
  light: HTMLCanvasElement;
  dust: HTMLCanvasElement;
}
export function stageLayout(width: number, _height: number, center: number, diameter: number): StageLayout {
  const h = Math.max(126, center * 2),
    w = Math.max(1, Math.min(width, h * 2.86));
  return { w, h, stretch: Math.max(w / h, 1.208), diameter };
}
export function shouldAnimate(state: {
  empty: boolean;
  visible: boolean;
  foreground: boolean;
  motion: boolean;
  supported: boolean;
  lake: boolean;
}) {
  return Object.values(state).every(Boolean);
}

/** Owns only the decorative scene; native identity and chooser remain untouched. */
export function installStage({
  scene,
  chooser,
  onSupport,
  isPanelOpen,
}: {
  scene: HTMLElement;
  chooser: HTMLElement;
  onSupport: (value: boolean) => void;
  isPanelOpen: () => boolean;
}) {
  const identity = chooser.querySelector<HTMLElement>("#identityNewSessionMedia");
  const frame = document.createElement("div"),
    artboard = document.createElement("div"),
    canvas = document.createElement("canvas"),
    view = document.createElement("img");
  frame.id = "swFrame";
  artboard.className = "swStill";
  canvas.id = "stillwaterLake";
  canvas.hidden = true;
  view.hidden = true;
  view.alt = "";
  frame.append(artboard, canvas, view);
  scene.append(frame);
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let style: SceneSettings | undefined,
    mode: SceneMode = "lake",
    photo: string | null = null;
  let layout: StageLayout = { w: 0, h: 0, stretch: 1, diameter: 0 },
    art: StageArt | undefined,
    base: HTMLImageElement | undefined;
  let painter: typeof import("./paint.js") | undefined,
    gpu: ReturnType<typeof import("./engine.js").create> | undefined;
  let loading = false,
    engineLoading = false,
    failed = false,
    lost = false,
    visible = true,
    disposed = false,
    prepared = false;
  let displayed = false,
    lit = false,
    pointerListening = false,
    engineGeneration = 0;
  let assetURL: string | undefined, lastSupport: boolean | undefined;
  let pending = 0,
    previous = 0,
    next = 0,
    time = 0,
    quality = 1,
    slow = 0,
    x = 0,
    y = 0,
    move = 0,
    hit = { x: 0.5, y: 0.7, t: -8 };
  let lastLand = "",
    lastLight = "",
    lastDust = "";
  const empty = () => !chooser.hidden && chooser.getClientRects().length > 0;
  const active = () =>
    !!style &&
    shouldAnimate({
      empty: displayed && !chooser.hidden,
      visible,
      foreground: !document.hidden,
      motion: style.motion && !motion.matches,
      supported: !failed && !lost,
      lake: mode === "lake",
    }) &&
    !disposed;
  function support(value: boolean) {
    if (value !== lastSupport) {
      lastSupport = value;
      onSupport(value);
    }
  }
  function releaseGPU() {
    engineGeneration++;
    gpu?.dispose();
    gpu = undefined;
  }
  function listenToPointer(value: boolean) {
    if (pointerListening === value) return;
    pointerListening = value;
    for (const name of ["pointermove", "pointerdown"] as const) {
      if (value) window.addEventListener(name, pointer, { capture: true, passive: true, signal });
      else window.removeEventListener(name, pointer, true);
    }
  }
  function stop() {
    if (pending) cancelAnimationFrame(pending);
    pending = 0;
    previous = next = 0;
    canvas.hidden = true;
    frame.classList.remove("swLive");
    listenToPointer(false);
  }
  function fail() {
    failed = true;
    stop();
    releaseGPU();
    support(false);
  }
  function avatar() {
    const image = identity?.querySelector<HTMLImageElement>("#identityNewSessionStill");
    if (
      !style?.mascot ||
      !identity ||
      identity.hidden ||
      !image ||
      image.hidden ||
      !image.complete ||
      !image.naturalWidth
    )
      return null;
    const bounds = identity.getBoundingClientRect(),
      imageBounds = image.getBoundingClientRect();
    if (!bounds.width || !bounds.height || !imageBounds.width || !imageBounds.height) return null;
    const mediaStyle = getComputedStyle(identity),
      imageStyle = getComputedStyle(image);
    return mediaStyle.display !== "none" &&
      mediaStyle.visibility !== "hidden" &&
      imageStyle.display !== "none" &&
      imageStyle.visibility !== "hidden"
      ? image
      : null;
  }
  function prepare() {
    // naturalWidth is available as soon as the header arrives. Drawing before
    // the load completes would cache a transparent canvas for this palette.
    if (!style || mode !== "lake" || !displayed || document.hidden || !visible || !painter) return;
    if (!base?.complete || !base.naturalWidth) return;
    const s = style,
      image = avatar(),
      l = [s.night, s.mountains, s.haze, s.horizon, s.stars, s.mist].join(" "),
      m = [s.firelight, s.ripples, s.reflection, image?.currentSrc ?? "", !!image].join(" "),
      d = [s.firelight, s.embers, !!image].join(" ");
    try {
      if (!art || l !== lastLand) {
        const land = painter.landscape(base, s);
        land.className = "swLand";
        art = { land, light: document.createElement("canvas"), dust: document.createElement("canvas") };
        lastLand = l;
        lastLight = lastDust = "";
      }
      if (m !== lastLight) {
        art.light = painter.lightMap(image, s);
        art.light.className = "swLight";
        lastLight = m;
      }
      if (d !== lastDust) {
        art.dust = painter.specks({ ...s, embers: image ? s.embers : 0 });
        art.dust.className = "swDust";
        lastDust = d;
      }
      if (artboard.firstChild !== art.land || artboard.children[1] !== art.light || artboard.children[2] !== art.dust)
        artboard.replaceChildren(art.land, art.light, art.dust);
      prepared = true;
      scene.classList.add("swPrepared");
      scene.classList.toggle("keep", s.keepInChat);
    } catch {
      fail();
    }
  }
  async function load() {
    if (loading || base || !displayed || document.hidden || !visible || mode !== "lake" || disposed) return;
    if (painter && assetURL) {
      base = new Image();
      base.onload = () => {
        if (!disposed) measure();
      };
      base.onerror = fail;
      base.src = assetURL;
      return;
    }
    if (failed) return;
    loading = true;
    try {
      const [paint, url] = await Promise.all([import("./paint.js"), import("./plate.webp")]);
      if (disposed) return;
      painter = paint;
      assetURL = url.default;
    } catch {
      fail();
    } finally {
      loading = false;
      if (!disposed) measure();
    }
  }
  async function loadEngine() {
    if (engineLoading || gpu || !active()) return;
    engineLoading = true;
    const generation = engineGeneration;
    try {
      const gl = canvas.getContext("webgl2", {
        antialias: false,
        depth: false,
        stencil: false,
        alpha: false,
        powerPreference: "low-power",
      });
      if (!gl) {
        fail();
        return;
      }
      const engine = await import("./engine.js");
      if (!active() || generation !== engineGeneration) return;
      gpu = engine.create(canvas, gl);
    } catch {
      fail();
    } finally {
      engineLoading = false;
      sync();
    }
  }
  function draw(t: number) {
    pending = 0;
    if (!active() || !gpu || !art || !style) {
      stop();
      return;
    }
    if (t < next - 0.9) {
      pending = requestAnimationFrame(draw);
      return;
    }
    const span = previous ? t - previous : 0,
      dt = Math.min(0.098, span * 0.001),
      interval = 1000 / (quality < 0.85 ? 18 : 30);
    next = Math.max(t + interval * 0.5, next + interval);
    previous = t;
    time += dt;
    if (span > 83 && ++slow > 9 && quality > 0.7) {
      slow = 0;
      quality *= 0.81;
    } else if (span < 54 && slow > 0) slow--;
    if (t - move > 2600) x = y = 0;
    try {
      const { w, h } = layout,
        dpr = Math.min(2.35, devicePixelRatio || 1, Math.sqrt((w < 680 ? 648000 : 1060000) / (w * h))) * quality;
      const started = performance.now();
      gpu.render({ ...layout, diameter: lit ? layout.diameter : 0 }, art, style, { dpr, x, y, time, dt, hit });
      // Software GL and contended GPUs get a smaller next frame, not a second renderer.
      if (performance.now() - started > 45) quality = Math.max(0.55, quality * 0.81);
      canvas.hidden = false;
      frame.classList.add("swLive");
      pending = requestAnimationFrame(draw);
    } catch {
      fail();
    }
  }
  function sync() {
    if (disposed || !style) return;
    support(!motion.matches && !failed && !lost && mode === "lake");
    if (!style.motion || motion.matches) {
      stop();
      if (gpu || engineLoading) releaseGPU();
    }
    if (!active() || !art || !layout.w) {
      stop();
      return;
    }
    if (!gpu) {
      void loadEngine();
      return;
    }
    listenToPointer(true);
    if (!pending) pending = requestAnimationFrame(draw);
  }
  function measure() {
    if (disposed || !style) return;
    displayed = empty();
    if (displayed && !document.hidden && visible && mode !== "plain") {
      const r = scene.getBoundingClientRect(),
        a = identity?.getBoundingClientRect();
      const center = a?.width
        ? a.top + a.height / 2 - r.top
        : parseFloat(chooser.style.getPropertyValue("--centre")) || r.height * 0.393;
      layout = stageLayout(r.width, r.height, center, a?.width ?? 0);
      const { w, h, stretch, diameter } = layout;
      const props = {
        "--frame-w": w + "px",
        "--frame-h": h + "px",
        "--pin": center + "px",
        "--width": stretch * h + "px",
        "--orb": diameter + "px",
        "--side": Math.min(23, Math.max(0, (w / h - 1.37) * 13.5)) + "%",
      };
      for (const [key, value] of Object.entries(props))
        if (frame.style.getPropertyValue(key) !== value) frame.style.setProperty(key, value);
      const nextLit = !!avatar();
      // Never leave a previously illuminated GPU frame visible after the mascot disappears.
      if (lit !== nextLit) stop();
      lit = nextLit;
      frame.classList.toggle("swDark", !lit);
      if (mode === "photo" && photo) {
        prepared = true;
        scene.classList.add("swPrepared");
        scene.classList.toggle("keep", !!style?.keepInChat);
      }
      void load();
      prepare();
    }
    sync();
  }
  function pointer(e: PointerEvent) {
    if (
      !active() ||
      isPanelOpen() ||
      !e.isPrimary ||
      (e.target instanceof Element && e.target.closest("input,button,textarea,a,select,[role=button]"))
    )
      return;
    const r = canvas.getBoundingClientRect();
    if (!r.width) return;
    const u = (e.clientX - r.left) / r.width,
      v = (e.clientY - r.top) / r.height;
    if (u < 0 || u > 1 || v < 0 || v > 1) return;
    x = 2 * u - 1;
    y = 1 - 2 * v;
    move = performance.now();
    if (e.type === "pointerdown" && v > 0.52 && style?.ripples)
      hit = { x: u, y: Math.max(0.612, Math.min(0.83, v)), t: time };
  }
  const resize = new ResizeObserver(measure);
  resize.observe(scene);
  resize.observe(chooser);
  if (identity) resize.observe(identity);
  const mutation = new MutationObserver(measure);
  mutation.observe(chooser, {
    attributes: true,
    childList: true,
    subtree: true,
    attributeFilter: ["hidden", "src", "srcset", "class", "style"],
  });
  const intersection = new IntersectionObserver((rows) => {
    visible = rows.at(-1)?.isIntersecting ?? false;
    measure();
  });
  intersection.observe(scene);
  const abort = new AbortController(),
    signal = abort.signal;
  identity?.addEventListener("load", measure, { capture: true, signal });
  identity?.addEventListener("error", measure, { capture: true, signal });
  canvas.addEventListener(
    "webglcontextlost",
    (e) => {
      e.preventDefault();
      lost = true;
      stop();
      releaseGPU();
      sync();
    },
    { signal },
  );
  canvas.addEventListener(
    "webglcontextrestored",
    () => {
      lost = false;
      sync();
    },
    { signal },
  );
  motion.addEventListener("change", sync, { signal });
  document.addEventListener("visibilitychange", measure, { signal });
  window.addEventListener(
    "pagehide",
    (e) => {
      stop();
      if (!e.persisted) {
        disposed = true;
        abort.abort();
        resize.disconnect();
        mutation.disconnect();
        intersection.disconnect();
        releaseGPU();
        if (base) {
          base.onload = base.onerror = null;
        }
        art = undefined;
      }
    },
    { signal },
  );
  window.addEventListener("pageshow", measure, { signal });
  return (settings: SceneSettings, kind: SceneMode, photoURL: string | null) => {
    if (disposed) return;
    style = { ...settings };
    mode = kind;
    scene.dataset.mode = kind;
    scene.classList.toggle("keep", style.keepInChat && prepared);
    scene.style.setProperty("--exposure", String(1 - style.dim * 0.01));
    view.hidden = kind !== "photo";
    if (photo !== photoURL) {
      photo = photoURL;
      if (photo) view.src = photo;
      else view.removeAttribute("src");
    }
    if (kind === "photo" && photo && empty()) {
      prepared = true;
      scene.classList.add("swPrepared");
      scene.classList.toggle("keep", style.keepInChat);
    }
    measure();
  };
}
