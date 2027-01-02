import { it } from 'vitest';
import { chromium, expect, type Page } from '@playwright/test';
import { controlledDriver } from './fixtures/conformanceDriver.js';
import { longReviewCommand } from './fixtures/approvalGeometry.js';
import { ScriptedHost } from '../fixtures/scriptedHost.js';
import { text, tool } from '../fixtures/scriptedModel.js';

function rejectWindowDialogs(page: Page) {
  const dialogs: string[] = [];
  page.on('dialog', async dialog => { dialogs.push(dialog.type()); await dialog.dismiss(); });
  return dialogs;
}

// Real SDK tool_call confirmation gates an actual bash marker command.
for (const decision of ['decline', 'approve', 'Stop'] as const) {
  const approved = decision === 'approve';
  it.each([{ width: 390, height: 844 }, { width: 768, height: 1024 }])(`pi: ${decision} bash through in-page controls after reload at $width px`, async ({ width, height }) => {
    const driver = await controlledDriver('pi', false, false, longReviewCommand);
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ extraHTTPHeaders: driver.headers, serviceWorkers: 'block',
        viewport: { width, height }, isMobile: true, hasTouch: true });
      const dialogs = rejectWindowDialogs(page);
      const approval = driver.approval!;
      await page.goto(driver.url);
      await page.locator('#prompt').fill('Review the workspace marker command');
      await page.locator('#primaryButton').click();
      await driver.stream();
      await approval.request(longReviewCommand);
      const panel = page.locator('#harnessInteractions');
      await expect(panel).toContainText('Allow bash command?');
      await expect(panel).toContainText(longReviewCommand);
      await expect(page.locator('#stopButton')).toBeVisible();
      expect(await approval.count()).toBe(0);
      await approval.assertBashRuns!(0);
      await page.reload();
      await expect(panel).toContainText('Allow bash command?');
      await expect(panel.getByRole('button', { name: 'Confirm', exact: true })).toBeEnabled();
      if (decision === 'Stop') {
        await page.locator('#stopButton').click();
        await approval.cancelled();
      } else {
        await panel.getByRole('button', { name: approved ? 'Confirm' : 'Cancel', exact: true }).click();
        await approval.received(approved);
        await expect(page.locator('#messages .message.assistant').filter({ hasText: 'Shared followup complete' })).toHaveCount(1);
      }
      await expect(panel.getByRole('button', { name: 'Confirm', exact: true })).toHaveCount(0);
      await expect(page.locator('#stopButton')).toBeHidden();
      await approval.assertBashRuns!(approved ? 1 : 0);
      await page.reload();
      await expect(panel.getByRole('button', { name: 'Confirm', exact: true })).toHaveCount(0);
      await page.locator('#prompt').fill('Follow-up after review');
      await page.locator('#primaryButton').click();
      await expect(page.locator('#messages .message.assistant').filter({ hasText: 'Shared followup complete' })).toHaveCount(decision === 'Stop' ? 1 : 2);
      await expect(page.locator('#stopButton')).toBeHidden();
      expect(await approval.count()).toBe(1);
      await approval.assertBashRuns!(approved ? 1 : 0);
      expect(dialogs).toEqual([]);
    } finally { await browser.close(); await driver.close(); }
  }, 60_000);
}

it('pi: real SDK select/input/editor use in-page questions, preserve prefill/newlines/empty and cancel after reload', async () => {
  const app = await ScriptedHost.start();
  const browser = await chromium.launch();
  try {
    const id = await app.create({ uiQuestions: true, tools: ['read'], turns: [
      [tool('read', { path: 'unused-question-fixture' }, 'questions')], [text('Questions completed')],
    ] });
    const page = await browser.newPage({ extraHTTPHeaders: app.browserHeaders, serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
    const dialogs = rejectWindowDialogs(page);
    await page.goto(`${app.origin}/?sessionId=${id}`);
    await page.locator('#prompt').fill('Exercise real SDK question APIs');
    await page.locator('#primaryButton').click();
    const panel = page.locator('#harnessInteractions');
    const submit = panel.getByRole('button', { name: 'Submit answer', exact: true });
    await expect(panel).toContainText('Choose a fixture option');
    await expect(page.locator('#prompt')).toBeDisabled();
    await expect(page.locator('#prompt')).toBeHidden();
    await expect(panel.getByRole('textbox')).toHaveCount(0);
    await expect(submit).toBeDisabled();
    await page.reload();
    await expect(panel).toContainText('Choose a fixture option');
    await panel.getByLabel('Second option', { exact: true }).check();
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(panel).toContainText('Enter fixture text');
    await expect(page.locator('#prompt')).toBeHidden();
    const answer = panel.getByRole('textbox', { name: 'Enter fixture text' });
    await answer.fill('typed answer');
    await answer.press('Enter');
    await expect(answer).toHaveValue('typed answer');
    await expect(page.locator('#prompt')).toHaveValue('');
    await submit.click();
    await expect(panel).toContainText('Edit fixture text');
    const editor = panel.locator('textarea');
    await expect(editor).toHaveValue('prefilled first\nprefilled second');
    await page.reload();
    await expect(editor).toHaveValue('prefilled first\nprefilled second');
    await editor.fill('new first\nnew second');
    await submit.click();
    await expect(panel).toContainText('Empty fixture editor');
    await expect(editor).toHaveValue('erase me');
    await editor.fill('');
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(panel).toContainText('Cancel fixture input');
    await panel.getByRole('button', { name: 'Cancel request', exact: true }).click();
    await app.wait('ui_questions_response', id);
    expect(app.log('ui_questions_response', id)).toMatchObject([{
      selected: 'Second option', input: 'typed answer', edited: 'new first\nnew second', empty: '', cancelled: true,
    }]);
    await expect(page.locator('#messages')).toContainText('Questions completed');
    await expect(page.locator('#prompt')).toBeVisible();
    await expect(page.locator('#prompt')).toBeEnabled();
    await expect(page.locator('#prompt')).toHaveValue('');
    await expect(page.locator('#stopButton')).toBeHidden();
    expect(dialogs).toEqual([]);
  } finally { await browser.close(); await app.close(); }
}, 60_000);
