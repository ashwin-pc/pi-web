import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
});

test("opens an extension panel from chat and the FAB, then submits its form", async ({ page }) => {
  await page.route("**/api/messages**", (route) => route.fulfill({ json: {
    ok: true,
    messages: [
      { role: "assistant", isError: false, text: "[Missing panel](#panel:missing:note=ignored) · [Malformed panel](#panel::note=ignored)" },
      { role: "user", text: "[Open scanner task](#panel:notes:note=oncall%2Fw34&task=old&task=t-3f2a)" },
    ],
  } }));
  await page.request.post("/api/mock/state", { data: {
    webContributions: [
      { version: 1, key: "notes", slot: "panel", kind: "rendered", title: "Global notepad", label: "Notepad", icon: "notebook-pen" },
      { version: 1, key: "quiet", slot: "panel", kind: "rendered", title: "No launcher", label: "Quiet", icon: "notebook-pen" },
      { version: 1, key: "notes-launcher", slot: "fab", kind: "static", title: "Global notepad", label: "Notepad", icon: "notebook-pen", opens: "notes" },
      { version: 1, key: "open-notes", slot: "header-action", kind: "rendered", title: "Open notes", label: "Open notes", icon: "scroll-text" },
    ],
  } });

  const invocations: any[] = [];
  let revision = 1;
  await page.route("**/api/web-contributions/invoke", async (route) => {
    const input = route.request().postDataJSON();
    invocations.push(input);
    if (input.slot === "header-action") {
      await route.fulfill({ json: {
        ok: true,
        label: "Open notes",
        markdown: "Panel opened from the header.",
        effects: [{ type: "open-panel", key: "notes" }],
      } });
      return;
    }
    const value = input.event?.fields?.content || "Initial global note";
    const status = input.event?.action === "save" ? "Saved globally" : `Shared with every conversation · revision ${revision}`;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        title: "Global notepad",
        html: `<form class="webPanelForm" data-web-action="save"><textarea class="webPanelTextarea" name="content" autofocus>${value}</textarea><div class="webPanelFormActions"><span role="status">${status}</span><button class="webPanelButton" type="submit" data-web-action="save">Save</button></div></form>`,
      }),
    });
  });

  const stateLoaded = page.waitForResponse((response) => response.url().includes("/api/state") && response.ok());
  await page.goto("/");
  await stateLoaded;
  // The response can complete before contributions have been applied to the UI.
  await expect(page.locator('.webHeaderActionButton[title="Open notes"]')).toBeVisible();
  await page.locator("#prompt").blur();

  const panel = page.locator("#webExtensionPanel");
  await page.getByRole("link", { name: "Missing panel" }).click();
  await page.getByRole("link", { name: "Malformed panel" }).click();
  await expect(panel).toBeHidden();
  expect(invocations).toEqual([]);

  await page.getByRole("link", { name: "Open scanner task" }).click();
  await expect(panel).toBeVisible();
  await expect.poll(() => invocations.length).toBe(1);
  expect(invocations[0]).toMatchObject({
    slot: "panel",
    key: "notes",
    event: { action: "deep-link", payload: { note: "oncall/w34", task: "t-3f2a" } },
  });
  await panel.getByRole("button", { name: "Close panel" }).click();

  await page.locator(".actionLauncherToggle").click();
  await expect(page.locator(".actionLauncherItem", { hasText: "Notepad" })).toBeVisible();
  await expect(page.locator(".actionLauncherItem", { hasText: "Quiet" })).toHaveCount(0);
  await page.locator(".actionLauncherItem", { hasText: "Notepad" }).click();

  await expect(panel).toBeVisible();  await expect(panel.locator("h2")).toHaveText("Global notepad");
  await expect(panel.locator("textarea")).toHaveValue("Initial global note");
  await expect(panel.getByRole("status")).toContainText("revision 1");

  const invokesBeforeUpdate = invocations.length;
  await panel.locator("textarea").fill("Unsubmitted draft");
  revision = 2;
  await page.request.post("/api/mock/event", { data: { type: "web_contribution_updated", sessionId: "mock-current", key: "notes" } });
  await page.waitForTimeout(100);
  await expect(panel.locator("textarea")).toHaveValue("Unsubmitted draft");
  expect(invocations.length).toBe(invokesBeforeUpdate);

  await page.locator("#prompt").focus();
  await expect(panel.getByRole("status")).toContainText("revision 2");
  expect(invocations.length).toBe(invokesBeforeUpdate + 1);

  await panel.locator("textarea").fill("Remember this everywhere");
  await panel.getByRole("button", { name: "Save" }).click();

  await expect(panel.getByRole("status")).toHaveText("Saved globally");
  expect(invocations.at(-1)).toMatchObject({
    slot: "panel",
    key: "notes",
    event: { action: "save", fields: { content: "Remember this everywhere" } },
  });

  await panel.getByRole("button", { name: "Close panel" }).click();
  await expect(panel).toBeHidden();
  await page.locator('.webHeaderActionButton[title="Open notes"]').click();
  await expect.poll(() => invocations.some((input) => input.slot === "header-action")).toBe(true);
  await expect(panel).toBeVisible();
  await expect(page.locator(".webHeaderActionPopoverBody")).toContainText("Panel opened from the header.");
});

