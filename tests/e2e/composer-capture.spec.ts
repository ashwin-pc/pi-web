import { expect, test, type Page, type Route } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

type CaptureHarness = {
  setPermissionMode(mode: "immediate" | "pending"): void;
  resolvePermission(): void;
  tracksStopped: number;
  dataEvents: number;
  recorderDataEvents: number[];
};

const contribution = {
  version: 1,
  key: "test.dictation",
  slot: "composer-input",
  kind: "capture",
  title: "Dictate test audio",
  label: "Dictation",
  icon: "mic",
  capture: { media: "audio", maxSeconds: 10, maxBytes: 25_000_000, mimeTypes: ["audio/webm"], registrationId: "00000000-0000-4000-8000-000000000001" },
  // The keys are the extension's: declared on its contribution, not known to core.
  shortcuts: [{ key: "," }, { key: ",", mod: true }],
};

async function installAudioCaptureHarness(page: Page) {
  await page.addInitScript(() => {
    type Deferred = { stream: MediaStream; resolve: (stream: MediaStream) => void };
    let permissionMode: "immediate" | "pending" = "immediate";
    let deferred: Deferred | undefined;
    const harness: CaptureHarness = {
      tracksStopped: 0,
      dataEvents: 0,
      recorderDataEvents: [],
      setPermissionMode(mode) { permissionMode = mode; },
      resolvePermission() {
        if (!deferred) throw new Error("No microphone permission request is pending");
        deferred.resolve(deferred.stream);
        deferred = undefined;
      },
    };

    async function audioStream() {
      const AudioContextCtor = window.AudioContext || (window as any).webkitAudioContext;
      const context = new AudioContextCtor();
      await context.resume();
      const oscillator = context.createOscillator();
      const destination = context.createMediaStreamDestination();
      oscillator.connect(destination);
      oscillator.start();
      const stream = destination.stream;
      for (const track of stream.getTracks()) {
        const stop = track.stop.bind(track);
        track.stop = () => {
          harness.tracksStopped += 1;
          stop();
          oscillator.stop();
          void context.close();
        };
      }
      return stream;
    }

    const NativeMediaRecorder = window.MediaRecorder;
    class ObservedMediaRecorder extends NativeMediaRecorder {
      constructor(stream: MediaStream, options?: MediaRecorderOptions) {
        super(stream, options);
        const recorderIndex = harness.recorderDataEvents.length;
        harness.recorderDataEvents.push(0);
        this.addEventListener("dataavailable", (event) => {
          if (event.data.size > 0) {
            harness.dataEvents += 1;
            harness.recorderDataEvents[recorderIndex] += 1;
          }
        });
      }
    }
    Object.defineProperty(window, "MediaRecorder", { configurable: true, value: ObservedMediaRecorder });

    const mediaDevices = navigator.mediaDevices || {} as MediaDevices;
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: mediaDevices });
    Object.defineProperty(mediaDevices, "getUserMedia", {
      configurable: true,
      value: async () => {
        const stream = await audioStream();
        if (permissionMode === "immediate") return stream;
        return await new Promise<MediaStream>((resolve) => { deferred = { stream, resolve }; });
      },
    });
    (window as any).__captureHarness = harness;
  });
}

async function prepare(page: Page, contributions: unknown[] = [contribution]) {
  await page.request.post("/api/mock/reset");
  await page.routeWebSocket("**/ws**", () => {
    // Keep each test on its routed REST snapshot; replayed global mock events can
    // otherwise replace the synthetic contribution from an earlier test.
  });
  await page.route("**/api/state**", async (route) => {
    const response = await route.fetch();
    const state = await response.json();
    state.webContributions = contributions;
    await route.fulfill({ response, json: state });
  });
  await installAudioCaptureHarness(page);
  await page.goto("/");
  await expect(page.getByRole("button", { name: contribution.title })).toBeVisible();
}

async function startRecording(page: Page) {
  const button = page.locator(".composerCaptureButton");
  await button.focus();
  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await expect(button).toHaveAccessibleName("Stop Dictation");
  return button;
}

async function stopAfterRecorderData(page: Page) {
  const button = page.locator(".composerCaptureButton");
  const originalButton = await button.elementHandle();
  if (!originalButton) throw new Error("Capture stop button was not rendered");
  await page.waitForTimeout(1_100);
  await expect.poll(() => page.evaluate(() => (window as any).__captureHarness.dataEvents), { timeout: 5_000 }).toBeGreaterThan(0);
  expect(await originalButton.evaluate((element) => element.isConnected && element === document.querySelector(".composerCaptureButton"))).toBe(true);
  await button.click();
}

function fulfillUpload(route: Route) {
  return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ ok: true, captureId: "capture-1" }) });
}

async function setDocumentVisibility(page: Page, visibility: "visible" | "hidden") {
  await page.evaluate((next) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: next });
    Object.defineProperty(document, "hidden", { configurable: true, value: next === "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  }, visibility);
}

async function expectPointerTarget(page: Page, selector: string, minimumHeight: number) {
  // Capture state text can update before its controls finish rendering.
  await expect(page.locator(selector)).toBeVisible();
  // Contribution rendering can replace a control after its status text appears.
  // Assert one atomic, live geometry/hit-test snapshot instead of a detached node.
  await expect.poll(() => page.locator(selector).evaluate((element, minHeight) => {
    const rect = element.getBoundingClientRect();
    const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return { sized: rect.height >= minHeight, hit: target === element || Boolean(target && element.contains(target)) };
  }, minimumHeight)).toEqual({ sized: true, hit: true });
}

async function selectCommentExcerpt(page: Page, excerpt = "Image attachment support") {
  const paragraph = page.locator(".message.assistant .body p").filter({ hasText: "Image attachment support" }).first();
  await paragraph.scrollIntoViewIfNeeded();
  await paragraph.evaluate((element, selectedText) => {
    const range = document.createRange();
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      if (walker.currentNode.textContent?.includes(selectedText)) break;
    }
    const node = walker.currentNode;
    const start = node.textContent!.indexOf(selectedText);
    range.setStart(node, start);
    range.setEnd(node, start + selectedText.length);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  }, excerpt);
}

test.beforeEach(async ({ page }) => {
  await prepare(page);
});

