import { afterEach, expect, it } from 'vitest';
import { chromium, expect as browserExpect, type Locator, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { InteractionRequestDto } from '../../server/session/views.js';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';
import { acceptedTurn, controlPeer, findPeer, readObserved, waitObserved } from './fixtures/codex-peer-control.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of cleanup.splice(0).reverse()) await stop();
});
async function reachable(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  expect(box).not.toBeNull();
  const viewport = page.viewportSize()!;
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height + 1);
  // A control in the viewport but hidden behind a sticky sibling is not usable.
  expect(
    await target.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return !!hit && (element.contains(hit) || hit.contains(element));
    }),
  ).toBe(true);
}
async function evidence(page: Page, filename: string) {
  const directory = process.env.PI_WEB_INTERACTION_EVIDENCE_DIR;
  if (!directory) return;
  await mkdir(resolve(directory), { recursive: true });
  await page.screenshot({ path: join(resolve(directory), filename), fullPage: false });
}

for (const viewport of [
  { width: 768, height: 1024 },
  { width: 390, height: 412 },
]) {
  it(`Codex shared clarification survives concurrent permissions and uses exact native replies at ${viewport.width}x${viewport.height}`, async () => {
    const app = await startAntigravityHostApp();
    cleanup.push(app.stop);
    const initial = (await app.request('/api/state')).body;
    const created = await app.request('/api/sessions/new', {
      sessionId: initial.sessionId,
      cwd: app.cwd,
      harnessId: 'codex',
    });
    expect(created.status).toBe(200);
    const sessionId = created.body.sessionId;
    const browser = await chromium.launch({ headless: true });
    cleanup.push(() => browser.close());
    const page = await browser.newPage({
      viewport,
      isMobile: true,
      hasTouch: true,
      serviceWorkers: 'block',
      extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner' },
    });
    await page.goto(`${app.origin}/?sessionId=${sessionId}`);
    await page.locator('#prompt').fill('Synthetic clarification browser coverage only');
    await browserExpect(page.locator('#primaryButton')).toBeEnabled();
    await page.locator('#primaryButton').click();
    const peer = await findPeer(
      join(app.root, 'codex-peer'),
      (entry) => entry.direction === 'client' && entry.message.method === 'turn/start',
    );
    const ownership = await acceptedTurn(peer);
    const panel = page.locator('#harnessInteractions');
    const pending = async (): Promise<InteractionRequestDto[]> =>
      (await app.request(`/api/interactions?sessionId=${sessionId}`)).body.interactions;
    // The browser can still display a resolved form after the next, identically
    // labelled question reaches the server. Match controls by live request ID.
    async function visibleQuestion() {
      await expect.poll(async () => (await pending()).length).toBe(1);
      const [request] = await pending();
      expect(request).toMatchObject({ source: 'clarify', kind: 'question' });
      const { id, questions } = request;
      if (!questions?.length) throw new Error('Expected a non-empty question form');
      const row = panel.locator(`[data-interaction-id="${id}"]`);
      await browserExpect(row).toBeVisible();
      return { id, questions, row };
    }
    const question = (
      id: string,
      header: string,
      options?: Array<{ label: string; description: string }>,
      isOther = false,
    ) => ({
      id,
      header,
      question: `Synthetic ${header.toLowerCase()} question`,
      options: options ?? null,
      isOther,
      isSecret: false,
    });
    const emit = (id: number, method: string, params: Record<string, unknown>) =>
      controlPeer(peer, {
        action: 'emit',
        message: { id, method, params: { ...ownership, itemId: `synthetic-item-${id}`, ...params } },
      });
    const questions = [
      question(
        'native-color',
        'Color',
        [
          { label: 'Blue', description: 'Synthetic blue choice' },
          { label: 'Amber', description: 'Synthetic amber choice' },
        ],
        true,
      ),
      question('native-size', 'Size', [
        { label: 'Small', description: 'Synthetic small choice' },
        { label: 'Large', description: 'Synthetic large choice' },
      ]),
      question('native-note', 'Notes'),
    ];
    await emit(9301, 'item/tool/requestUserInput', { isBlocking: true, questions });
    const stepped = viewport.width < 700;
    const nextStep = panel.getByRole('button', { name: 'Next', exact: true });
    await browserExpect(stepped ? nextStep : panel.getByRole('button', { name: 'Submit answers', exact: true })).toBeVisible();
    const request = await visibleQuestion();
    const { row } = request;
    expect(request.questions).toHaveLength(3);
    expect(request.questions.map((q) => q.id)).not.toEqual(questions.map((q) => q.id));
    // Permission and clarification requests must remain separate, even in one turn.
    await emit(9302, 'item/permissions/requestApproval', { cwd: app.cwd, permissions: { network: { enabled: true } } });
    await expect.poll(async () => (await pending()).length).toBe(2);
    await browserExpect(row).toBeVisible();
    const deny = panel.getByRole('button', { name: 'Do not grant', exact: true });
    await reachable(page, deny);
    await deny.click();
    expect(
      (await waitObserved(peer, (entry) => entry.direction === 'client' && entry.message.id === 9302)).message.result,
    ).toEqual({ permissions: {}, scope: 'turn' });
    await expect.poll(async () => (await pending()).length).toBe(1);
    const other = row
      .locator('label')
      .filter({ hasText: /^Other$/ })
      .locator('input[type="radio"]');
    await reachable(page, other);
    await other.check();
    const custom = row.getByRole('textbox', { name: 'Other: Color', exact: true });
    await reachable(page, custom);
    await custom.fill('Synthetic custom green');
    if (stepped) {
      await browserExpect(custom).toBeInViewport({ ratio: 1 });
      await nextStep.click();
      await browserExpect(nextStep).toBeDisabled();
      await browserExpect(panel.getByRole('textbox')).toHaveCount(0);
    }
    const small = row.locator('label').filter({ hasText: 'Small' }).locator('input[type="radio"]');
    await reachable(page, small);
    await small.check();
    if (stepped) await nextStep.click();
    const note = row.getByRole('textbox', { name: 'Notes', exact: true });
    await reachable(page, note);
    await note.fill('Synthetic free text note');
    await evidence(page, `codex-questions-${viewport.width}x${viewport.height}.png`);
    const submit = row.getByRole('button', { name: 'Submit answers', exact: true });
    await reachable(page, submit);
    const submitted = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/interactions/respond' &&
        response.request().postDataJSON()?.id === request.id,
    );
    await submit.click();
    const response = await submitted;
    expect(response.status()).toBe(200);
    const sent = response.request().postDataJSON();
    expect(sent.answers[request.questions[0].id]).toBeUndefined();
    expect(sent.textAnswers).toEqual({ [request.questions[0].id]: 'Synthetic custom green' });
    expect(
      (await waitObserved(peer, (entry) => entry.direction === 'client' && entry.message.id === 9301)).message.result,
    ).toEqual({
      answers: {
        'native-color': { answers: ['Synthetic custom green'] },
        'native-size': { answers: ['Small'] },
        'native-note': { answers: ['Synthetic free text note'] },
      },
    });
    await expect.poll(async () => (await pending()).length).toBe(0);
    expect((await app.request('/api/interactions/respond', sent)).status).toBe(404);
    const prompts = async () =>
      (await readObserved(peer)).filter((entry) => entry.direction === 'client' && entry.message.method === 'turn/start');
    expect(await prompts()).toHaveLength(1);
    // Native resolution removes the form; an old browser answer cannot revive it.
    await emit(9303, 'item/tool/requestUserInput', { isBlocking: true, questions: [questions[2]] });
    const stale = await visibleQuestion();
    await controlPeer(peer, {
      action: 'emit',
      message: { method: 'serverRequest/resolved', params: { threadId: ownership.threadId, requestId: 9303 } },
    });
    await expect.poll(async () => (await pending()).length).toBe(0);
    expect(
      (
        await app.request('/api/interactions/respond', {
          sessionId,
          id: stale.id,
          answers: { [stale.questions[0].id]: 'Synthetic late text' },
        })
      ).status,
    ).toBe(404);
    // Cancel is explicit, does not supply empty/default answers, and stops its turn.
    await emit(9304, 'item/tool/requestUserInput', { isBlocking: true, questions: [questions[2]] });
    const replacement = await visibleQuestion();
    expect(replacement.id).not.toBe(stale.id);
    await browserExpect(stale.row).toHaveCount(0);
    const cancel = replacement.row.getByRole('button', { name: 'Cancel request', exact: true });
    await browserExpect(cancel).toBeVisible();
    await reachable(page, cancel);
    await cancel.click();
    expect(
      (await waitObserved(peer, (entry) => entry.direction === 'client' && entry.message.id === 9304)).message,
    ).toHaveProperty('error');
    await waitObserved(
      peer,
      (entry) =>
        entry.direction === 'client' &&
        entry.message.method === 'turn/interrupt' &&
        entry.message.params.turnId === ownership.turnId,
    );
    await expect.poll(async () => (await pending()).length).toBe(0);
    await browserExpect(panel).toBeHidden();
    expect(await prompts()).toHaveLength(1);
    // Interrupt acknowledgement is deliberately nonterminal in the controlled peer.
    await controlPeer(peer, { action: 'complete', status: 'interrupted' });
    // A separate deliberate composer turn is required before another question.
    await expect.poll(async () => (await app.request(`/api/state?sessionId=${sessionId}`)).body.isStreaming).toBe(false);
    await page.locator('#prompt').fill('Synthetic second turn for Stop coverage');
    await page.locator('#primaryButton').click();
    const next = await acceptedTurn(peer, ownership.turnId);
    await controlPeer(peer, {
      action: 'emit',
      message: {
        id: 9305,
        method: 'item/tool/requestUserInput',
        params: { ...next, itemId: 'synthetic-stop-item', isBlocking: true, questions: [questions[2]] },
      },
    });
    const stopped = await visibleQuestion();
    await browserExpect(stopped.row.getByRole('button', { name: 'Submit answer', exact: true })).toBeVisible();
    const stop = page.locator('#stopButton');
    await reachable(page, stop);
    await stop.click();
    await waitObserved(
      peer,
      (entry) =>
        entry.direction === 'client' &&
        entry.message.method === 'turn/interrupt' &&
        entry.message.params.turnId === next.turnId,
    );
    await expect.poll(async () => (await pending()).length).toBe(0);
    await browserExpect(panel).toBeHidden();
    expect((await app.request(`/api/state?sessionId=${sessionId}`)).body.isStreaming).toBe(true);
    expect(
      (
        await app.request('/api/interactions/respond', {
          sessionId,
          id: stopped.id,
          answers: { [stopped.questions[0].id]: 'Synthetic stopped answer' },
        })
      ).status,
    ).toBe(404);
    expect(
      (await readObserved(peer)).filter(
        (entry) => entry.direction === 'client' && entry.message.id === 9305 && entry.message.result,
      ),
    ).toEqual([]);
    expect(await prompts()).toHaveLength(2);
  }, 60_000);
}
