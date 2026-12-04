import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { build } from "esbuild";
import type { SystemInfoController } from "../../src/systemInfo/systemInfo.js";

type Invocation = { sessionId: string; slot: string; key: string; event?: { action?: string; payload?: unknown; fields?: Record<string, string | string[]> } };
type Fixture = {
  controller: SystemInfoController;
  set: (session: string, key?: string) => void;
  flush: () => Promise<void>;
  replySnapshots: (index?: number, hostname?: string, status?: number) => Promise<void>;
  replyAction: (action: string, status: number, html?: string) => Promise<void>;
  snapshots: Array<{ resolve: (value: unknown) => void; settled: boolean }>;
  invocations: Invocation[];
  oldBody?: HTMLElement;
};

async function component(page: Page) {
  const bundle = await build({
    stdin: {
      resolveDir: process.env.PI_WEB_COMPONENT_SOURCE_ROOT || process.cwd(),
      sourcefile: "system-info-lifecycle-component.ts",
      loader: "ts",
      contents: `
        import { createSystemInfo } from './src/systemInfo/systemInfo.ts';
        const snapshots = [];
        const invocations = [];
        const actions = [];
        const html = '<form><label>Query <input name="query" value=""></label><input type="checkbox" name="scope" value="host" checked><input type="checkbox" name="scope" value="process" checked><button type="submit" data-web-action="run" data-web-payload="{&quot;depth&quot;:2}">Run probe</button></form><button data-web-action="explode">Fail probe</button>';
        const response = (data, status = 200) => ({ ok: status < 400, status, statusText: 'Fixture response', json: async () => data });
        const flush = () => new Promise(resolve => requestAnimationFrame(() => resolve()));
        globalThis.fetch = async (url, init) => {
          if (url === '/api/system-info') return new Promise(resolve => snapshots.push({ resolve, settled: false }));
          if (url !== '/api/web-contributions/invoke') throw new Error('Unexpected component request');
          const input = JSON.parse(init.body);
          invocations.push(input);
          if (input.event) return new Promise(resolve => actions.push({ action: input.event.action, resolve, settled: false }));
          return response({ ok: true, title: 'Runtime tools', html });
        };
        let session = '';
        const trigger = document.querySelector('#systemTrigger');
        const controller = createSystemInfo({
          api: { headers: () => ({}) } as Parameters<typeof createSystemInfo>[0]['api'],
          trigger, focusOnClose: trigger,
          apiHeaders: () => ({}), getSessionId: () => session,
          onError: () => {}, inlineContainer: document.querySelector('#inline'),
        });
        // The fixture owner reports exposure through the real controller API.
        trigger.addEventListener('click', () => { void controller.setActive(true); });
        function snapshot(hostname) {
          return { capturedAt: '2026-01-15T12:00:00Z',
            piWeb: { version: 'fixture', environment: 'mock', nodeVersion: 'fixture', processId: 1, processUptimeSeconds: 0, installDirectory: '/fixture', listenAddress: 'fixture' },
            pi: { version: 'fixture', agentDirectory: '/fixture' },
            host: { hostname, operatingSystem: 'Fixture OS', release: 'fixture', platform: 'fixture', architecture: 'fixture', cpuModel: 'Fixture CPU', logicalCpuCount: 1, freeMemoryBytes: 1024, totalMemoryBytes: 2048, uptimeSeconds: 0 } };
        }
        globalThis.systemInfoLifecycleFixture = {
          controller, snapshots, invocations, flush,
          set(value, key = 'runtime-tools') {
            session = value;
            controller.setExtensionContributions([{ key, title: 'Runtime tools', label: 'Tools' }], session);
          },
          async replySnapshots(index, hostname = 'Current host', status = 200) {
            const selected = index === undefined ? snapshots : [snapshots[index]];
            for (const pending of selected) {
              if (!pending || pending.settled) continue;
              pending.settled = true;
              pending.resolve(response(status < 400 ? { ok: true, system: snapshot(hostname) } : { ok: false, error: 'Snapshot unavailable' }, status));
            }
            await flush();
          },
          async replyAction(action, status, body = html) {
            const pending = actions.find(item => item.action === action && !item.settled);
            if (!pending) throw new Error('Expected pending explicit action');
            pending.settled = true;
            pending.resolve(response(status < 400 ? { ok: true, title: 'Runtime tools', html: body } : { ok: false, error: 'Probe failed' }, status));
            await flush();
          },
        };
      `,
    },
    bundle: true, write: false, format: "iife", platform: "browser",
  });
  await page.goto("about:blank");
  await page.setContent('<style>body{font:16px system-ui;max-width:760px;margin:24px auto}button,input{font:inherit}section{margin:16px 0}dl{margin:0}.systemInfoRow{display:flex;gap:16px}dt{min-width:150px}dd{margin:0}.systemInfoError{color:#b42318}</style><button id="systemTrigger">System</button><div id="inline"></div>');
  await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
}