async function openCaptureComment(page: Page, excerpt: string, dictate: boolean) {
  const id = await page.locator(".quoteFootnote").count() + 1;
  await page.locator("#prompt").blur();
  await selectCommentExcerpt(page, excerpt);
  await page.getByRole("button", { name: dictate ? `Record comment: ${contribution.title}` : "Reply", exact: true }).click();
  const note = page.locator(".quoteFootnote").filter({ has: page.getByRole("textbox", { name: `Question for quote ${id}`, exact: true }) });
  await expect(note).toBeVisible();
  return note;
}

for (const source of ["composer", "comment"] as const) {
  for (const target of ["inline", "selection"] as const) {
    test(`single capture ownership: ${source} recording to comment ${target}`, async ({ page }) => {
      let uploads = 0;
      await page.route("**/api/web-captures?**", (route) => { uploads += 1; return fulfillUpload(route); });
      await page.route("**/api/web-contributions/invoke", (route) => route.fulfill({
        json: { effects: [{ type: "insert-composer-text", text: "Only the new comment" }] },
      }));
      await page.locator("#prompt").fill("Keep my main draft");
      const first = source === "composer" ? page.locator("#promptForm") : await openCaptureComment(page, "Image attachment", true);
      if (source === "composer") await startRecording(page);
      await expect(first.locator(".composerCaptureButton")).toHaveAttribute("aria-pressed", "true");
      const nextRecorderIndex = await page.evaluate(() => (window as any).__captureHarness.recorderDataEvents.length);
      const next = await openCaptureComment(page, "support", target === "selection");
      if (target === "inline") await next.locator(".composerCaptureButton").click();
      await expect(next.locator(".composerCaptureButton")).toHaveAttribute("aria-pressed", "true");
      await expect(first.locator(".composerCaptureStatus")).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => (window as any).__captureHarness.tracksStopped)).toBe(1);
      // Cancelling the predecessor emits its final dataavailable event. Only
      // nonempty data from the successor proves it is ready to be stopped.
      await expect.poll(() => page.evaluate((index) => (window as any).__captureHarness.recorderDataEvents[index] ?? 0, nextRecorderIndex)).toBeGreaterThan(0);
      await next.getByRole("button", { name: "Stop Dictation" }).click();
      await expect(next.locator("textarea")).toHaveValue("Only the new comment");
      if (source === "comment") await expect(first.locator("textarea")).toHaveValue("");
      await expect.poll(() => page.evaluate(() => (window as any).__captureHarness.tracksStopped)).toBe(2);
      expect(uploads).toBe(1);
      await expect(page.locator("#prompt")).toHaveValue("Keep my main draft");
    });
  }

  test(`single capture ownership: ${source} permission wait is superseded`, async ({ page }) => {
    await page.locator("#prompt").fill("Keep my main draft");
    await page.evaluate(() => (window as any).__captureHarness.setPermissionMode("pending"));
    const first = source === "composer" ? page.locator("#promptForm") : await openCaptureComment(page, "Image", true);
    if (source === "composer") await first.locator(".composerCaptureButton").click();
    await expect(first.locator(".composerCaptureStatus")).toHaveText("Microphone…");
    await page.evaluate(() => (window as any).__captureHarness.setPermissionMode("immediate"));
    const next = await openCaptureComment(page, "attachment", true);
    await expect(next.locator(".composerCaptureButton")).toHaveAttribute("aria-pressed", "true");
    await page.evaluate(() => (window as any).__captureHarness.resolvePermission());
    await expect.poll(() => page.evaluate(() => (window as any).__captureHarness.tracksStopped)).toBe(1);
    await expect(first.locator(".composerCaptureStatus")).toHaveCount(0);
    await expect(next.locator(".composerCaptureButton")).toHaveAttribute("aria-pressed", "true");
    // Releasing the stale permission must not release the newer owner's lease.
    await openCaptureComment(page, "support", true);
    await expect(next.locator(".composerCaptureStatus")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => (window as any).__captureHarness.tracksStopped)).toBe(2);
    await expect(page.locator("#prompt")).toHaveValue("Keep my main draft");
  });

  for (const pending of ["upload", "invoke"] as const) {
    test(`single capture ownership: ${source} late ${pending} cannot insert or release new owner`, async ({ page }) => {
      // Deliberately ignore AbortSignal to prove stale completions are guarded,
      // even when a transport has already delivered a response at cancellation.
      await page.evaluate(() => {
        const nativeFetch = window.fetch;
        window.fetch = (input, init) => nativeFetch(input, String(input).includes("/api/web-captures?") || String(input).includes("/api/web-contributions/invoke")
          ? { ...init, signal: undefined } : init);
      });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      let reached = false;
      let completed = false;
      let invocations = 0;
      await page.route("**/api/web-captures?**", async (route) => {
        if (pending === "upload") { reached = true; await gate; }
        await fulfillUpload(route);
        if (pending === "upload") completed = true;
      });
      await page.route("**/api/web-contributions/invoke", async (route) => {
        invocations += 1;
        if (pending === "invoke") { reached = true; await gate; }
        await route.fulfill({ json: { effects: [{ type: "insert-composer-text", text: "Obsolete transcript" }] } });
        completed = true;
      });
      await page.locator("#prompt").fill("Keep my main draft");
      const first = source === "composer" ? page.locator("#promptForm") : await openCaptureComment(page, "Image", true);
      if (source === "composer") await startRecording(page);
      await page.waitForTimeout(1_100);
      await first.getByRole("button", { name: "Stop Dictation" }).click();
      await expect.poll(() => reached).toBe(true);
      const next = await openCaptureComment(page, "attachment", false);
      await next.locator(".composerCaptureButton").click();
      await expect(next.locator(".composerCaptureButton")).toHaveAttribute("aria-pressed", "true");
      release();
      await expect.poll(() => completed).toBe(true);
      await page.waitForTimeout(300);
      await expect(page.locator("#prompt")).toHaveValue("Keep my main draft");
      if (source === "comment") await expect(first.locator("textarea")).toHaveValue("");
      await expect(next.locator("textarea")).toHaveValue("");
      expect(invocations).toBe(pending === "upload" ? 0 : 1);
      // Late finally blocks must not clear the replacement owner's identity.
      const third = await openCaptureComment(page, "support", true);
      await expect(next.locator(".composerCaptureStatus")).toHaveCount(0);
      await expect(third.locator(".composerCaptureButton")).toHaveAttribute("aria-pressed", "true");
    });
  }
}

