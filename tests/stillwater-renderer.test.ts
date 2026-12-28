import { afterEach, describe, expect, it, vi } from "vitest";
import { installStage, stageLayout, shouldAnimate } from "../src/sessions/stillwater/stage.js";
import { defaults } from "../src/sessions/stillwater/settings.js";

const paint = vi.hoisted(() => ({ landscape: vi.fn(), lightMap: vi.fn(), specks: vi.fn() }));
const engine = vi.hoisted(() => ({ create: vi.fn(), render: vi.fn(), dispose: vi.fn() }));
vi.mock("../src/sessions/stillwater/engine.js", () => ({ create: engine.create }));
vi.mock("../src/sessions/stillwater/paint.js", () => paint);
vi.mock("../src/sessions/stillwater/plate.webp", () => ({ default: "plate.webp" }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

// Deliberately no WebGL or canvas implementation: hidden and Plain sessions
// must work without touching either API, and reduced motion uses only stills.
class NodeStub extends EventTarget {
  hidden = false;
  id = "";
  className = "";
  alt = "";
  src = "";
  naturalWidth = 100;
  naturalHeight = 100;
  complete = true;
  currentSrc = "/avatar.png";
  display = "block";
  bounds = { width: 1000, height: 600, top: 0 };
  selected: NodeStub | null = null;
  getContext = vi.fn(() => ({}));
  children: NodeStub[] = [];
  dataset: Record<string, string> = {};
  values = new Map<string, string>();
  classes = new Set<string>();
  style = {
    setProperty: (k: string, v: string) => this.values.set(k, v),
    getPropertyValue: (k: string) => this.values.get(k) ?? "",
  };
  classList = {
    add: (k: string) => this.classes.add(k),
    remove: (k: string) => this.classes.delete(k),
    toggle: (k: string, v: boolean) => (v ? this.classes.add(k) : this.classes.delete(k)),
  };
  append(...nodes: NodeStub[]) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes: NodeStub[]) {
    this.children = nodes;
  }
  get firstChild() {
    return this.children[0];
  }
  querySelector() {
    return this.selected;
  }
  getClientRects() {
    return this.hidden ? [] : [{}];
  }
  getBoundingClientRect() {
    return this.bounds;
  }
  removeAttribute(name: string) {
    if (name === "src") this.src = "";
  }
}
function environment({ reduced = true, withIdentity = false } = {}) {
  const scene = new NodeStub(),
    chooser = new NodeStub();
  chooser.hidden = true;
  const identity = new NodeStub(),
    avatar = new NodeStub();
  identity.selected = avatar;
  if (withIdentity) chooser.selected = identity;
  const document = Object.assign(new EventTarget(), { hidden: false, createElement: vi.fn(() => new NodeStub()) });
  const window = new EventTarget();
  const observed: (() => void)[] = [];
  class Observer {
    constructor(callback: () => void) {
      observed.push(callback);
    }
    observe() {}
    disconnect() {}
  }
  const images: (NodeStub & { onload: () => void })[] = [];
  class ImageStub extends NodeStub {
    naturalWidth = 0;
    onload = () => {};
    onerror = () => {};
    constructor() {
      super();
      images.push(this);
    }
  }
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", window);
  vi.stubGlobal("Image", ImageStub);
  for (const key of ["ResizeObserver", "MutationObserver", "IntersectionObserver"]) vi.stubGlobal(key, Observer);
  const motion = Object.assign(new EventTarget(), { matches: reduced });
  vi.stubGlobal("matchMedia", () => motion);
  vi.stubGlobal("getComputedStyle", (node: NodeStub) => ({ visibility: "visible", display: node.display }));
  vi.stubGlobal("devicePixelRatio", 1);
  const frames = new Map<number, FrameRequestCallback>();
  let frameID = 0;
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn((callback: FrameRequestCallback) => {
      frames.set(++frameID, callback);
      return frameID;
    }),
  );
  engine.create.mockImplementation(() => ({ render: engine.render, dispose: engine.dispose }));
  vi.stubGlobal(
    "cancelAnimationFrame",
    vi.fn((id: number) => frames.delete(id)),
  );
  paint.landscape.mockImplementation(() => new NodeStub());
  paint.lightMap.mockImplementation(() => new NodeStub());
  paint.specks.mockImplementation(() => new NodeStub());
  const update = installStage({
    scene: scene as unknown as HTMLElement,
    chooser: chooser as unknown as HTMLElement,
    onSupport: vi.fn(),
    isPanelOpen: () => false,
  });
  function draw(t = 100) {
    const callback = frames.values().next().value;
    frames.clear();
    callback?.(t);
  }
  return { scene, chooser, update, images, observed, document, window, motion, identity, avatar, draw };
}

