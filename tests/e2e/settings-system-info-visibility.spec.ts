import { expect, test, type Page } from "@playwright/test";
import { build } from "esbuild";

type Fixture = {
  snapshots: number;
  invocations: Array<{ sessionId: string }>;
  metadata: (session: string) => void;
  defer: boolean;
  release: () => void;
  armInactiveExposure: () => void;
  inactiveExposure: Promise<void> | undefined;
};

async function component(page: Page) {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(), sourcefile: "settings-system-info-visibility.ts", loader: "ts",
      contents: `
        import { createSettingsShell } from './src/settings/settingsShell.ts';
        import { createSystemInfo } from './src/systemInfo/systemInfo.ts';
        import { createAppPanelManager } from './src/layout/rightPanel.ts';
        const trigger = document.querySelector('#systemTrigger');
        const panel = document.querySelector('#settingsPanel');
        const pending = [];
        let resolveInactiveExposure;
        const f = { snapshots: 0, invocations: [], defer: false,
          inactiveExposure: undefined,
          armInactiveExposure() {
            if (resolveInactiveExposure) throw new Error('Inactive exposure waiter already armed');
            f.inactiveExposure = new Promise(resolve => { resolveInactiveExposure = resolve; });
          },
          metadata(session) { controller.setExtensionContributions([{key:'tools',title:'Tools'}], session); },
          release() { for (const resolve of pending.splice(0)) resolve(); },
        };
        const system = {
          capturedAt:'2026-01-15T12:00:00Z',
          piWeb:{version:'fixture',environment:'mock',nodeVersion:'fixture',processId:1,processUptimeSeconds:0,installDirectory:'/fixture',listenAddress:'fixture'},
          pi:{version:'fixture',agentDirectory:'/fixture'},
          host:{hostname:'Current host',operatingSystem:'Fixture',release:'fixture',platform:'fixture',architecture:'fixture',cpuModel:'Fixture',logicalCpuCount:1,freeMemoryBytes:1,totalMemoryBytes:2,uptimeSeconds:0},
        };
        globalThis.fetch = async (url, init) => {
          if (url === '/api/system-info') {
            f.snapshots++;
            if (f.defer) await new Promise(resolve => pending.push(resolve));
            return {ok:true,json:async()=>({ok:true,system})};
          }
          if (url !== '/api/web-contributions/invoke') throw new Error('Unexpected component fetch');
          f.invocations.push(JSON.parse(init.body));
          return {ok:true,json:async()=>({ok:true,html:'<p>Current tools</p>'})};
        };
        const controller = createSystemInfo({
          api:{headers:()=>({})},trigger,focusOnClose:trigger,apiHeaders:()=>({}),
          getSessionId:()=>'',onError:message=>{throw new Error(message)},
          inlineContainer:document.querySelector('#inline'),
        });
        const shell = createSettingsShell(panel, page => {
          controller.setActive(page === 'overview');
          if (page !== 'overview' && resolveInactiveExposure) {
            const resolve = resolveInactiveExposure;
            resolveInactiveExposure = undefined;
            resolve();
          }
        });
        shell.init();
        controller.init();
        f.metadata('one');
        // Same canonical owners/hooks as Settings: shell owns exposure, manager owns open/close.
        const handle = createAppPanelManager().register({
          id:'settings',panel,closeButton:document.querySelector('#close'),closeOnEscape:false,
          onBeforeOpen:()=>shell.prepareOpen(),onOpen:()=>shell.setOpen(true),
          onBeforeClose:()=>{shell.setOpen(false);shell.prepareClose();},
        });
        trigger.addEventListener('click',()=>{shell.setScope('system');handle.open();});
        document.querySelector('#preferencesTrigger').addEventListener('click',()=>{shell.setScope('preferences');handle.open();});
        globalThis.settingsVisibilityFixture = f;
      `,
    },
    bundle: true, write: false, format: "iife", platform: "browser",
  });
  await page.goto("about:blank");
  await page.setContent(`<!doctype html><html><head>
    <meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content" />
    <style>[hidden]{display:none!important}@media(max-width:640px){#settingsPanel:not(.settingsShowingDetail) #settingsContent{display:none}#settingsPanel.settingsShowingDetail #settingsNavigation{display:none}}</style>
    </head><body><button id="systemTrigger">System</button><button id="preferencesTrigger">Preferences</button>
    <aside id="settingsPanel" hidden>
      <button id="close">Close settings</button><button id="settingsBackButton" class="settingsBackButton" type="button" aria-label="Back to settings categories" title="Back to settings categories" hidden>‹</button><h2 id="settingsMobileTitle"></h2>
      <nav id="settingsNavigation"><input id="settingsSearchInput" aria-label="Search settings"><div id="settingsSearchResults" hidden></div><p id="settingsSearchEmpty" hidden>Empty</p>
        <button data-settings-page-target="preferences" data-settings-scope="preferences">Preferences page</button>
        <button data-settings-page-target="overview" data-settings-scope="system">Overview</button>
        <button data-settings-page-target="security" data-settings-scope="system">Security</button>
      </nav>
      <div id="settingsContent">
        <section data-settings-page="preferences"><h3 class="settingsPageTitle" tabindex="-1">Preferences page</h3></section>
        <section data-settings-page="overview" hidden><h3 class="settingsPageTitle" tabindex="-1">Overview</h3><div id="inline"></div></section>
        <section data-settings-page="security" hidden><h3 class="settingsPageTitle" tabindex="-1">Security</h3></section>
      </div>
    </aside></body></html>`);
  await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
}