test("selection dictation uses descriptor icons with the same microphone fallback as inline capture", async ({ page }) => {
  const microphone = await page.locator("#promptForm .composerCaptureButton svg").innerHTML();
  let icon: string | undefined;
  await page.route("**/api/state**", async (route) => {
    const response = await route.fetch();
    const state = await response.json();
    state.webContributions = [{ ...contribution, icon }];
    await route.fulfill({ response, json: state });
  });
  for (const value of ["star", "not-a-supported-icon", undefined]) {
    icon = value;
    await page.reload();
    await expect(page.locator("#promptForm .composerCaptureButton")).toBeVisible();
    await selectCommentExcerpt(page);
    const selectionIcon = page.getByRole("button", { name: `Record comment: ${contribution.title}` }).locator("svg");
    await expect(selectionIcon).toBeVisible();
    const inlineMarkup = await page.locator("#promptForm .composerCaptureButton svg").innerHTML();
    expect(await selectionIcon.innerHTML()).toBe(inlineMarkup);
    if (value === "star") expect(inlineMarkup).not.toBe(microphone);
    else expect(inlineMarkup).toBe(microphone);
  }
});

test("selected-text dictation opens a comment and inserts only into that comment", async ({ page, hasTouch }, testInfo) => {
  await page.route("**/api/web-captures?**", fulfillUpload);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/web-contributions/invoke", async (route) => {
    await gate;
    await route.fulfill({ json: { effects: [{ type: "insert-composer-text", text: "My spoken comment" }] } });
  });
  await page.locator("#prompt").fill("Keep my main draft");
  await page.locator("#prompt").blur();
  await selectCommentExcerpt(page);
  const mic = page.getByRole("button", { name: `Record comment: ${contribution.title}` });
  await expect(mic).toBeVisible();
  await page.waitForTimeout(350);
  await expect(mic).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("comment-actions.png") });
  await mic.click();
  const note = page.locator(".quoteFootnote.editing.open");
  await expect(note).toBeVisible();
  const surface = note.locator(".quoteFootnoteEditor");
  await expect(surface).toHaveAttribute("data-capture-phase", "recording");
  await expect(note.getByRole("button", { name: "Confirm question" })).toBeHidden();
  await expect(note.locator("canvas")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("comment-recording.png") });
  await page.waitForTimeout(1_100);
  await note.getByRole("button", { name: "Stop Dictation" }).click();
  await expect(note.locator(".composerCaptureStatus")).toHaveText("Transcribing…");
  await page.screenshot({ path: testInfo.outputPath("comment-transcribing.png") });
  release();
  await expect(note.locator("textarea")).toHaveValue("My spoken comment");
  if (hasTouch) await expect(note.locator("textarea")).not.toBeFocused();
  else await expect(note.locator("textarea")).toBeFocused();
  await expect(note).not.toHaveClass(/saved/);
  await expect(page.locator("#prompt")).toHaveValue("Keep my main draft");
  await expect(note).toBeVisible();
  await expect(surface).toHaveAttribute("data-capture-phase", "idle");
  await expect(note.getByRole("button", { name: "Confirm question" })).toBeVisible();
  if (hasTouch) await expect(note.locator("textarea")).not.toBeFocused();
  await note.locator("textarea").click();
  await expect(note.locator("textarea")).toBeFocused();
  await note.locator("textarea").press("End");
  await note.locator("textarea").pressSequentially(" with edits");
  await expect(note.locator("textarea")).toHaveValue("My spoken comment with edits");
  await page.screenshot({ path: testInfo.outputPath("dictated-comment.png") });
  // Reloads must not infer confirmation merely from a non-empty transcript.
  await page.reload();
  const restored = page.locator(".quoteFootnote.editing.open textarea");
  await expect(restored).toHaveValue("My spoken comment with edits");
  await restored.fill("Still editing after reload");
  await expect(restored).toHaveValue("Still editing after reload");
});

for (const action of ["remove", "submit", "clear", "pagehide", "visibility"] as const) {
  test(`restored comment capture owns its lifecycle after failed session open: ${action}`, async ({ page }) => {
    let uploads = 0;
    await page.route("**/api/web-captures?**", route => { uploads += 1; return fulfillUpload(route); });
    await page.route("**/api/web-contributions/invoke", route => route.fulfill({ json: { effects: [] } }));
    await selectCommentExcerpt(page);
    await page.getByRole("button", { name: "Reply", exact: true }).click();
    const note = page.locator(".quoteFootnote.editing.open");
    await note.locator("textarea").fill("Keep this restored question");
    // Rollback retains the editor nodes but must recreate their capture owner.
    await page.route("**/api/sessions/open", route => route.fulfill({ status: 503, body: "controlled capture navigation failure" }));
    await page.locator("#sessionButton").click();
    await page.locator(".sessionItem").filter({ hasText: "Older mock session" }).locator(".sessionItemNavBtn").evaluate((button: HTMLButtonElement) => button.click());
    await expect(page.locator("#messages")).toContainText("controlled capture navigation failure");
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    await expect(note.locator(".quoteCaptureControls")).toHaveCount(1);
    await expect(note.locator(".quoteFootnoteActions")).toHaveCount(1);
    await expect(note.locator("textarea")).toHaveValue("Keep this restored question");
    await note.getByRole("button", { name: contribution.title, exact: true }).click();
    await expect(note.getByRole("button", { name: "Stop Dictation" })).toBeVisible();
    await page.waitForTimeout(1_100);
    await expect.poll(() => page.evaluate(() => (window as any).__captureHarness.dataEvents)).toBeGreaterThan(0);
    // The capture surface hides ordinary actions; exercise the same retained
    // handlers directly so teardown occurs while the microphone is still live.
    if (action === "remove") await note.locator(".quoteFootnoteRemove").first().evaluate((button: HTMLButtonElement) => button.click());
    else if (action === "submit") await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
    else if (action === "clear") await page.locator("#newSessionHeaderButton").evaluate((button: HTMLButtonElement) => button.click());
    else if (action === "pagehide") await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    else await setDocumentVisibility(page, "hidden");
    await expect.poll(() => page.evaluate(() => (window as any).__captureHarness.tracksStopped)).toBe(1);
    // MediaRecorder's final data/stop events are asynchronous: cancellation must
    // reject those events rather than uploading audio after its owner is gone.
    await page.waitForTimeout(350);
    if (action === "visibility") {
      await expect.poll(() => uploads).toBe(1);
      await setDocumentVisibility(page, "visible");
    } else expect(uploads).toBe(0);
    if (action === "remove") await expect(page.locator(".quoteFootnote")).toHaveCount(0);
  });
}