test("a panel opens and closes with the key its extension declared, and is listed in shortcut help and search", async ({ page }) => {
  await page.request.post("/api/mock/state", { data: {
    webContributions: [
      // "g" is pi-web's key for Git, so only "n" and the chord are honoured.
      { version: 1, key: "notes", slot: "panel", kind: "rendered", title: "Global notepad", label: "Notepad", icon: "notebook-pen", shortcuts: [{ key: "g" }, { key: "n" }, { key: "n", mod: true, shift: true }, { key: "!" }] },
      { version: 1, key: "quiet", slot: "panel", kind: "rendered", title: "No key", label: "Quiet", icon: "notebook-pen" },
      { version: 1, key: "notes-launcher", slot: "fab", kind: "static", title: "Global notepad", label: "Notepad", icon: "notebook-pen", opens: "notes" },
    ],
  } });
  await page.route("**/api/web-contributions/invoke", (route) => route.fulfill({ json: { ok: true, title: "Global notepad", html: "<p>Notes</p>" } }));
  const stateLoaded = page.waitForResponse((response) => response.url().includes("/api/state") && response.ok());
  await page.goto("/");
  await stateLoaded;
  const prompt = page.locator("#prompt");
  const panel = page.locator("#webExtensionPanel");

  // The launcher entry for the panel shows the key.
  await prompt.blur();
  await page.locator(".actionLauncherToggle").click();
  await expect(page.locator(".actionLauncherItem", { hasText: "Notepad" })).toHaveAttribute("title", "Notepad (N)");
  await page.keyboard.press("Escape");

  // The single key: not while typing, and it toggles.
  await prompt.focus();
  await page.keyboard.press("n");
  await expect(prompt).toHaveValue("n");
  await expect(panel).toBeHidden();
  await prompt.fill("");
  await prompt.blur();
  await page.keyboard.press("n");
  await expect(panel).toBeVisible();
  await expect(panel.locator("h2")).toHaveText("Global notepad");
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("n");
  await expect(panel).toBeHidden();

  // The chord works while typing.
  await prompt.focus();
  await page.keyboard.press("Control+Shift+N");
  await expect(panel).toBeVisible();
  await page.keyboard.press("Control+Shift+N");
  await expect(panel).toBeHidden();

  // A character that needs Shift on this keyboard ("!" is Shift+1) works as declared.
  await prompt.blur();
  await page.keyboard.press("Shift+Digit1");
  await expect(panel).toBeVisible();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Shift+Digit1");
  await expect(panel).toBeHidden();

  // pi-web's own key was not taken over.
  await prompt.blur();
  await page.keyboard.press("g");
  await expect(page.locator('#filesPanel[data-files-lens="changes"]')).toBeVisible();
  await expect(panel).toBeHidden();
  await page.keyboard.press("Escape");

  await prompt.focus();
  await page.keyboard.press("Control+/");
  const row = page.locator(".shortcutHelp .shortcutHelpRow").filter({ hasText: "Notepad" });
  await expect(row.locator(".shortcutKeys")).toHaveCount(3);
  await expect(row.locator(".shortcutKeys").first().locator("kbd")).toHaveText(["N"]);
  await expect(page.locator(".shortcutHelp .shortcutHelpRow").filter({ hasText: "Quiet" })).toHaveCount(0);

  // A panel without a key is still in the action search.
  await page.keyboard.press("Control+K");
  await page.locator(".commandPaletteInput").fill("quiet");
  await page.locator(".commandPalette").getByRole("option", { name: /^Quiet/ }).click();
  await expect(panel).toBeVisible();
});
