import { expect, test, type Page } from "@playwright/test";
import { build } from "esbuild";
import { readFile } from "node:fs/promises";

// Component-only fixture: real renderer, composer, draft store and CSS; no SDK,
// model, credentials, server session or synthetic tree implementation.
async function mount(page: Page) {
  await page.route("**/staged-edit-component", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body></body></html>' }));
  await page.route("**/api/commands?*", route => route.fulfill({ json: { commands: [] } }));
  await page.goto("/staged-edit-component");
  await page.addStyleTag({ content: await readFile("src/styles/composer.css", "utf8") });
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: "ts", contents: `
    import { createComposer } from './src/composer/composer.ts';
    import { createMessageList } from './src/messages/messageList.ts';
    import { createMarkdownRenderer } from './src/markdown/render.ts';
    import { createSessionDraftStore } from './src/drafts/sessionDraftStore.ts';
    const messagesEl = document.createElement('div');
    document.body.append(messagesEl);
    const formEl = document.createElement('form');
    formEl.className = 'composer';
    document.body.append(formEl);
    const footer = document.createElement('div'); footer.className = 'composerFooter'; formEl.append(footer);
    // A staged edit always belongs to an existing conversation, never the first-prompt view.
    const emptyCwdChooserEl = document.createElement('div');
    emptyCwdChooserEl.hidden = true;
    const elements: any = { formEl, emptyCwdChooserEl };
    for (const key of ['primaryButton', 'stopButton', 'attachButton', 'queueToggle', 'expandButton']) {
      const el = document.createElement('button'); el.type = key === 'primaryButton' ? 'submit' : 'button';
      el.id = key;
      el.textContent = key === 'primaryButton' ? 'Send' : key;
      elements[key] = el; (key === 'expandButton' ? formEl : footer).append(el);
    }
    elements.promptEl = document.createElement('textarea');
    elements.promptEl.setAttribute('aria-label', 'Composer'); formEl.prepend(elements.promptEl);
    elements.imageInput = document.createElement('input');
    elements.imageInput.type = 'file'; formEl.append(elements.imageInput);
    for (const key of ['slashCommandsEl','modelControl','attachmentsEl','composerExtensionInputs','pendingMessagesEl']) {
      elements[key] = document.createElement('div'); (key === 'modelControl' ? footer : formEl).append(elements[key]);
    }
    elements.slashCommandsEl.hidden = true;
    const state: any = { currentSessionId: 'a', sessionsById: { a: { id: 'a', runtime: { loaded: true, isRunning: false, isStreaming: false, isRetrying: false } }, b: { id: 'b' } }, attachedImages: [], queueMode: 'steer', initialSyncComplete: true, wsHasOpened: true };
    const storage = new Map();
    const storageApi = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) };
    const drafts = createSessionDraftStore(storageApi);
    const otherTab = createSessionDraftStore(storageApi, { getItem: () => null, setItem() {}, removeItem() {} });
    const markdown = createMarkdownRenderer(messagesEl);
    let composer;
    let treeEnabled = false;
    const actions = [];
    const list = createMessageList({ messagesEl, markdown, getSessionId: () => state.currentSessionId,
      canUseHistoryActions: () => treeEnabled,
      citationHref: () => '/citation',
      onMessageAction: context => { actions.push(context); if (context.editTarget) composer.stageEdit(context.editTarget, context.text); } });
    composer = createComposer({ state, elements, api: { headers: () => ({}) }, drafts,
      addMessage: list.addMessage,
      sessionState: { patchRuntime: () => ({ previous: {} }), replaceRuntime: () => {} },
      updateThinkingOptions() {}, refreshModels: async () => {}, refreshMessages: async () => {}, refreshState: async () => {},
      startNewSession: async () => {}, onSessionUiStateWarning() {},
      quoteReplies: { hasDrafts: () => false, prepareSubmission: () => undefined } });
    composer.init();
    const target = { sessionId: 'a', reference: 'opaque-server-reference' };
    list.appendCommittedMessage({ role: 'user', text: 'Original prompt', editTarget: target }, { addToolHistoryCard() {}, addPendingToolCard() {}, addRuntimeErrorCard() {} });
    list.addMessage('assistant', 'Answer', '', [], {});
    window.fixture = {
      composer, drafts, state, actions,
      otherEdit() { otherTab.stageEdit('a', { sessionId: 'a', reference: 'other-tab-target' }, 'Other tab replacement'); },
      otherCancel() { otherTab.cancelEdit('a'); },
      switch(id) { state.currentSessionId = id; composer.switchSession(id); },
      restored() { return createSessionDraftStore(storageApi).get('a'); },
      pi() { treeEnabled = true; list.clear(); list.addMessage('user', 'Pi prompt', '', [], { entryId: 'entry', editTarget: { ...target, effect: 'branch' } }); },
      running(value) { state.sessionsById.a.runtime = { loaded: true, isRunning: value, isStreaming: value, isRetrying: false }; composer.updatePrimaryAction(); }
    };
  ` }, bundle: true, write: false, platform: "browser", format: "iife" });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
}