test("Enter in a prefilled comment cannot confirm an active capture", async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/web-captures?**", fulfillUpload);
  await page.route("**/api/web-contributions/invoke", async route => {
    await gate;
    await route.fulfill({ json: { effects: [{ type: "insert-composer-text", text: " spoken", placement: "end" }] } });
  });
  await selectCommentExcerpt(page);
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  const note = page.locator(".quoteFootnote.editing.open");
  const input = note.locator("textarea");
  await input.fill("Prefilled");
  await input.press("End");
  await page.evaluate(() => (window as any).__captureHarness.setPermissionMode("pending"));
  await note.getByRole("button", { name: contribution.title, exact: true }).click();
  await expect(note.locator(".composerCaptureStatus")).toHaveText("Microphone…");
  await input.press("Enter");
  await expect(note).not.toHaveClass(/saved/);
  await page.evaluate(() => (window as any).__captureHarness.resolvePermission());
  await expect(note.getByRole("button", { name: "Stop Dictation" })).toBeVisible();
  await input.press("Enter");
  await expect(note.getByRole("button", { name: "Stop Dictation" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).__captureHarness.tracksStopped)).toBe(0);
  await page.waitForTimeout(1_100);
  await note.getByRole("button", { name: "Stop Dictation" }).click();
  await expect(note.locator(".composerCaptureStatus")).toHaveText("Transcribing…");
  await input.press("Enter");
  await expect(note).not.toHaveClass(/saved/);
  release();
  await expect(input).toHaveValue("Prefilled spoken");
  await expect(note.locator(".quoteFootnoteEditor")).toHaveAttribute("data-capture-phase", "idle");
  await input.press("Enter");
  await expect(page.locator(".quoteFootnote")).toHaveClass(/saved/);
});

test("compact capture start, stop, and cancel remain genuine pointer targets", async ({ page }) => {
  let releaseInvocation!: () => void;
  const invocationGate = new Promise<void>((resolve) => { releaseInvocation = resolve; });
  await page.route("**/api/web-captures?**", fulfillUpload);
  await page.route("**/api/web-contributions/invoke", async (route) => {
    await invocationGate;
    try { await route.fulfill({ json: { ok: true, effects: [] } }); } catch { /* cancelled request */ }
  });

  const composer = page.locator("#promptForm");
  const prompt = page.locator("#prompt");
  await expect(composer).toHaveClass(/compactInactive/);
  await expect(prompt).not.toBeFocused();
  await expectPointerTarget(page, ".composerCaptureButton", 38);
  await expect(page.locator("#contextMeter")).toHaveJSProperty("clientHeight", 5);

  await page.locator(".composerCaptureButton").click();
  await expect(prompt).not.toBeFocused();
  await page.waitForTimeout(1_100);
  await expect.poll(() => page.evaluate(() => (window as any).__captureHarness.dataEvents)).toBeGreaterThan(0);
  await expectPointerTarget(page, ".composerCaptureButton", 38);
  await page.locator(".composerCaptureButton").click();

  await expect(page.locator(".composerCaptureStatus")).toHaveText("Transcribing…");
  await expectPointerTarget(page, ".composerCaptureCancel", 38);
  await page.locator(".composerCaptureCancel").click();
  await expect(page.locator(".composerCaptureStatus")).toHaveCount(0);
  releaseInvocation();
});

for (const expanded of [false, true]) {
  test(`dictation dismisses the touch keyboard from a focused ${expanded ? "expanded" : "inline"} editor and preserves the selection`, async ({ page, hasTouch }) => {
    let releaseInvocation!: () => void;
    const invocationGate = new Promise<void>((resolve) => { releaseInvocation = resolve; });
    await page.route("**/api/web-captures?**", fulfillUpload);
    await page.route("**/api/web-contributions/invoke", async (route) => {
      await invocationGate;
      await route.fulfill({ json: {
        ok: true,
        effects: [{ type: "insert-composer-text", text: "pi", placement: "selection" }],
      } });
    });
    await page.evaluate(() => (window as any).__captureHarness.setPermissionMode("pending"));

    const composer = page.locator("#promptForm");
    const prompt = page.locator("#prompt");
    await prompt.fill("hello world");
    if (expanded) {
      await page.getByRole("button", { name: "Expand editor" }).click();
      await expect(composer).toHaveClass(/expanded/);
    }
    await prompt.focus();
    await prompt.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(6, 11));
    await expect(prompt).toBeFocused();

    const expectPromptFocus = async () => {
      if (hasTouch) await expect(prompt).not.toBeFocused();
      else await expect(prompt).toBeFocused();
    };
    // Do not use startRecording: it focuses the capture control first, which
    // would mask whether a real microphone tap dismisses the touch keyboard.
    await page.locator(".composerCaptureButton").click();
    await expect(page.locator(".composerCaptureStatus")).toHaveText("Microphone…");
    await expectPromptFocus();
    await expect(prompt).toHaveJSProperty("selectionStart", 6);
    await expect(prompt).toHaveJSProperty("selectionEnd", 11);
    await page.evaluate(() => (window as any).__captureHarness.resolvePermission());
    await expect(page.locator(".composerCaptureButton")).toHaveAttribute("aria-pressed", "true");
    await expectPromptFocus();

    await stopAfterRecorderData(page);
    await expect(page.locator(".composerCaptureStatus")).toHaveText("Transcribing…");
    await expectPromptFocus();
    releaseInvocation();
    await expect(prompt).toHaveValue("hello pi");
    await expectPromptFocus();
    if (expanded) await expect(composer).toHaveClass(/expanded/);

    // Typing remains an explicit user choice after dictation.
    await prompt.click();
    await expect(prompt).toBeFocused();
  });
}

