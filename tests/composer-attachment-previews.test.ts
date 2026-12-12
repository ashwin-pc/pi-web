import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileAttachment } from "../src/app/types.js";
import { createAttachmentPreviews } from "../src/composer/attachmentPreviews.js";

class ImageElement extends EventTarget {
  src = "";
  alt = "";
  hidden = false;
  tabIndex = -1;
  isConnected = true;
  attributes = new Map<string, string>();
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
}
function deferred() {
  let resolve!: (value: string) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const attachment = (id: string): FileAttachment => ({ type: "file", id, name: `${id}.png`, mediaType: "image/png", bytes: 1, path: `${id}.png`, contentUrl: `/api/attachments/${id}` });
function setup(initial: FileAttachment[]) {
  let current = initial;
  const source = deferred();
  const load = vi.fn((_image: FileAttachment) => source.promise);
  const open = vi.fn();
  const previews = createAttachmentPreviews({ images: () => current, load, open });
  return { source, load, open, previews, replace(images: FileAttachment[]) { current = images; previews.reconcile(); } };
}
function activate(image: HTMLImageElement, key?: string) {
  const event = new Event(key === undefined ? "click" : "keydown", { cancelable: true });
  if (key !== undefined) Object.defineProperty(event, "key", { value: key });
  image.dispatchEvent(event);
  return event;
}
beforeEach(() => { vi.stubGlobal("document", { createElement: () => new ImageElement() }); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("composer attachment preview source readiness", () => {
  it.each([undefined, "Enter", " "])("joins the one existing source load on activation %s", async (key) => {
    const file = attachment("a"); const h = setup([file]); const image = h.previews.image(file);
    expect(image.src).toBe(""); expect(image.tabIndex).toBe(0);
    const event = activate(image, key);
    expect(event.defaultPrevented).toBe(key !== undefined);
    expect(h.open).not.toHaveBeenCalled(); expect(h.load).toHaveBeenCalledExactlyOnceWith(file);
    h.source.resolve("blob:original"); await h.source.promise;
    expect(image.src).toBe("blob:original"); expect(h.open).toHaveBeenCalledExactlyOnceWith(image);
    expect(h.load).toHaveBeenCalledTimes(1);
  });

  it("retains the same source load and opener through a same-attachment render", async () => {
    const file = attachment("a"); const h = setup([file]); const image = h.previews.image(file);
    activate(image);
    (image as unknown as ImageElement).isConnected = false;
    h.replace([file]);
    const rendered = h.previews.image(file);
    expect(rendered).toBe(image);
    (rendered as unknown as ImageElement).isConnected = true;
    h.source.resolve("blob:retained"); await h.source.promise;
    expect(h.open).toHaveBeenCalledExactlyOnceWith(rendered); expect(h.load).toHaveBeenCalledTimes(1);
  });

  it("retains pending intent when adding a file reloads equal fresh draft descriptors", async () => {
    const file = attachment("a"); const h = setup([file]); const image = h.previews.image(file);
    activate(image);
    const restored = { ...file }; const added = attachment("b");
    h.replace([restored, added]); expect(h.previews.image(restored)).toBe(image);
    const other = deferred(); h.load.mockReturnValueOnce(other.promise); h.previews.image(added);
    h.source.resolve("blob:original"); await h.source.promise;
    other.resolve("blob:other"); await other.promise;
    expect(h.open).toHaveBeenCalledExactlyOnceWith(image); expect(image.src).toBe("blob:original");
    expect(h.load).toHaveBeenCalledTimes(2); expect(h.load).toHaveBeenNthCalledWith(1, file); expect(h.load).toHaveBeenNthCalledWith(2, added);
  });

  it.each([
    { id: "other" }, { name: "renamed.png" }, { mediaType: "image/jpeg" }, { bytes: 2 },
    { path: "other.png" }, { contentUrl: "/different-source" }, { type: "other" },
  ])("invalidates every changed descriptor field, including in-place mutation: %j", async (patch) => {
    const file = attachment("a"); const h = setup([file]); const image = h.previews.image(file);
    activate(image); Object.assign(file, patch); h.replace([file]);
    h.source.resolve("blob:stale"); await h.source.promise;
    expect(h.open).not.toHaveBeenCalled();
  });

  it("opens already-loaded sources synchronously through mouse and keyboard, ignoring other keys", async () => {
    const file = attachment("a"); const h = setup([file]); const image = h.previews.image(file);
    h.source.resolve("blob:ready"); await h.source.promise;
    expect(activate(image, "Escape").defaultPrevented).toBe(false); expect(h.open).not.toHaveBeenCalled();
    for (const [index, key] of [undefined, "Enter", " "].entries()) {
      activate(image, key); expect(h.open).toHaveBeenCalledTimes(index + 1); expect(h.open).toHaveBeenLastCalledWith(image);
    }
    expect(h.load).toHaveBeenCalledTimes(1);
  });

  it.each(["remove", "replace", "detach"])("does not open a stale %s activation", async (change) => {
    const file = attachment("a"); const h = setup([file]); const image = h.previews.image(file);
    activate(image);
    if (change === "detach") (image as unknown as ImageElement).isConnected = false;
    else h.replace(change === "remove" ? [] : [{ ...file, contentUrl: "/different-source" }]);
    h.source.resolve("blob:stale"); await h.source.promise;
    expect(h.open).not.toHaveBeenCalled();
  });

  it("does not resurrect an activation after switch-away/back or remove/reinsert of the same object", async () => {
    for (const reset of [true, false]) {
      const file = attachment("a"); const h = setup([file]); const old = h.previews.image(file);
      activate(old);
      if (reset) h.previews.reset(); else h.replace([]);
      h.replace([file]);
      const next = deferred(); h.load.mockReturnValueOnce(next.promise);
      const current = h.previews.image(file); expect(current).not.toBe(old);
      h.source.resolve("blob:old"); await h.source.promise;
      expect(h.open).not.toHaveBeenCalled(); expect(current.src).toBe("");
      activate(current); next.resolve("blob:new"); await next.promise;
      expect(h.open).toHaveBeenCalledExactlyOnceWith(current); expect(current.src).toBe("blob:new");
    }
  });

  it.each([false, true])("newer preview intent supersedes the pending attachment (new source already loaded=%s)", async (loaded) => {
    const a = attachment("a"); const b = attachment("b"); const h = setup([a, b]);
    const first = h.previews.image(a); const next = deferred(); h.load.mockReturnValueOnce(next.promise);
    const second = h.previews.image(b);
    if (loaded) { next.resolve("blob:second"); await next.promise; }
    activate(first); activate(second, "Enter");
    h.source.resolve("blob:first"); await h.source.promise;
    if (!loaded) { expect(h.open).not.toHaveBeenCalled(); next.resolve("blob:second"); await next.promise; }
    expect(h.open).toHaveBeenCalledExactlyOnceWith(second);
  });

  it("contains a failed fetch without opening or reviving a superseded attachment", async () => {
    const a = attachment("a"); const b = attachment("b"); const h = setup([a, b]);
    const first = h.previews.image(a); const failure = deferred(); h.load.mockReturnValueOnce(failure.promise);
    const second = h.previews.image(b);
    activate(first); activate(second, " ");
    failure.reject(new Error("source unavailable")); await failure.promise.catch(() => undefined);
    h.source.resolve("blob:first"); await h.source.promise;
    expect(second.hidden).toBe(true); expect(second.src).toBe(""); expect(h.open).not.toHaveBeenCalled();
    activate(first); expect(h.open).toHaveBeenCalledExactlyOnceWith(first);
    activate(second); expect(h.open).toHaveBeenCalledTimes(1); expect(h.load).toHaveBeenCalledTimes(2);
    const retry = deferred(); h.load.mockReturnValueOnce(retry.promise);
    h.replace([a, b]); const rendered = h.previews.image(b);
    expect(rendered).not.toBe(second);
    retry.resolve("blob:retry"); await retry.promise;
    expect(h.open).toHaveBeenCalledTimes(1); // Failed intent is not resurrected by a normal re-render.
    activate(rendered); expect(h.open).toHaveBeenCalledTimes(2); expect(h.open).toHaveBeenLastCalledWith(rendered);
  });

  it("a late old-session failure does not hide or cancel the current opener", async () => {
    const file = attachment("a"); const h = setup([file]); const old = h.previews.image(file);
    activate(old); h.previews.reset();
    const next = deferred(); h.load.mockReturnValueOnce(next.promise);
    const current = h.previews.image(file); activate(current);
    h.source.reject(new Error("old session failed")); await h.source.promise.catch(() => undefined);
    expect(current.hidden).toBe(false);
    next.resolve("blob:current"); await next.promise;
    expect(h.open).toHaveBeenCalledExactlyOnceWith(current);
  });
});