for (const viewport of [{ width: 390, height: 844 }, { width: 768, height: 1024 }]) {
  test(`standalone Edit stages locally, cancels accessibly and preserves session draft at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const requests: string[] = [];
    page.on("request", request => { if (request.method() === "POST") requests.push(request.url()); });
    await mount(page);
    const edit = page.getByRole("button", { name: "Edit message from here", exact: true });
    await expect(edit).toHaveCount(1);
    await expect(page.getByRole("button", { name: /Rerun|Continue from|Copy link/ })).toHaveCount(0);
    await page.getByRole("textbox", { name: "Composer" }).fill("Unsent draft");
    await edit.click();
    await expect(page.getByRole("textbox", { name: "Composer" })).toHaveValue("Original prompt");
    await expect(page.getByText(/Send removes later messages/)).toBeVisible();
    expect(requests).toEqual([]);
    const cancel = page.getByRole("button", { name: "Cancel edit" });
    const bounds = await cancel.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height);
    expect(bounds!.height).toBeGreaterThanOrEqual(44);
    await page.getByRole("textbox", { name: "Composer" }).fill("Revised prompt");
    await page.evaluate(() => (window as any).fixture.switch('b'));
    await expect(cancel).toBeHidden();
    await expect(page.getByRole("textbox", { name: "Composer" })).toHaveValue("");
    await page.evaluate(() => (window as any).fixture.switch('a'));
    await expect(page.getByRole("textbox", { name: "Composer" })).toHaveValue("Revised prompt");
    expect(await page.evaluate(() => (window as any).fixture.restored())).toMatchObject({ text: "Revised prompt", editing: { target: { sessionId: "a", reference: "opaque-server-reference" }, previousText: "Unsent draft" } });
    await cancel.click();
    await expect(page.getByRole("textbox", { name: "Composer" })).toHaveValue("Unsent draft");
    await expect(cancel).toBeHidden();
    expect(requests).toEqual([]);
    await page.evaluate(() => (window as any).fixture.pi());
    await expect(page.getByRole("button", { name: "Edit message from here", exact: true })).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Rerun message from here", exact: true })).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Copy link to this message", exact: true })).toHaveCount(1);
  });
}

test("ordinary Send retains guarded edit on rejection, never appends optimistically or executes commands", async ({ page }) => {
  await mount(page);
  const bodies: Record<string, unknown>[] = [];
  await page.route("**/api/prompt/edit", async route => {
    bodies.push(route.request().postDataJSON());
    await route.fulfill({ status: 409, json: { submitted: false, error: "This edit is stale. Choose Edit again." } });
  });
  await page.getByRole("textbox", { name: "Composer" }).fill("Saved draft");
  await page.getByRole("button", { name: "Edit message from here", exact: true }).click();
  await page.getByRole("textbox", { name: "Composer" }).fill("/new");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(/Earlier-message edits must be ordinary messages/)).toBeVisible();
  expect(bodies).toEqual([]);
  await page.getByRole("textbox", { name: "Composer" }).fill("Replacement");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".composerEditNotice")).toContainText("This edit is stale");
  await expect(page.locator('.message.system')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).fixture.restored().editing.error)).toBe("This edit is stale. Choose Edit again.");
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({ sessionId: "a", message: "Replacement", editTarget: { sessionId: "a", reference: "opaque-server-reference" } });
  expect(bodies[0]).not.toHaveProperty("mode");
  await expect(page.locator(".message.user")).toHaveCount(1);
  await expect(page.getByRole("textbox", { name: "Composer" })).toHaveValue("Replacement");
  await expect(page.getByRole("button", { name: "Cancel edit" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel edit" }).click();
  await expect(page.getByRole("textbox", { name: "Composer" })).toHaveValue("Saved draft");
});


test("replacement success restores prior draft without touching a subsequently opened session", async ({ page }) => {
  await mount(page);
  let finish!: () => void;
  const held = new Promise<void>(resolve => { finish = resolve; });
  const requests: string[] = [];
  await page.route("**/api/prompt/edit", async route => {
    requests.push(route.request().url());
    await held;
    await route.fulfill({ json: { ok: true } });
  });
  await page.getByRole("textbox", { name: "Composer" }).fill("Prior draft A");
  await page.getByRole("button", { name: "Edit message from here", exact: true }).click();
  await page.getByRole("textbox", { name: "Composer" }).fill("Replacement A");
  await page.evaluate(() => (window as any).fixture.running(true));
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await page.evaluate(() => (window as any).fixture.running(false));
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => requests.length).toBe(1);
  await expect(page.getByRole("button", { name: "Cancel edit" })).toBeDisabled();
  await page.evaluate(() => (window as any).fixture.switch('b'));
  await page.getByRole("textbox", { name: "Composer" }).fill("Draft B stays here");
  finish();
  await expect.poll(() => page.evaluate(() => (window as any).fixture.drafts.get('a').editing)).toBeUndefined();
  await expect(page.getByRole("textbox", { name: "Composer" })).toHaveValue("Draft B stays here");
  await page.evaluate(() => (window as any).fixture.switch('a'));
  await expect(page.getByRole("textbox", { name: "Composer" })).toHaveValue("Prior draft A");
  await expect(page.getByRole("button", { name: "Cancel edit" })).toBeHidden();
  await expect(page.locator(".message.user")).toHaveCount(1);
});


test("mobile message menu exposes standalone Edit without tree actions", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mount(page);
  await page.addStyleTag({ content: await readFile("src/styles/messages.css", "utf8") });
  await page.locator(".message.user .body").dispatchEvent("contextmenu", { clientX: 120, clientY: 40 });
  await expect(page.getByRole("menuitem", { name: "Edit", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /Rerun|Continue|Copy link/ })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Composer" })).toHaveValue("Original prompt");
  await expect(page.getByRole("button", { name: "Cancel edit" })).toBeVisible();
});


test("reloaded staged edit keeps cancel separate from the expand control at 390px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mount(page);
  await page.getByRole("textbox", { name: "Composer" }).fill("Original unsent draft");
  await page.getByRole("button", { name: "Edit message from here", exact: true }).click();
  await page.getByRole("textbox", { name: "Composer" }).fill("Edited after reload");
  await mount(page);
  await page.evaluate(() => {
    const form = document.querySelector('form')!;
    const expand = [...form.querySelectorAll('button')].find(button => button.textContent === 'expandButton')!;
    expand.classList.add('expandButton');
    form.classList.add('expanded');
  });
  const cancel = page.getByRole("button", { name: "Cancel edit" });
  await expect(cancel).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Composer" })).toHaveValue("Edited after reload");
  const cancelBounds = (await cancel.boundingBox())!;
  const expandBounds = (await page.locator('.expandButton').boundingBox())!;
  const overlap = Math.max(0, Math.min(cancelBounds.x + cancelBounds.width, expandBounds.x + expandBounds.width) - Math.max(cancelBounds.x, expandBounds.x))
    * Math.max(0, Math.min(cancelBounds.y + cancelBounds.height, expandBounds.y + expandBounds.height) - Math.max(cancelBounds.y, expandBounds.y));
  expect(overlap).toBe(0);
  expect(cancelBounds.x + cancelBounds.width).toBeLessThanOrEqual(390);
  expect(cancelBounds.y + cancelBounds.height).toBeLessThanOrEqual(844);
  const unobstructed = await cancel.evaluate(button => {
    const rect = button.getBoundingClientRect();
    return [[2, 2], [rect.width - 2, 2], [rect.width - 2, rect.height - 2], [2, rect.height - 2]].every(([x, y]) => button.contains(document.elementFromPoint(rect.x + x, rect.y + y)));
  });
  expect(unobstructed).toBe(true);
  await expect(page.locator('.composerEditNotice')).toHaveAttribute('title', /File changes are not undone/);
  await cancel.click();
  await expect(page.getByRole("textbox", { name: "Composer" })).toHaveValue("Original unsent draft");
});


test("other tab cannot change visible Send semantics or cancel this tab's edit", async ({ page }) => {
  await mount(page);
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  await page.route(/\/api\/prompt(?:\/edit)?$/, async route => {
    sent.push({ path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() });
    await route.fulfill({ json: { ok: true } });
  });
  await page.getByRole("textbox", { name: "Composer" }).fill("Visible normal prompt");
  await page.evaluate(() => { (window as any).fixture.drafts.flush(); (window as any).fixture.otherEdit(); });
  await expect(page.getByRole("button", { name: "Cancel edit" })).toHaveCount(0);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0].path).toBe('/api/prompt');
  expect(sent[0].body.message).toBe('Visible normal prompt');
  expect(sent[0].body).not.toHaveProperty('editTarget');
  await page.getByRole("textbox", { name: "Composer" }).fill("Preserved unsent draft");
  await page.getByRole("button", { name: "Edit message from here", exact: true }).click();
  await page.evaluate(() => (window as any).fixture.otherCancel());
  await expect(page.getByRole("button", { name: "Cancel edit" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Composer" })).toHaveValue("Original prompt");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1].path).toBe('/api/prompt/edit');
  expect(sent[1].body.editTarget).toEqual({ sessionId: 'a', reference: 'opaque-server-reference' });
  await expect(page.getByRole("textbox", { name: "Composer" })).toHaveValue("Preserved unsent draft");
});

test("ordinary send failure keeps its existing transport error semantics", async ({ page }) => {
  await mount(page);
  await page.route('**/api/prompt', route => route.fulfill({ status: 409, json: { error: 'Ordinary error', submitted: false } }));
  await page.getByRole('textbox', { name: 'Composer' }).fill('Ordinary draft');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.locator('.message.system .body')).toHaveText('{"error":"Ordinary error","submitted":false}');
  await expect(page.getByRole('textbox', { name: 'Composer' })).toHaveValue('Ordinary draft');
});

for (const width of [344, 768, 1280]) {
  for (const effect of ["branch", "replace"]) {
    test(`compact ${effect} edit at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await mount(page);
      await page.evaluate(effect => (window as any).fixture.composer.stageEdit({ sessionId: 'a', reference: 'test', effect }, 'Changed prompt'), effect);
      const hint = page.locator('.composerEditNotice');
      await expect(hint).toContainText(effect === 'branch' ? 'Editing · Send starts a new branch' : 'Editing · Send removes later messages');
      expect((await hint.boundingBox())!.height).toBeLessThanOrEqual(40);
      const cancel = page.getByRole('button', { name: 'Cancel edit' });
      await expect(cancel).toHaveText('×');
      await expect(page.locator('#queueToggle')).toBeHidden();
      await expect(page.locator('#attachButton')).toBeHidden();
      await expect(page.getByRole('textbox', { name: 'Composer' })).toHaveAccessibleDescription(effect === 'branch' ? /Original branch is kept/ : /File changes are not undone/);
      const bounds = (await cancel.boundingBox())!;
      expect(bounds.width).toBeGreaterThanOrEqual(44);
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      const send = (await page.getByRole('button', { name: 'Send', exact: true }).boundingBox())!;
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(send.x);
      expect(send.height).toBeGreaterThanOrEqual(44);
      expect(await cancel.evaluate(el => {
        const r = el.getBoundingClientRect();
        return [[2, 2], [r.width - 2, 2], [r.width - 2, r.height - 2], [2, r.height - 2]].every(([x, y]) => el.contains(document.elementFromPoint(r.x + x, r.y + y)));
      })).toBe(true);
      await page.getByRole('textbox', { name: 'Composer' }).fill('Typed revision');
      await expect(page.getByRole('textbox', { name: 'Composer' })).toHaveValue('Typed revision');
    });
  }
}