test("renders recording and processing strokes with the approved warm palette", async ({ page }) => {
  let releaseInvocation!: () => void;
  const invocationGate = new Promise<void>((resolve) => { releaseInvocation = resolve; });
  await page.route("**/api/web-captures?**", fulfillUpload);
  await page.route("**/api/web-contributions/invoke", async (route) => {
    await invocationGate;
    await route.fulfill({ json: { ok: true, effects: [] } });
  });

  const approvedGold = { red: 0xd3, green: 0xae, blue: 0x75 };
  const approvedText = { red: 0xf0, green: 0xd9, blue: 0xae };
  const canvas = page.locator(".composerCaptureVisual");
  const countPalettePixels = (target: { red: number; green: number; blue: number }) => canvas.evaluate((element, color) => {
    const rendered = element as HTMLCanvasElement;
    const pixels = rendered.getContext("2d")!.getImageData(0, 0, rendered.width, rendered.height).data;
    let count = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      if (pixels[index + 3] > 80
        && Math.abs(pixels[index] - color.red) <= 6
        && Math.abs(pixels[index + 1] - color.green) <= 6
        && Math.abs(pixels[index + 2] - color.blue) <= 6) count += 1;
    }
    return count;
  }, target);

  const placeholderOpacity = () => page.locator("#prompt").evaluate((element) => getComputedStyle(element, "::placeholder").opacity);

  await startRecording(page);
  await expect(canvas).toBeVisible();
  await expect.poll(placeholderOpacity).toBe("0");
  await expect.poll(() => countPalettePixels(approvedGold), { message: "recording canvas should contain #d3ae75 pixels" }).toBeGreaterThan(0);

  await stopAfterRecorderData(page);
  await expect(page.locator("#promptForm")).toHaveAttribute("data-capture-phase", "handoff");
  // Processing is a renderer view derived from the handoff clock, not a separate
  // lifecycle phase. Wait beyond the 650ms gather and assert both signal and
  // generated word strokes while the real invocation remains pending.
  await page.waitForTimeout(1_100);
  await expect.poll(placeholderOpacity).toBe("0");
  await expect.poll(() => countPalettePixels(approvedGold), { message: "decode gate should contain #d3ae75 signal pixels" }).toBeGreaterThan(0);
  await expect.poll(() => countPalettePixels(approvedText), { message: "decode gate should contain #f0d9ae word pixels" }).toBeGreaterThan(0);

  await page.getByRole("button", { name: "Cancel transcription" }).click();
  await expect.poll(placeholderOpacity).toBe("1");
  await expect(page.locator("#prompt")).toHaveAttribute("placeholder", "Ask pi…");
  releaseInvocation();
});

test("inserted, typed, and restored text keep the composer expanded without forcing focus", async ({ page }) => {
  await page.route("**/api/web-captures?**", fulfillUpload);
  await page.route("**/api/web-contributions/invoke", (route) => route.fulfill({ json: {
    ok: true,
    effects: [{ type: "insert-composer-text", text: "captured words", placement: "selection" }],
  } }));

  const composer = page.locator("#promptForm");
  const prompt = page.locator("#prompt");
  await startRecording(page);
  await stopAfterRecorderData(page);
  await expect(prompt).toHaveValue("captured words");
  await expect(prompt).not.toBeFocused();
  await expect(composer).not.toHaveClass(/compactInactive/);

  await prompt.fill("manually typed words");
  await prompt.blur();
  await expect(composer).not.toHaveClass(/compactInactive/);

  await page.reload();
  await expect(prompt).toHaveValue("manually typed words");
  await expect(prompt).not.toBeFocused();
  await expect(composer).not.toHaveClass(/compactInactive/);
});

