import { openScriptedPage } from "./helpers/scriptedPage.js";
import { examples } from "../fixtures/scriptedExamples.js";
import { expect, test } from "./helpers/scriptedProviderTest.js";

test("sends leading-whitespace slash input as a normal prompt", async ({
  sdkApp: app,
  page,
}) => {
  let promptBody: any;
  await page.route("**/api/prompt", async (route) => {
    promptBody = route.request().postDataJSON();
    await route.continue();
  });

  const binding = await openScriptedPage(
    app,
    page,
    examples.whitespaceReload,
    undefined,
  );
  await page.locator("#prompt").fill(" /reload");
  await expect(page.locator("#slashCommands")).toBeHidden();
  await page.locator("#primaryButton").click();

  await expect.poll(() => promptBody?.message).toBe("/reload");
  await expect(
    page.locator(".message.user", { hasText: "/reload" }),
  ).toBeVisible();
  await expect(
    page.locator(".message.system", { hasText: "› /reload" }),
  ).toHaveCount(0);
  await expect(
    page.locator(".message.system", { hasText: "Reloaded pi resources" }),
  ).toHaveCount(0);
  await app.idle(binding.sessionId);
  expect(app.requests(binding.sessionId)).toHaveLength(1);
  expect(
    app
      .requests(binding.sessionId)[0]!
      .messages.filter((row) => row.role === "user"),
  ).toMatchObject([
    { content: [{ type: "text", text: binding.input.trimStart() }] },
  ]);
});

test("sends leading-whitespace shell escape input as a normal prompt", async ({
  sdkApp: app,
  page,
}) => {
  let promptBody: any;
  await page.route("**/api/prompt", async (route) => {
    promptBody = route.request().postDataJSON();
    await route.continue();
  });

  const binding = await openScriptedPage(
    app,
    page,
    examples.whitespaceShell,
    undefined,
  );
  await page.locator("#prompt").fill(" !echo hi");
  await page.locator("#primaryButton").click();

  await expect.poll(() => promptBody?.message).toBe("!echo hi");
  await expect(
    page.locator(".message.user", { hasText: "!echo hi" }),
  ).toBeVisible();
  await expect(
    page.locator(".message.system", { hasText: "› !echo hi" }),
  ).toHaveCount(0);
  await app.idle(binding.sessionId);
  expect(app.requests(binding.sessionId)).toHaveLength(1);
  expect(
    app
      .requests(binding.sessionId)[0]!
      .messages.filter((row) => row.role === "user"),
  ).toMatchObject([
    { content: [{ type: "text", text: binding.input.trimStart() }] },
  ]);
});