async function capture(page: Page, info: TestInfo) {
  const path = info.outputPath("system-info-lifecycle.png");
  await page.screenshot({ path, fullPage: true });
  await info.attach("System-info lifecycle after assertions", { path, contentType: "image/png" });
}

async function ready(page: Page) {
  await component(page);
  await page.evaluate(() => {
    const f = (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture;
    f.set("session-one");
    f.controller.init();
    void f.controller.setActive(true);
  });
  await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.replySnapshots());
  await expect(page.getByRole("button", { name: "Run probe" })).toBeVisible();
}

test("system-info component: late metadata init/open invokes the current contribution once", async ({ page }, info) => {
  await component(page);
  await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.controller.init());
  await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.set("session-one"));
  await page.getByRole("button", { name: "System", exact: true }).click();
  await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.replySnapshots());
  const calls = await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.invocations);
  expect(calls).toEqual([{ sessionId: "session-one", slot: "system-info", key: "runtime-tools" }]);
  await expect(page.getByRole("button", { name: "Run probe" })).toHaveCount(1);
  await capture(page, info);
});

test("system-info component: close/reopen loads fresh and closed metadata stays idle", async ({ page }, info) => {
  await component(page);
  await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.controller.init());
  await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.replySnapshots());
  await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.set("session-one"));
  // Mounting and closed metadata stay idle until the owner exposes Overview.
  await page.getByRole("button", { name: "System", exact: true }).click();
  await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.replySnapshots());
  await expect(page.getByRole("button", { name: "Run probe" })).toBeVisible();
  const before = await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.snapshots.length);
  await page.evaluate(() => {
    const f = (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture;
    f.controller.setActive(false); f.set("session-two");
  });
  expect(await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.snapshots.length)).toBe(before);
  await page.getByRole("button", { name: "System", exact: true }).click();
  await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.replySnapshots(undefined, "Fresh reopened host"));
  await expect(page.locator("#systemInfoPanel")).toContainText("Fresh reopened host");
  expect(await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.snapshots.length)).toBe(before + 1);
  expect(await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.invocations.at(-1)?.sessionId)).toBe("session-two");
  await capture(page, info);
});

test("system-info component: stale snapshot cannot render or invoke after session replacement", async ({ page }, info) => {
  await component(page);
  await page.evaluate(() => {
    const f = (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture;
    f.set("session-one", "old-tools");
    f.controller.init();
    void f.controller.setActive(true);
  });
  await page.evaluate(() => {
    const f = (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture;
    f.set("session-two", "new-tools");
    void f.controller.refresh();
  });
  await page.evaluate(() => {
    const f = (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture;
    return f.replySnapshots(f.snapshots.length - 1, "Current host");
  });
  await expect(page.locator("#systemInfoPanel")).toContainText("Current host");
  await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.replySnapshots(0, "Obsolete host"));
  await expect(page.locator("#systemInfoPanel")).not.toContainText("Obsolete host");
  expect(await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.invocations)).toEqual([
    { sessionId: "session-two", slot: "system-info", key: "new-tools" },
  ]);
  await capture(page, info);
});

test("system-info component: Run and Fail dispatch once and latest response wins; manual Refresh reloads", async ({ page }, info) => {
  await ready(page);
  await page.locator('input[name="query"]').fill("disk usage");
  await page.getByRole("button", { name: "Run probe" }).click();
  await page.getByRole("button", { name: "Fail probe" }).click();
  const calls = await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.invocations);
  expect(calls).toEqual([
    { sessionId: "session-one", slot: "system-info", key: "runtime-tools" },
    { sessionId: "session-one", slot: "system-info", key: "runtime-tools", event: { action: "run", payload: { depth: 2 }, fields: { query: "disk usage", scope: ["host", "process"] } } },
    { sessionId: "session-one", slot: "system-info", key: "runtime-tools", event: { action: "explode" } },
  ]);
  await expect(page.locator(".systemInfoExtensionBody")).toHaveAttribute("aria-busy", "true");
  await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.replyAction("explode", 500));
  await expect(page.locator(".systemInfoError")).toHaveText("Probe failed");
  await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.replyAction("run", 200, "STALE RUN"));
  await expect(page.locator(".systemInfoError")).toHaveText("Probe failed");
  await expect(page.locator(".systemInfoExtensionBody")).not.toHaveAttribute("aria-busy", "true");
  await page.getByRole("button", { name: "Refresh system information", exact: true }).click();
  await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.replySnapshots());
  await expect(page.getByRole("button", { name: "Run probe" })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.invocations.length)).toBe(4);
  await capture(page, info);
});