async function state(page: Page) {
  return page.evaluate(() => {
    const f = (window as unknown as { settingsVisibilityFixture: Fixture }).settingsVisibilityFixture;
    return { snapshots: f.snapshots, sessions: f.invocations.map(row => row.sessionId) };
  });
}

async function metadata(page: Page, session: string) {
  await page.evaluate(async session => {
    (window as unknown as { settingsVisibilityFixture: Fixture }).settingsVisibilityFixture.metadata(session);
    // Drain only locally scheduled component work, not a new request/timer gate.
    await Promise.resolve();
    await Promise.resolve();
  }, session);
}

async function openOverview(page: Page) {
  await page.getByRole("button", { name: "System", exact: true }).click();
  if (page.viewportSize()!.width <= 640) await page.getByRole("button", { name: "Overview", exact: true }).click();
}

test("Settings Overview: mount and closed metadata are idle; every real reopen loads fresh", async ({ page }) => {
  await component(page);
  expect(await state(page)).toEqual({ snapshots: 0, sessions: [] });
  await metadata(page, "two");
  expect(await state(page)).toEqual({ snapshots: 0, sessions: [] });
  await openOverview(page);
  await expect.poll(() => state(page)).toEqual({ snapshots: 1, sessions: ["two"] });
  await page.getByRole("button", { name: "Close settings", exact: true }).click();
  await metadata(page, "three");
  expect(await state(page)).toEqual({ snapshots: 1, sessions: ["two"] });
  await openOverview(page);
  await expect.poll(() => state(page)).toEqual({ snapshots: 2, sessions: ["two", "three"] });
  await page.getByRole("button", { name: "Preferences", exact: true }).click();
  await metadata(page, "four");
  expect(await state(page)).toEqual({ snapshots: 2, sessions: ["two", "three"] });
});

test("Settings Overview: mobile navigation/back, category and responsive changes own activation", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await component(page);
  await page.getByRole("button", { name: "System", exact: true }).click();
  expect(await state(page)).toEqual({ snapshots: 0, sessions: [] });
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  await expect.poll(() => state(page)).toEqual({ snapshots: 1, sessions: ["one"] });
  await page.getByRole("button", { name: "Back to system categories", exact: true }).click();
  await metadata(page, "two");
  expect(await state(page)).toEqual({ snapshots: 1, sessions: ["one"] });
  await page.getByRole("button", { name: "Security", exact: true }).click();
  await page.setViewportSize({ width: 1000, height: 844 });
  await expect(page.locator('[data-settings-page="security"]').getByRole("heading", { name: "Security", exact: true })).toBeVisible();
  expect(await state(page)).toEqual({ snapshots: 1, sessions: ["one"] });
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  await expect.poll(() => state(page)).toEqual({ snapshots: 2, sessions: ["one", "two"] });
  await page.evaluate(() => {
    (window as unknown as { settingsVisibilityFixture: Fixture }).settingsVisibilityFixture.armInactiveExposure();
  });
  await page.setViewportSize({ width: 390, height: 844 });
  // Join the real shell callback AFTER it forwarded deactivation to the controller.
  await page.evaluate(() => {
    const pending = (window as unknown as { settingsVisibilityFixture: Fixture }).settingsVisibilityFixture.inactiveExposure;
    if (!pending) throw new Error("Inactive exposure waiter was not armed");
    return pending;
  });
  await expect(page.getByRole("button", { name: "Overview", exact: true })).toBeVisible();
  await metadata(page, "three");
  expect(await state(page)).toEqual({ snapshots: 2, sessions: ["one", "two"] });
  await page.setViewportSize({ width: 1000, height: 844 });
  await expect.poll(() => state(page)).toEqual({ snapshots: 3, sessions: ["one", "two", "three"] });
});

test("Settings Overview: manager close invalidates a pending snapshot before extension dispatch", async ({ page }) => {
  await component(page);
  await page.evaluate(() => { (window as unknown as { settingsVisibilityFixture: Fixture }).settingsVisibilityFixture.defer = true; });
  await openOverview(page);
  await expect.poll(async () => (await state(page)).snapshots).toBe(1);
  await page.getByRole("button", { name: "Close settings", exact: true }).click();
  await metadata(page, "two");
  await page.evaluate(async () => {
    const f = (window as unknown as { settingsVisibilityFixture: Fixture }).settingsVisibilityFixture;
    f.defer = false;
    f.release();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(await state(page)).toEqual({ snapshots: 1, sessions: [] });
  await openOverview(page);
  await expect.poll(() => state(page)).toEqual({ snapshots: 2, sessions: ["two"] });
});
