import { expect, test, type Page } from "@playwright/test";
import { build } from "esbuild";
import type { releaseRetainedMarks, restoreMark } from "../../src/quotes/quoteMarkRestoration.js";

declare global {
  interface Window {
    __quoteMarks: { restoreMark: typeof restoreMark; releaseRetainedMarks: typeof releaseRetainedMarks };
  }
}

async function mount(page: Page, html: string) {
  await page.setContent(html);
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: "ts", contents: `
      import { restoreMark, releaseRetainedMarks } from './src/quotes/quoteMarkRestoration.ts';
      window.__quoteMarks = { restoreMark, releaseRetainedMarks };
    ` },
    bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
  });
  await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
}

test("restores the exact native leaf boundaries and releases an ordinary mark", async ({ page }) => {
  await mount(page, '<article id="body"><p>Before quoted words after.</p></article>');
  expect(await page.evaluate(() => {
    const body = document.querySelector<HTMLElement>("#body")!;
    const mark = window.__quoteMarks.restoreMark(body, "attachment-one", 7, 19, "quoted words");
    const result = { text: mark?.textContent, id: mark?.dataset.quoteAttachmentId, marks: body.querySelectorAll("mark").length };
    window.__quoteMarks.releaseRetainedMarks(new Set([body]));
    return { ...result, finalText: body.textContent, finalMarks: body.querySelectorAll("mark").length };
  })).toEqual({ text: "quoted words", id: "attachment-one", marks: 1, finalText: "Before quoted words after.", finalMarks: 0 });
});

test("reactivates a retained live-owner wrapper without replacing its text, Range or frame", async ({ page }) => {
  await mount(page, '<article id="body"><mark class="quoteReplyMark" data-quote-attachment-id="old" data-quote-reference="1">Quoted frame<iframe src="about:blank"></iframe></mark></article>');
  expect(await page.evaluate(() => {
    const body = document.querySelector<HTMLElement>("#body")!;
    const mark = body.querySelector<HTMLElement>("mark")!;
    const text = mark.firstChild!;
    const frame = body.querySelector("iframe")!;
    const frameWindow = frame.contentWindow;
    const range = document.createRange();
    range.setStart(text, 0); range.setEnd(text, 12);
    window.__quoteMarks.releaseRetainedMarks(new Set([body]));
    const inert = mark.className === "quoteReplyUnmarked" && mark.getAttribute("role") === "presentation"
      && !mark.dataset.quoteAttachmentId && !mark.dataset.quoteReference;
    const restored = window.__quoteMarks.restoreMark(body, "new", 0, 12, "Quoted frame");
    return {
      inert, sameMark: restored === mark, sameText: mark.firstChild === text,
      sameFrame: body.querySelector("iframe") === frame, sameWindow: frame.contentWindow === frameWindow,
      sameRange: range.startContainer === text && range.endContainer === text && range.toString() === "Quoted frame",
      className: mark.className, id: mark.dataset.quoteAttachmentId, role: mark.getAttribute("role"),
      background: mark.style.backgroundColor, color: mark.style.color,
    };
  })).toEqual({ inert: true, sameMark: true, sameText: true, sameFrame: true, sameWindow: true, sameRange: true,
    className: "quoteReplyMark", id: "new", role: null, background: "", color: "" });
});

test("never extracts a new mark around a live artifact owner", async ({ page }) => {
  await mount(page, '<article id="body"><p>Before <span class="artifactPreview">live</span> after.</p></article>');
  expect(await page.evaluate(() => {
    const body = document.querySelector<HTMLElement>("#body")!;
    const owner = body.querySelector(".artifactPreview")!;
    const text = owner.firstChild;
    const restored = window.__quoteMarks.restoreMark(body, "attachment", 0, 18, "Before live after.");
    return { restored: !!restored, sameOwner: body.querySelector(".artifactPreview") === owner,
      sameText: owner.firstChild === text, marks: body.querySelectorAll("mark").length };
  })).toEqual({ restored: false, sameOwner: true, sameText: true, marks: 0 });
});

test("does not reactivate an inert live wrapper at mismatched native boundaries", async ({ page }) => {
  await mount(page, '<article id="body"><mark class="quoteReplyUnmarked"><span class="artifactPreview">Repeated</span></mark><p>Repeated</p></article>');
  expect(await page.evaluate(() => {
    const body = document.querySelector<HTMLElement>("#body")!;
    const inert = body.querySelector<HTMLElement>("mark")!;
    const owner = inert.firstChild;
    const restored = window.__quoteMarks.restoreMark(body, "attachment", 8, 16, "Repeated");
    return { sameInert: inert.className === "quoteReplyUnmarked" && inert.firstChild === owner,
      restoredOther: !!restored && restored !== inert && restored.closest("p") !== null,
      inertId: inert.dataset.quoteAttachmentId ?? null };
  })).toEqual({ sameInert: true, restoredOther: true, inertId: null });
});