test("system-info component: failed snapshot retries on next genuine open without background retry", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await component(page);
  await page.evaluate(() => {
    const f = (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture;
    f.set("session-one");
    f.controller.init();
  });
  await page.getByRole("button", { name: "System", exact: true }).click();
  await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.replySnapshots(0, "Unused", 503));
  await expect(page.locator(".systemInfoError")).toHaveText("Snapshot unavailable");
  expect(await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.snapshots.length)).toBe(1);
  await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.controller.setActive(false));
  await page.getByRole("button", { name: "System", exact: true }).click();
  await page.getByRole("button", { name: "System", exact: true }).click();
  expect(await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.snapshots.length)).toBe(2);
  await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.replySnapshots());
  await expect(page.getByRole("button", { name: "Run probe" })).toBeVisible();
  await page.getByRole("button", { name: "System", exact: true }).click();
  expect(await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.snapshots.length)).toBe(2);
  expect(errors).toEqual([]);
  await capture(page, info);
});

test("system-info component: obsolete snapshot failure cannot invalidate the current load", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await component(page);
  await page.evaluate(() => {
    const f = (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture;
    f.set("session-one");
    f.controller.init();
  });
  await page.getByRole("button", { name: "System", exact: true }).click();
  await page.evaluate(() => {
    const f = (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture;
    f.set("session-two");
  });
  await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.replySnapshots(0, "Unused", 503));
  await page.getByRole("button", { name: "System", exact: true }).click();
  expect(await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.snapshots.length)).toBe(2);
  await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.replySnapshots());
  await expect(page.getByRole("button", { name: "Run probe" })).toBeVisible();
  await page.getByRole("button", { name: "System", exact: true }).click();
  expect(await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.snapshots.length)).toBe(2);
  expect(await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.invocations)).toEqual([{ sessionId: "session-two", slot: "system-info", key: "runtime-tools" }]);
  expect(errors).toEqual([]);
  await capture(page, info);
});

test("system-info component: stale action completion cannot mutate replaced session section", async ({ page }, info) => {
  await ready(page);
  await page.getByRole("button", { name: "Run probe" }).click();
  await page.evaluate(() => {
    const f = (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture;
    f.oldBody = document.querySelector<HTMLElement>(".systemInfoExtensionBody")!;
    f.set("session-two", "new-tools");
    void f.controller.refresh();
  });
  await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.replySnapshots());
  await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.replyAction("run", 200, "STALE SESSION ACTION"));
  await expect(page.locator("#systemInfoPanel")).not.toContainText("STALE SESSION ACTION");
  const old = await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.oldBody!.textContent);
  expect(old).not.toContain("STALE SESSION ACTION");
  expect(await page.evaluate(() => (window as unknown as { systemInfoLifecycleFixture: Fixture }).systemInfoLifecycleFixture.invocations.at(-1))).toEqual({ sessionId: "session-two", slot: "system-info", key: "new-tools" });
  await capture(page, info);
});