test("result handoff pins the rendered gate while the populated composer expands", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "Frame-level transition sampling runs once in the touch layout");
  let releaseInvocation!: () => void;
  const invocationGate = new Promise<void>((resolveGate) => { releaseInvocation = resolveGate; });
  await page.route("**/api/web-captures?**", fulfillUpload);
  await page.route("**/api/web-contributions/invoke", async (route) => {
    await invocationGate;
    await route.fulfill({ json: { ok: true, effects: [{ type: "insert-composer-text", text: "captured result", placement: "selection" }] } });
  });

  const composer = page.locator("#promptForm");
  const canvas = page.locator(".composerCaptureVisual");
  // Use the real pointer behavior: capture controls prevent pointerdown focus.
  // The generic helper intentionally focuses controls for keyboard coverage.
  await page.locator(".composerCaptureButton").click();
  await expect(page.locator(".composerCaptureButton")).toHaveAttribute("aria-pressed", "true");
  await page.waitForTimeout(1_100);
  await expect.poll(() => page.evaluate(() => (window as any).__captureHarness.dataEvents)).toBeGreaterThan(0);
  await page.locator(".composerCaptureButton").click();
  await page.waitForTimeout(700);
  const before = await page.evaluate(() => {
    const rect = (selector: string) => {
      const value = document.querySelector(selector)!.getBoundingClientRect();
      return { x: value.x, y: value.y, width: value.width, height: value.height };
    };
    return { composer: rect("#promptForm"), model: rect("#modelControl"), canvas: rect(".composerCaptureVisual") };
  });
  // Sample every rendered browser frame rather than scheduling a few wall-clock
  // callbacks. Under CI load, delayed timers can all run after the 150ms reveal
  // and falsely report that the intermediate fade never happened.
  const sampling = page.evaluate(() => new Promise<Array<Record<string, any>>>((resolveSamples, reject) => {
    const form = document.querySelector<HTMLElement>("#promptForm")!;
    const prompt = document.querySelector<HTMLTextAreaElement>("#prompt")!;
    const visual = document.querySelector<HTMLCanvasElement>(".composerCaptureVisual")!;
    const model = document.querySelector<HTMLElement>("#modelControl")!;
    const colorSample = document.createElement("canvas");
    colorSample.width = colorSample.height = 1;
    const colorContext = colorSample.getContext("2d")!;
    const rect = (element: Element) => {
      const value = element.getBoundingClientRect();
      return { x: value.x, y: value.y, width: value.width, height: value.height };
    };
    const results: Array<Record<string, any>> = [];
    let startedAt = 0;
    let frame = 0;
    const collect = () => {
      const canvasStyle = getComputedStyle(visual), promptStyle = getComputedStyle(prompt);
      colorContext.clearRect(0, 0, 1, 1);
      colorContext.fillStyle = promptStyle.color;
      colorContext.fillRect(0, 0, 1, 1);
      const transformedAncestors: string[] = [];
      for (let node = visual.parentElement; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.transform !== "none" || style.contain !== "none" || style.filter !== "none") {
          transformedAncestors.push(`${node.id || node.className}:${style.transform}:${style.contain}:${style.filter}`);
        }
      }
      results.push({
        actualMs: performance.now() - startedAt,
        phase: form.dataset.capturePhase || "",
        composer: rect(form), prompt: rect(prompt), canvas: rect(visual), model: rect(model),
        canvasPosition: canvasStyle.position, canvasOpacity: Number(canvasStyle.opacity),
        canvasLeft: canvasStyle.left, canvasTop: canvasStyle.top, canvasRight: canvasStyle.right, canvasBottom: canvasStyle.bottom,
        promptColor: promptStyle.color, promptColorAlpha: colorContext.getImageData(0, 0, 1, 1).data[3]!,
        promptOpacity: Number(promptStyle.opacity), promptFocused: document.activeElement === prompt,
        draft: prompt.value, transformedAncestors,
      });
    };
    const timeout = window.setTimeout(() => {
      cancelAnimationFrame(frame);
      reject(new Error(`Capture resolving did not settle; last phase: ${form.dataset.capturePhase || "missing"}`));
    }, 2_000);
    const observer = new MutationObserver(() => {
      if (form.dataset.capturePhase !== "resolving") return;
      observer.disconnect();
      window.clearTimeout(timeout);
      startedAt = performance.now();
      // Capture the synchronous reveal state before the first animation frame.
      collect();
      const settleTimeout = window.setTimeout(() => {
        cancelAnimationFrame(frame);
        reject(new Error(`Capture resolving did not settle; last phase: ${form.dataset.capturePhase || "missing"}`));
      }, 2_000);
      const settleFrame = () => {
        collect();
        if (form.dataset.capturePhase === "idle") {
          window.clearTimeout(settleTimeout);
          resolveSamples(results);
        } else frame = requestAnimationFrame(settleFrame);
      };
      frame = requestAnimationFrame(settleFrame);
    });
    observer.observe(form, { attributes: true, attributeFilter: ["data-capture-phase"] });
  }));
  releaseInvocation();
  const samples = await sampling;

  const artifactDir = resolve(".pi/web/artifacts/decode-gate");
  mkdirSync(artifactDir, { recursive: true });
  writeFileSync(resolve(artifactDir, "handoff-metrics.json"), JSON.stringify({ before, samples }, null, 2));

  const pinned = samples.filter((sample) => sample.phase === "resolving") as Array<any>;
  const first = pinned[0] as any;
  expect(Math.abs(first.model.width - before.model.width)).toBeLessThanOrEqual(.5);
  expect(first.model.width).toBeGreaterThan(80);
  expect(Math.abs(first.model.x - before.model.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(first.model.y - before.model.y)).toBeLessThanOrEqual(1);
  expect(pinned.every((sample) => sample.canvasPosition === "fixed")).toBe(true);
  expect(Math.max(...pinned.map((sample) => sample.canvas.x)) - Math.min(...pinned.map((sample) => sample.canvas.x))).toBeLessThanOrEqual(.5);
  expect(Math.max(...pinned.map((sample) => sample.canvas.y)) - Math.min(...pinned.map((sample) => sample.canvas.y))).toBeLessThanOrEqual(.5);
  expect(pinned.map((sample) => sample.canvasOpacity)).toEqual([...pinned.map((sample) => sample.canvasOpacity)].sort((a, b) => b - a));
  expect(pinned.every((sample) => sample.draft === "captured result" && !sample.promptFocused)).toBe(true);
  const alphas = pinned.map((sample) => sample.promptColorAlpha as number);
  expect(alphas[0]).toBe(0);
  // Prove that text fades through a visible intermediate frame instead of
  // hard-popping from transparent to opaque, independent of frame cadence.
  expect(alphas.some((alpha) => alpha > 0 && alpha < 255)).toBe(true);
  expect(alphas).toEqual([...alphas].sort((a, b) => a - b));
  expect(Math.max(...alphas)).toBeGreaterThanOrEqual(250);
  const heights = samples.map((sample) => sample.composer.height);
  expect(heights).toEqual([...heights].sort((a, b) => a - b));
  expect(samples.at(-1)?.phase).toBe("idle");
  expect(samples.at(-1)?.promptColorAlpha).toBe(255);
  expect(samples.at(-1)?.promptFocused).toBe(false);
});

test("records with MediaRecorder and inserts the transcript into the captured selection without sending", async ({ page }) => {
  let promptRequests = 0;
  let uploadedBytes = 0;
  await page.route("**/api/prompt", async (route) => { promptRequests += 1; await route.continue(); });
  await page.route("**/api/web-captures?**", async (route) => {
    uploadedBytes = route.request().postDataBuffer()?.byteLength || 0;
    await fulfillUpload(route);
  });
  await page.route("**/api/web-contributions/invoke", (route) => route.fulfill({ json: {
    ok: true,
    effects: [{ type: "insert-composer-text", text: "pi", placement: "selection" }],
  } }));

  const prompt = page.locator("#prompt");
  await prompt.fill("hello world");
  await prompt.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(6, 11));
  await startRecording(page);
  await stopAfterRecorderData(page);

  await expect(prompt).toHaveValue("hello pi");
  expect(uploadedBytes).toBeGreaterThan(0);
  expect(promptRequests).toBe(0);
});

test("recovers a transcript without overwriting a draft edited during recording", async ({ page }) => {
  await page.route("**/api/web-captures?**", fulfillUpload);
  await page.route("**/api/web-contributions/invoke", (route) => route.fulfill({ json: {
    ok: true,
    effects: [{ type: "insert-composer-text", text: "recovered words", placement: "selection" }],
  } }));

  const prompt = page.locator("#prompt");
  await prompt.fill("original draft");
  await startRecording(page);
  await prompt.fill("user edit wins");
  await stopAfterRecorderData(page);

  await expect(prompt).toHaveValue("user edit wins");
  await expect(page.locator(".message.system.error").last()).toContainText("Recovered transcript");
  await expect(page.locator(".message.system.error").last()).toContainText("recovered words");
});

test("surfaces JSON upload errors through the existing composer error path", async ({ page }) => {
  await page.route("**/api/web-captures?**", (route) => route.fulfill({
    status: 422,
    contentType: "application/json",
    body: JSON.stringify({ error: "Audio format is not supported" }),
  }));

  await startRecording(page);
  await stopAfterRecorderData(page);

  await expect(page.locator(".message.system.error").last()).toContainText("Audio format is not supported");
});

test("surfaces nested JSON invocation errors through the existing composer error path", async ({ page }) => {
  await page.route("**/api/web-captures?**", fulfillUpload);
  await page.route("**/api/web-contributions/invoke", (route) => route.fulfill({
    status: 500,
    contentType: "application/json",
    body: JSON.stringify({ error: { message: "Transcription provider is unavailable" } }),
  }));

  await startRecording(page);
  await stopAfterRecorderData(page);

  await expect(page.locator(".message.system.error").last()).toContainText("Transcription provider is unavailable");
});