describe("Stillwater renderer policy", () => {
  it("defers assets and painting through existing chats and Plain, then retains an unmoving still", async () => {
    const { scene, chooser, update, images, observed } = environment();
    update({ ...defaults }, "lake", null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(images).toHaveLength(0);
    expect(paint.landscape).not.toHaveBeenCalled();
    chooser.hidden = false;
    update({ ...defaults }, "plain", null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(images).toHaveLength(0);
    update({ ...defaults }, "lake", null);
    await vi.waitFor(() => expect(images).toHaveLength(1));
    images[0].naturalWidth = 100;
    images[0].onload();
    expect(paint.landscape).toHaveBeenCalledTimes(1);
    expect(scene.classes.has("swPrepared")).toBe(true);
    expect(paint.lightMap).toHaveBeenCalledWith(null, expect.any(Object));
    chooser.hidden = true;
    observed[0]();
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    expect(paint.landscape).toHaveBeenCalledTimes(1);
    expect(scene.children[0].children[1].hidden).toBe(true);
  });
  it("does not cache a transparent lake when resize runs between the image header and pixels", async () => {
    const { chooser, update, images, observed, scene } = environment();
    chooser.hidden = false;
    update({ ...defaults }, "lake", null);
    await vi.waitFor(() => expect(images).toHaveLength(1));
    const image = images[0];
    image.complete = false;
    image.naturalWidth = 1920;
    observed[0]();
    expect(paint.landscape).not.toHaveBeenCalled();
    expect(scene.classes.has("swPrepared")).toBe(false);
    image.complete = true;
    image.onload();
    expect(paint.landscape).toHaveBeenCalledTimes(1);
    expect(scene.classes.has("swPrepared")).toBe(true);
  });
  it("does not paint a plate that finishes loading after Send, then prepares it when empty again", async () => {
    const { chooser, update, images, observed } = environment();
    chooser.hidden = false;
    update({ ...defaults }, "lake", null);
    await vi.waitFor(() => expect(images).toHaveLength(1));
    chooser.hidden = true;
    observed[0]();
    images[0].naturalWidth = 100;
    images[0].onload();
    expect(paint.landscape).not.toHaveBeenCalled();
    for (let i = 0; i < 5; i++) observed[0]();
    expect(paint.landscape).not.toHaveBeenCalled();
    chooser.hidden = false;
    observed[0]();
    expect(paint.landscape).toHaveBeenCalledTimes(1);
  });
  it("retains photo carryover after Plain, including selection before the first empty session", () => {
    const { scene, chooser, update, observed } = environment();
    update({ ...defaults }, "plain", null);
    update({ ...defaults }, "photo", "blob:photo");
    expect(scene.classes.has("swPrepared")).toBe(false);
    chooser.hidden = false;
    observed[0]();
    expect(scene.classes.has("swPrepared")).toBe(true);
    expect(scene.classes.has("keep")).toBe(true);
    expect(scene.children[0].children[2].src).toBe("blob:photo");
    expect(paint.landscape).not.toHaveBeenCalled();
  });
  it("updates native-avatar lighting mid-render and releases GPU on reduced motion", async () => {
    const { scene, chooser, update, images, observed, identity, avatar, motion, draw } = environment({
      reduced: false,
      withIdentity: true,
    });
    chooser.hidden = false;
    update({ ...defaults }, "lake", null);
    await vi.waitFor(() => expect(images).toHaveLength(1));
    images[0].naturalWidth = 100;
    images[0].onload();
    await vi.waitFor(() => expect(engine.create).toHaveBeenCalledTimes(1));
    draw();
    expect(paint.lightMap).toHaveBeenLastCalledWith(avatar, expect.any(Object));
    identity.bounds.width = 0;
    observed[0]();
    draw(150);
    expect(paint.lightMap).toHaveBeenLastCalledWith(null, expect.any(Object));
    expect(engine.render).toHaveBeenLastCalledWith(
      expect.objectContaining({ diameter: 0 }),
      expect.any(Object),
      expect.any(Object),
      expect.any(Object),
    );
    identity.bounds.width = 100;
    avatar.display = "none";
    observed[0]();
    expect(scene.children[0].classes.has("swDark")).toBe(true);
    motion.matches = true;
    motion.dispatchEvent(new Event("change"));
    expect(engine.dispose).toHaveBeenCalledTimes(1);
    expect(scene.children[0].children[1].hidden).toBe(true);
    motion.matches = false;
    motion.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(engine.create).toHaveBeenCalledTimes(2));
    const canvas = scene.children[0].children[1];
    const loss = new Event("webglcontextlost", { cancelable: true });
    canvas.dispatchEvent(loss);
    expect(loss.defaultPrevented).toBe(true);
    expect(engine.dispose).toHaveBeenCalledTimes(2);
    canvas.dispatchEvent(new Event("webglcontextrestored"));
    await vi.waitFor(() => expect(engine.create).toHaveBeenCalledTimes(3));
  });
  it("pins the exact approved landscape to the native identity centre", () => {
    expect(stageLayout(1000, 600, 200, 100)).toEqual({ w: 1000, h: 400, stretch: 2.5, diameter: 100 });
    expect(stageLayout(320, 200, 40, 0)).toEqual({ w: 320, h: 126, stretch: 320 / 126, diameter: 0 });
  });
  it("never animates hidden, background, plain, reduced-motion, or lost contexts", () => {
    const active = { empty: true, visible: true, foreground: true, motion: true, supported: true, lake: true };
    expect(shouldAnimate(active)).toBe(true);
    for (const key of Object.keys(active)) expect(shouldAnimate({ ...active, [key]: false })).toBe(false);
  });
});
