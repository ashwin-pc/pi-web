import { afterEach, expect, it } from 'vitest';
import { chromium, expect as web } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';
import {
  antigravityPeerPath,
  commandAntigravityPeer,
  readAntigravityPeerJournal,
  waitAntigravityPeerJournal,
  waitAntigravityPeerReady,
} from './fixtures/antigravityPeerControl.js';
import { physicalTarget } from './fixtures/approvalGeometry.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const schema = {
  type: 'object',
  properties: {
    q1: {
      type: 'string',
      title: 'Which map style should I use?',
      oneOf: [
        { const: '1', title: 'Topographic' },
        { const: '2', title: 'Minimal' },
      ],
    },
    q1_other: { type: 'string', title: 'Other' },
    q2: {
      type: 'array',
      title: 'What should the map show?',
      minItems: 1,
      maxItems: 2,
      items: {
        type: 'string',
        anyOf: [
          { const: '1', title: 'Trails' },
          { const: '2', title: 'Shelters' },
          { const: '3', title: 'Water' },
        ],
      },
    },
  },
  required: ['q1', 'q2'],
};

for (const width of [390, 1280])
  it(`structured form at ${width}px: one live owner, two viewers, no additional prompt`, async () => {
    const overrides: NodeJS.ProcessEnv = {};
    const app = await startAntigravityHostApp(overrides, async (home) => {
      overrides.PI_WEB_ANTIGRAVITY_ARGS = JSON.stringify([
        antigravityPeerPath,
        `--control-dir=${join(dirname(home), 'peers')}`,
        '--mode=controlHold',
        '--model-options=ack',
        '--approval-modes=ack',
      ]);
    });
    cleanup.push(app.stop);
    const initial = (await app.request('/api/state')).body;
    const { sessionId } = (
      await app.request('/api/sessions/new', { sessionId: initial.sessionId, cwd: app.cwd, harnessId: 'antigravity' })
    ).body;
    const url = `${app.origin}/?sessionId=${sessionId}`;
    const state = async () => (await app.request(`/api/state?sessionId=${sessionId}`)).body;
    const browser = await chromium.launch({ headless: true });
    cleanup.push(() => browser.close());
    const mobile = width === 390;
    const context = await browser.newContext({
      viewport: { width, height: mobile ? 844 : 840 },
      isMobile: mobile,
      hasTouch: mobile,
      extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner' },
      serviceWorkers: 'block',
    });
    const page = await context.newPage();
    const shots = process.env.PI_WEB_INTERACTION_EVIDENCE_DIR;
    if (shots) await mkdir(shots, { recursive: true });
    const shot = async (name: string) => {
      if (shots) await page.screenshot({ path: join(shots, `questions-${width}-${name}.png`) });
    };
    await page.goto(url);
    await page.locator('#prompt').fill('Make a hiking map for my weekend trip.');
    await page.locator('#primaryButton').click();
    const peer = await waitAntigravityPeerReady(app.peers);
    await waitAntigravityPeerJournal(peer.directory, (row) => row.event === 'prompt_received');
    const execution = (await state()).activeExecution;
    const prompt = page.locator('#prompt');
    await web(page.locator('#modelSettingsButton')).toHaveAccessibleName(/Approval profile: Default/);
    const draft = 'Keep this separate unsent draft';
    await prompt.fill(draft);
    if (!mobile) {
      await page.locator('#expandButton').click();
      await web(page.locator('#promptForm')).toHaveClass(/expanded/);
    }
    await commandAntigravityPeer(peer.directory, {
      action: 'requestForm',
      id: 71,
      message: 'Choose a style and the details to include.',
      requestedSchema: schema,
    });
    const panel = page.locator('#harnessInteractions');
    const question = panel.locator('.questionRequest').first();
    await web(question).toBeVisible();
    const pending = async () => (await app.request(`/api/interactions?sessionId=${sessionId}`)).body.interactions;
    const [request] = await pending();
    expect(request).toMatchObject({ sessionId, source: 'clarify', kind: 'question' });
    const submit = question.getByRole('button', { name: 'Submit answers' });
    const next = question.getByRole('button', { name: 'Next', exact: true });
    const back = question.getByRole('button', { name: 'Back', exact: true });
    await web(mobile ? next : submit).toBeDisabled();
    if (mobile) {
      await web(question.getByLabel('Trails')).toBeHidden();
      await web(page.locator('#answerTitle')).toHaveText('Your answer · 1 of 2');
    }
    await web(prompt).toBeHidden();
    await web(prompt).toBeDisabled();
    await web(prompt).toHaveValue(draft);
    await web(page.locator('#primaryButton')).toBeHidden();
    await web(page.locator('#primaryButton')).toBeDisabled();
    await web(panel.getByRole('textbox')).toHaveCount(0);
    await physicalTarget(page, page.locator('#stopButton'));
    await shot('pending');
    // Zen hides the chat composer, not the header of a waiting form. Keep the
    // original Stop action available without changing the reader's tab mode.
    await page.locator('#zenButton').click();
    await web(page.locator('body')).toHaveClass(/zenMode/);
    await web(page.locator('#answerTitle')).toBeVisible();
    await physicalTarget(page, page.locator('#stopButton'));
    await web(question).toHaveAttribute('data-interaction-id', request.id);
    await page.locator('#zenExitButton').click();
    await page.reload();
    await web(question).toHaveAttribute('data-interaction-id', request.id);
    await web(page.locator('#runtimeStatus')).toHaveText('Waiting for your answer');
    await web(question.locator('input:checked')).toHaveCount(0);
    await web(prompt).toBeHidden();
    await web(prompt).toHaveValue(draft);
    await web(panel.getByRole('textbox')).toHaveCount(0);
    const second = await context.newPage();
    await second.goto(url);
    await web(second.locator('.questionRequest')).toHaveAttribute('data-interaction-id', request.id);
    const [one, many] = request.questions;
    const body = {
      sessionId,
      id: request.id,
      answers: { [one.id]: one.options[0].id, [many.id]: [many.options[0].id] },
    };
    for (const extra of [
      { sessionId: initial.sessionId },
      { answers: { [one.id]: 'Topographic' } },
      { choiceID: 'approve' },
      { cancelled: true },
      { answers: { ...body.answers, [many.id]: [many.options[1].id, many.options[1].id] } },
    ]) {
      expect((await app.request('/api/interactions/respond', { ...body, ...extra })).status).toBe(404);
    }
    const mode = (await state()).approvalMode;
    expect(
      (await app.request('/api/session/approval-mode', { sessionId, mode: 'plan', revision: mode.revision })).status,
    ).toBe(409);
    await page.bringToFront();
    await question.getByLabel('Other', { exact: true }).check();
    const custom = question.getByRole('textbox');
    await custom.fill('Hand-drawn contours');
    await question.getByLabel('Minimal').check();
    await web(custom).toHaveCount(0);
    await question.getByLabel('Other', { exact: true }).check();
    await web(custom).toHaveValue('Hand-drawn contours');
    await custom.press('Enter');
    if (mobile) {
      await web(next).toBeEnabled();
      await web(submit).toBeHidden();
      await page.setViewportSize({ width: 390, height: 412 });
      await web(page.locator('.app')).toHaveCSS('height', '412px');
      await physicalTarget(page, custom);
      await physicalTarget(page, next);
      await shot('short-custom');
      await page.setViewportSize({ width: 390, height: 844 });
    } else await web(submit).toBeDisabled();
    // An unrelated request appears and is cancelled in another tab. Preserve
    // the first request's DOM (including focus) instead of redrawing the list.
    await commandAntigravityPeer(peer.directory, {
      action: 'requestForm',
      id: 'extra',
      requestedSchema: { type: 'object', properties: { note: { type: 'string', title: 'Any other notes?' } } },
    });
    await web(panel.locator('.questionRequest')).toHaveCount(2);
    await web(custom).toBeFocused();
    await second
      .locator('.questionRequest')
      .filter({ hasText: 'Any other notes?' })
      .getByRole('button', { name: 'Cancel request', exact: true })
      .click();
    await web(panel.locator('.questionRequest')).toHaveCount(1);
    await web(custom).toHaveValue('Hand-drawn contours');
    await web(custom).toBeFocused();
    expect(
      (
        await waitAntigravityPeerJournal(
          peer.directory,
          (row) => row.event === 'form_response' && row.requestId === 'extra',
        )
      ).frame,
    ).toMatchObject({ result: { action: 'cancel' } });
    if (mobile) {
      await next.click();
      await web(submit).toBeDisabled();
      await web(page.locator('#answerTitle')).toHaveText('Your answer · 2 of 2');
      await question.getByLabel('Trails').check();
      // A wider view reveals all questions without losing either answer.
      await page.setViewportSize({ width: 1024, height: 768 });
      await web(page.locator('#answerTitle')).toHaveText('2 questions');
      await web(custom).toHaveValue('Hand-drawn contours');
      await web(question.getByLabel('Trails')).toBeChecked();
      await question.getByLabel('Trails').focus();
      await page.setViewportSize({ width: 390, height: 844 });
      await web(page.locator('#answerTitle')).toHaveText('Your answer · 2 of 2');
      await back.click();
      await web(custom).toHaveValue('Hand-drawn contours');
      await next.click();
      await web(question.getByLabel('Trails')).toBeChecked();
      await web(custom).toHaveCount(0);
    }
    for (const choice of ['Trails', 'Water', 'Shelters']) await question.getByLabel(choice).check();
    await web(submit).toBeDisabled();
    await question.getByLabel('Shelters').uncheck();
    await web(submit).toBeEnabled();
    await web(prompt).toHaveValue(draft);
    const accidentalPrompts: string[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/prompt') accidentalPrompts.push(request.url());
    });
    // The form, palette and keyboard all need to reject the parked draft,
    // even when focus is outside the interaction itself.
    await page.locator('#promptForm').evaluate((form: HTMLFormElement) => form.requestSubmit());
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    await page.keyboard.press('Control+Enter');
    await page.keyboard.press('Meta+Enter');
    await page.keyboard.press('/');
    await web(prompt).toHaveValue(draft);
    if (!mobile) {
      // Non-text controls aren't ordinary editable elements. A composer
      // shortcut on a checkbox must not enqueue the unrelated draft.
      await question.getByLabel('Trails').press('Control+Enter');
      await question.getByLabel('Trails').press('Meta+Enter');
    }
    if (mobile) {
      const actions = question.locator('.nativeInteractionActions button');
      for (const { wideText, ...viewport } of [
        { width: 344, height: 590 },
        // Exercise wider text on platforms where the default font fits on one row.
        { width: 344, height: 590, wideText: true },
        { width: 390, height: 412 },
        { width: 390, height: 844 },
      ]) {
        await page.setViewportSize(viewport);
        await web(page.locator('.app')).toHaveCSS('height', `${viewport.height}px`);
        await actions.evaluateAll((buttons, spacing) => {
          for (const button of buttons) (button as HTMLElement).style.letterSpacing = spacing;
        }, wideText ? '0.12em' : '');
        await shot(`${viewport.height}-${wideText ? 'wide-text' : 'editing'}`);
        const submitPoint = await physicalTarget(page, submit);
        const cancelPoint = await physicalTarget(page, question.getByRole('button', { name: 'Cancel request' }));
        expect((await physicalTarget(page, back)).y).toBe(submitPoint.y);
        expect(cancelPoint.y).toBe(submitPoint.y);
        const clipped = await actions.evaluateAll((buttons) =>
          buttons
            .filter((b) => b.scrollHeight > b.clientHeight || b.scrollWidth > b.clientWidth)
            .map((b) => b.textContent),
        );
        expect(clipped).toEqual([]);
        await physicalTarget(page, page.locator('#stopButton'));
        expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      }
    }
    await shot('selected');
    const journal = () => readAntigravityPeerJournal(peer.directory);
    expect((await journal()).filter((row) => row.event === 'form_response' && row.requestId === 71)).toHaveLength(0);
    const point = await physicalTarget(page, submit);
    if (mobile) await page.touchscreen.tap(point.x, point.y);
    else await page.mouse.click(point.x, point.y);
    const reply = await waitAntigravityPeerJournal(
      peer.directory,
      (row) => row.event === 'form_response' && row.requestId === 71,
    );
    expect(reply.frame).toMatchObject({
      id: 71,
      result: { action: 'accept', content: { q1_other: 'Hand-drawn contours', q2: ['1', '3'] } },
    });
    await web(panel).toBeHidden();
    await web(second.locator('#harnessInteractions')).toBeHidden();
    expect((await app.request('/api/interactions/respond', body)).status).toBe(404);
    expect((await state()).activeExecution).toEqual(execution);
    expect(await pending()).toEqual([]);
    await web(prompt).toBeVisible();
    await web(prompt).toBeEnabled();
    await web(prompt).toHaveValue(draft);
    if (!mobile) await web(page.locator('#promptForm')).toHaveClass(/expanded/);
    await web(page.locator('#primaryButton')).toBeEnabled();
    // Required presence can mean an empty array. Untouched optional fields
    // with a positive minimum length must be omitted, not sent as invalid ''.
    const optional = { note: { type: 'string', title: 'Label', minLength: 2 } };
    for (const [id, requestedSchema, expected] of [
      [
        72,
        {
          type: 'object',
          properties: {
            ...optional,
            key: { type: 'boolean', title: 'Include a key?' },
            layers: { type: 'array', title: 'Extra layers', items: { enum: ['Rivers'] }, minItems: 0 },
          },
          required: ['layers'],
        },
        { layers: [] },
      ],
      [73, { type: 'object', properties: { flag: { type: 'boolean', title: 'Include a key?' } } }, {}],
    ] as const) {
      await commandAntigravityPeer(peer.directory, { action: 'requestForm', id, requestedSchema });
      const send = panel.getByRole('button', { name: id === 72 ? 'Submit answers' : 'Skip question', exact: true });
      if (mobile && id === 72) {
        await next.click();
        const yes = panel.locator('.questionOption').filter({ hasText: /^Yes$/ });
        const before = await physicalTarget(page, yes);
        await yes.click();
        expect(await physicalTarget(page, yes)).toEqual(before);
        const clear = panel.getByRole('button', { name: 'Clear: Include a key?' });
        await physicalTarget(page, clear);
        await clear.click();
        await web(panel.getByLabel('Yes', { exact: true })).not.toBeChecked();
        await next.click();
      }
      await web(send).toBeEnabled();
      await web(prompt).toBeHidden();
      if (id === 73) {
        await web(panel.getByRole('textbox')).toHaveCount(0);
        await shot('choice-only');
      }
      await send.click();
      const receipt = await waitAntigravityPeerJournal(
        peer.directory,
        (r) => r.event === 'form_response' && r.requestId === id,
      );
      expect(receipt.frame).toEqual({ jsonrpc: '2.0', id, result: { action: 'accept', content: expected } });
      await web(panel).toBeHidden();
    }
    await commandAntigravityPeer(peer.directory, {
      action: 'emitUpdate',
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'I’ll draw the trails and water.' },
      },
    });
    await commandAntigravityPeer(peer.directory, { action: 'respondPrompt', stopReason: 'end_turn' });
    await expect.poll(async () => (await state()).isStreaming).toBe(false);
    await web(page.locator('#messages')).toContainText('I’ll draw the trails and water.');
    expect(accidentalPrompts).toEqual([]);
    expect((await journal()).filter((row) => row.event === 'prompt_received')).toHaveLength(1);
    expect((await journal()).filter((row) => row.event === 'form_response')).toHaveLength(4);
    expect((await journal()).filter((row) => row.event === 'permission_response')).toHaveLength(0);
  }, 45000);