test("uses a bounded status fallback for null or HTML error bodies", async ({ page }) => {
  await page.route("**/api/web-captures?**", (route) => route.fulfill({
    status: 502,
    contentType: "application/json",
    body: "null",
  }));

  await startRecording(page);
  await stopAfterRecorderData(page);

  await expect(page.locator(".message.system.error").last()).toContainText(/Bad Gateway|Request failed \(502\)/);
  await expect(page.locator(".message.system.error").last()).not.toContainText("<html");
});

test("cancel while microphone permission is pending stops a stream that resolves late", async ({ page }) => {
  await page.evaluate(() => (window as any).__captureHarness.setPermissionMode("pending"));
  const button = page.locator(".composerCaptureButton");
  await button.focus();
  await button.click();
  await expect(page.locator(".composerCaptureStatus")).toHaveText("Microphone…");

  const cancelButton = page.getByRole("button", { name: "Cancel recording" });
  await cancelButton.focus();
  await cancelButton.click();
  await page.evaluate(() => (window as any).__captureHarness.resolvePermission());

  await expect(page.locator(".composerCaptureStatus")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).__captureHarness.tracksStopped)).toBe(1);
  await expect(button).toBeEnabled();
});

test("hiding while processing lets the owned transcript finish", async ({ page }) => {
  let releaseInvocation!: () => void;
  const invocationGate = new Promise<void>((resolve) => { releaseInvocation = resolve; });
  await page.route("**/api/web-captures?**", fulfillUpload);
  await page.route("**/api/web-contributions/invoke", async (route) => {
    await invocationGate;
    await route.fulfill({ json: { ok: true, effects: [{ type: "insert-composer-text", text: "hidden result", placement: "selection" }] } });
  });

  await startRecording(page);
  await stopAfterRecorderData(page);
  await expect(page.locator(".composerCaptureStatus")).toHaveText("Transcribing…");
  await setDocumentVisibility(page, "hidden");
  releaseInvocation();

  await expect(page.locator("#prompt")).toHaveValue("hidden result");
  await expect(page.locator(".composerCaptureStatus")).toHaveCount(0);
  await setDocumentVisibility(page, "visible");
});

test("hiding while recording stops the microphone but processes captured audio", async ({ page }) => {
  await page.route("**/api/web-captures?**", fulfillUpload);
  await page.route("**/api/web-contributions/invoke", (route) => route.fulfill({ json: {
    ok: true,
    effects: [{ type: "insert-composer-text", text: "privacy stop result", placement: "selection" }],
  } }));

  await startRecording(page);
  await page.waitForTimeout(1_100);
  await expect.poll(() => page.evaluate(() => (window as any).__captureHarness.dataEvents)).toBeGreaterThan(0);
  await setDocumentVisibility(page, "hidden");

  await expect.poll(() => page.evaluate(() => (window as any).__captureHarness.tracksStopped)).toBeGreaterThan(0);
  await expect(page.locator("#prompt")).toHaveValue("privacy stop result");
  await setDocumentVisibility(page, "visible");
});

test("hiding during permission cancels and releases a late-granted stream", async ({ page }) => {
  await page.evaluate(() => (window as any).__captureHarness.setPermissionMode("pending"));
  const button = page.locator(".composerCaptureButton");
  await button.focus();
  await button.click();
  await expect(page.locator(".composerCaptureStatus")).toHaveText("Microphone…");

  await setDocumentVisibility(page, "hidden");
  await page.evaluate(() => (window as any).__captureHarness.resolvePermission());

  await expect(page.locator(".composerCaptureStatus")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).__captureHarness.tracksStopped)).toBe(1);
  await setDocumentVisibility(page, "visible");
});

test("failed submission invalidates dictation started in the cleared editor", async ({ page }) => {
  let releasePrompt!: () => void;
  const promptGate = new Promise<void>((resolve) => { releasePrompt = resolve; });
  let releaseInvocation!: () => void;
  const invocationGate = new Promise<void>((resolve) => { releaseInvocation = resolve; });
  await page.route("**/api/prompt", async (route) => {
    await promptGate;
    await route.fulfill({ status: 500, contentType: "text/plain", body: "submission failed" });
  });
  await page.route("**/api/web-captures?**", fulfillUpload);
  await page.route("**/api/web-contributions/invoke", async (route) => {
    await invocationGate;
    try {
      await route.fulfill({ json: { ok: true, effects: [{ type: "insert-composer-text", text: "late dictation", placement: "selection" }] } });
    } catch { /* restoration cancels the in-flight capture */ }
  });

  const prompt = page.locator("#prompt");
  await prompt.fill("restore this message");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(prompt).toHaveValue("");
  await startRecording(page);
  await stopAfterRecorderData(page);
  releasePrompt();

  await expect(prompt).toHaveValue("restore this message");
  await expect(page.locator(".message.system.error").last()).toContainText("submission failed");
  releaseInvocation();
  await page.waitForTimeout(100);
  await expect(prompt).toHaveValue("restore this message");
  await expect(prompt).not.toContainText("late dictation");
});

test("cancel while transcribing aborts the request and ignores a late result", async ({ page }) => {
  let releaseInvocation!: () => void;
  const invocationGate = new Promise<void>((resolve) => { releaseInvocation = resolve; });
  await page.route("**/api/web-captures?**", fulfillUpload);
  await page.route("**/api/web-contributions/invoke", async (route) => {
    await invocationGate;
    try {
      await route.fulfill({ json: {
        ok: true,
        effects: [{ type: "insert-composer-text", text: "late transcript", placement: "selection" }],
      } });
    } catch {
      // The browser normally cancels the intercepted request before the late response is released.
    }
  });

  const prompt = page.locator("#prompt");
  await prompt.fill("keep this draft");
  await startRecording(page);
  await stopAfterRecorderData(page);
  await expect(page.locator(".composerCaptureStatus")).toHaveText("Transcribing…");
  const cancelButton = page.getByRole("button", { name: "Cancel transcription" });
  await cancelButton.focus();
  await cancelButton.click();
  releaseInvocation();

  await expect(page.locator(".composerCaptureStatus")).toHaveCount(0);
  await page.waitForTimeout(100);
  await expect(prompt).toHaveValue("keep this draft");
  await expect(page.locator(".message.system.error", { hasText: "late transcript" })).toHaveCount(0);
});

