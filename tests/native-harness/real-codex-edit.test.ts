import { chromium, expect as ui } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { longPress } from './fixtures/historyGesture.js';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';
import { realCodexFixture } from './real-codex-fixture.js';

for (const viewport of [{width:390,height:844},{width:768,height:1024}]) it.skipIf(process.env.PI_WEB_TEST_REAL_CODEX !== '1')(`real Codex: edit from touch, verify next model input and resume the same thread (${viewport.width})`, async () => {
  const command = process.env.PI_WEB_REAL_CODEX_COMMAND ?? join(homedir(), '.local/bin/codex');
  const fixture = await realCodexFixture(command);
  const browser = await chromium.launch();
  let app: Awaited<ReturnType<typeof startAntigravityHostApp>> | undefined;
  try {
    expect(execFileSync(command, ['--version'], { env: fixture.env, encoding: 'utf8' }).trim()).toBe('codex-cli 0.166.0');
    app = await startAntigravityHostApp({ ...fixture.env, PI_WEB_CODEX_COMMAND: command,
      PI_WEB_CODEX_ARGS: '["app-server"]', PI_WEB_HARNESSES: '["codex"]', PI_WEB_CWD: fixture.work, PI_WEB_MOCK:'0' });
    const {sessionId, creationRevision} = (await app.request('/api/state')).body;
    const thread = async () => JSON.parse(await readFile(join(app!.root,'bindings.json'),'utf8')).bindings.find((r:{id:string})=>r.id===sessionId).nativeSession.sessionId;
    const idle = () => expect.poll(async () => (await app!.request(`/api/state?sessionId=${sessionId}`)).body.isStreaming, {timeout:30000}).toBe(false);
    const seed = 'Remember orchid-158', original = 'Select obsolete-canvas-754', later = 'Continue discarded-palette-949';
    const correction = 'Choose cobalt-311 instead', follow = 'What color did I choose?';
    for (const [index,text] of [seed,original,later].entries()) {
      const sent = await app.request('/api/prompt',{sessionId,message:text,clientMessageId:`seed-${index}`,...(!index?{creationRevision}:{})});
      expect(sent.status).toBe(200); await idle();
    }
    const nativeId = await thread(); expect(nativeId).toBeTruthy();
    expect(fixture.requests).toHaveLength(4);
    const context = await browser.newContext({ viewport, hasTouch:true, isMobile:true, serviceWorkers:'block', reducedMotion:'reduce',
      extraHTTPHeaders:{'x-ag-fixture-user':'synthetic-owner','x-pi-web-test-client-intent':'playwright-test'} });
    context.setDefaultTimeout(10000);
    const page = await context.newPage();
    const goto = () => page.goto(`${app!.origin}/?sessionId=${sessionId}`);
    const input=page.locator('#prompt'), users=page.locator('.message.user > .body');
    const capture = async (name:string) => {
      const root = process.env.PI_WEB_HISTORY_EVIDENCE;
      if (!root) return;
      await mkdir(root,{recursive:true});
      await page.screenshot({path:join(root,`edit-${viewport.width}-${name}.png`),animations:'disabled'});
    };
    await goto(); await ui(users).toHaveText([seed,original,later]);
    const select = async () => {
      await longPress(page,page.locator('.message.user',{hasText:original}),'Edit');
      await ui(input).toHaveValue(original);
      await ui(page.getByRole('button',{name:'Cancel edit'})).toBeInViewport({ratio:1});
      await ui(users).toHaveText([seed,original,later]);
    };
    await input.fill('Draft for later'); await input.blur(); await capture('before');
    await select(); await page.getByRole('button',{name:'Cancel edit'}).tap();
    await ui(input).toHaveValue('Draft for later');
    await select(); await input.fill(correction); await input.blur();
    await page.reload(); await ui(input).toHaveValue(correction); await ui(users).toHaveText([seed,original,later]);
    await ui(page.getByRole('button',{name:'Cancel edit'})).toBeVisible();
    await capture('staged'); expect(fixture.requests).toHaveLength(4);
    // A second tab must not inherit the destructive send mode. Stage an
    // independent correction there; its guard must go stale after our send.
    const viewer = await page.context().newPage();
    await viewer.goto(page.url());
    const otherRows = viewer.locator('.message.user > .body');
    await ui(otherRows).toHaveText([seed,original,later]);
    await ui(viewer.getByRole('button',{name:'Cancel edit'})).toHaveCount(0);
    await ui(viewer.locator('#prompt')).toHaveValue('Draft for later');
    await longPress(viewer,viewer.locator('.message.user',{hasText:original}),'Edit');
    await viewer.locator('#prompt').fill('Do not send this stale edit');
    const button = page.locator('#primaryButton');
    await ui(button).toBeEnabled();
    const [result] = await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/prompt/edit')),button.tap()]);
    expect(result.status()).toBe(200);
    await idle(); await ui(users).toHaveText([seed,correction]); await ui(input).toHaveValue('Draft for later');
    await ui(page.locator('.message.assistant', {hasText:'REAL_CODEX_TOOL_COMPLETE'})).toHaveCount(2);
    await capture('corrected');
    await ui(otherRows).toHaveText([seed,correction]);
    await ui(viewer.locator('#prompt')).toHaveValue('Do not send this stale edit');
    const [stale] = await Promise.all([viewer.waitForResponse(r=>r.url().endsWith('/api/prompt/edit')),viewer.locator('#primaryButton').tap()]);
    expect(stale.status()).toBe(409);
    await ui(viewer.locator('.composerEditNotice')).toContainText('The conversation changed');
    await ui(viewer.locator('#prompt')).toHaveValue('Do not send this stale edit');
    await viewer.getByRole('button',{name:'Cancel edit'}).tap();
    await ui(viewer.locator('#prompt')).toHaveValue('Draft for later');
    await viewer.close();
    expect(await thread()).toBe(nativeId); expect(fixture.requests).toHaveLength(5);
    const check = (index:number) => {
      const context = JSON.stringify(fixture.requests[index]!.body.input);
      for (const value of [seed,correction,'REAL_CODEX_TOOL_COMPLETE','REAL_CODEX_TOOL_OUTPUT']) expect(context).toContain(value);
      for (const value of [seed,correction]) expect(context.split(value)).toHaveLength(2);
      for (const value of [original,later]) expect(context).not.toContain(value);
    };
    check(4);
    await page.goto('about:blank'); app = await app.restart(); await goto();
    await ui(users).toHaveText([seed,correction]); expect(fixture.requests).toHaveLength(5);
    await input.fill(follow); await page.locator('#primaryButton').tap();
    await expect.poll(()=>fixture.requests.length).toBe(6); await idle();
    await ui(users).toHaveText([seed,correction,follow]); await ui(page.locator('#stopButton')).toBeHidden();
    await ui(page.locator('.message.assistant', {hasText:'REAL_CODEX_TOOL_COMPLETE'})).toHaveCount(3);
    await capture('reopened'); check(5); expect(JSON.stringify(fixture.requests[5]!.body.input)).toContain(follow);
    expect(await thread()).toBe(nativeId); expect(fixture.requests).toHaveLength(6);
    expect(fixture.requests.every(r=>r.authorization===undefined)).toBe(true);
  } finally { try { await browser.close(); await app?.stop(); } finally { await fixture.dispose(); } }
}, 120_000);