test.describe("dictation keyboard shortcuts", () => {
  // Keyboard shortcuts are a hardware-keyboard feature; one viewport covers them.
  test.beforeEach(({ hasTouch }) => { test.skip(Boolean(hasTouch), "hardware keyboard shortcuts"); });

  async function routeTranscript(page: Page, text: string) {
    await page.route("**/api/web-captures?**", fulfillUpload);
    await page.route("**/api/web-contributions/invoke", (route) => route.fulfill({
      json: { effects: [{ type: "insert-composer-text", text }] },
    }));
  }

  /** Start recording with `key`, and return once this recording has audio to transcribe. */
  async function recordWith(page: Page, key: string, button: ReturnType<Page["locator"]>) {
    const before = await page.evaluate(() => (window as any).__captureHarness.dataEvents as number);
    await page.keyboard.press(key);
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => page.evaluate(() => (window as any).__captureHarness.dataEvents), { timeout: 5_000 }).toBeGreaterThan(before);
  }

  test("comma dictates a comment on the selected text, and comma again finishes it", async ({ page }) => {
    await routeTranscript(page, "Why is this enabled?");
    await page.locator("#prompt").blur();
    await selectCommentExcerpt(page, "Image attachment");
    await expect(page.getByRole("button", { name: `Record comment: ${contribution.title}` })).toHaveAttribute("title", `Record comment: ${contribution.title} (,)`);

    const note = page.locator(".quoteFootnote");
    await recordWith(page, ",", note.locator(".composerCaptureButton"));
    await expect(note).toHaveCount(1);
    // Recording into the comment leaves the composer alone.
    await expect(page.locator("#prompt")).toHaveValue("");

    await page.keyboard.press(",");
    await expect(note.locator("textarea")).toHaveValue("Why is this enabled?");
    await expect(page.locator(".quoteFootnote")).toHaveCount(1);
  });

  test("comma with nothing selected dictates into the composer; Escape cancels a recording", async ({ page }) => {
    await routeTranscript(page, "Dictated prompt");
    const prompt = page.locator("#prompt");
    await prompt.blur();
    const capture = page.locator("#promptForm .composerCaptureButton");
    await expect(capture).toHaveAttribute("title", /\((Ctrl\+,|⌘,)\)$/);

    await page.keyboard.press(",");
    await expect(capture).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expect(page.locator(".composerCaptureStatus")).toHaveCount(0);
    await expect(prompt).toHaveValue("");

    await recordWith(page, ",", capture);
    await page.keyboard.press(",");
    await expect(prompt).toHaveValue("Dictated prompt");
  });

  test("ctrl/cmd+comma dictates while typing, into the composer or the comment being edited", async ({ page }) => {
    await routeTranscript(page, " spoken");
    const prompt = page.locator("#prompt");
    await prompt.fill("typed");
    await prompt.focus();
    // A bare comma is still just a comma while typing.
    await page.keyboard.press(",");
    await expect(prompt).toHaveValue("typed,");
    await expect(page.locator(".composerCaptureStatus")).toHaveCount(0);

    await recordWith(page, "Control+,", page.locator("#promptForm .composerCaptureButton"));
    await page.keyboard.press("Control+,");
    await expect(prompt).toHaveValue("typed, spoken");

    const note = await openCaptureComment(page, "Image attachment", false);
    await expect(note.locator("textarea")).toBeFocused();
    await recordWith(page, "Control+,", note.locator(".composerCaptureButton"));
    await page.keyboard.press("Control+,");
    await expect(note.locator("textarea")).toHaveValue(" spoken");
    await expect(prompt).toHaveValue("typed, spoken");
  });

  test("shortcut help lists the keys the capture declared, under the capture's own name", async ({ page }) => {
    await page.locator("#prompt").focus();
    await page.keyboard.press("Control+/");
    const help = page.locator(".shortcutHelp");
    const row = (text: string) => help.locator(".shortcutHelpRow").filter({ hasText: text });
    await expect(row(`${contribution.label} (again to finish)`).locator("kbd").first()).toHaveText(",");
    await expect(row(`${contribution.label} on selection`).locator(".shortcutKeys")).toHaveCount(2);
    // Only the chord can be pressed from inside a comment editor.
    await expect(row(`${contribution.label} into open comment`).locator(".shortcutKeys")).toHaveCount(1);
    await expect(row("Cancel recording")).toHaveCount(1);
  });

  test("a capture that declares no key has none, and a key that pi-web uses is not taken over", async ({ page }) => {
    const { shortcuts: _declared, ...keyless } = contribution;
    await prepare(page, [
      keyless,
      // "." is pi-web's own (focus the composer); only the free key is honoured.
      // A long name is shortened so the words that tell the actions apart stay readable.
      { ...contribution, key: "test.second", title: "Second recorder", label: "Second recorder with a very long descriptive name", capture: { ...contribution.capture, registrationId: "00000000-0000-4000-8000-000000000002" }, shortcuts: [{ key: "." }, { key: ";" }] },
    ]);
    const prompt = page.locator("#prompt");
    const first = page.getByRole("button", { name: contribution.title, exact: true });
    const second = page.getByRole("button", { name: "Second recorder", exact: true });
    await expect(first).toHaveAttribute("title", contribution.title);
    await expect(second).toHaveAttribute("title", "Second recorder (;)");

    await prompt.blur();
    await page.keyboard.press(",");
    await expect(page.locator(".composerCaptureStatus")).toHaveCount(0);
    await page.keyboard.press(".");
    await expect(prompt).toBeFocused();
    await expect(page.locator(".composerCaptureStatus")).toHaveCount(0);

    await prompt.blur();
    await page.keyboard.press(";");
    await expect(page.locator("#promptForm .composerCaptureButton.recording")).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expect(page.locator(".composerCaptureStatus")).toHaveCount(0);

    await page.keyboard.press("Control+/");
    await expect(page.locator(".shortcutHelp .shortcutHelpRow").filter({ hasText: "(again to finish)" })).toHaveText(/^Second recorder with a… \(again to finish\)/);
    await page.keyboard.press("Control+/");

    // A capture without a key is still offered by the action search.
    await page.keyboard.press("Control+K");
    await page.locator(".commandPaletteInput").fill("again to finish");
    await expect(page.locator(".commandPalette").getByRole("option", { name: /\(again to finish\)/ })).toHaveCount(2);
  });
});
