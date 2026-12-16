import { record, rows } from "../fixtures/scriptedHost.js";
import { openScriptedPage } from "./helpers/scriptedPage.js";
import { examples } from "../fixtures/scriptedExamples.js";
import { expect, test } from "./helpers/scriptedProviderTest.js";

test("renders an extension custom message as a card that links to referenced sessions", async ({
  sdkApp: app,
  page,
}) => {
  await page.route("**/api/settings", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({
          json: { settings: { appearance: { density: "comfortable" } } },
        })
      : route.continue(),
  );
  const binding = await openScriptedPage(
    app,
    page,
    examples.customMessageCard,
    undefined,
  );
  await page.locator("#prompt").fill("slow live message kinds");
  await page.locator("#primaryButton").click();

  // Custom messages render as a notification card, keeping the custom--<type> hook.
  const card = page.locator(".message.customCard.custom--probe");
  await expect(card).toHaveCount(1, { timeout: 5_000 });
  await expect(card).toContainText("hello from an extension");
  await expect(card.locator(".customCardLabel")).toHaveText("Probe");

  // Structured `details` become chips that open the referenced session.
  const chip = card.locator(".customCardSessionChip");
  await expect(chip).toHaveCount(1);
  await expect(chip).toContainText("mock worker");
  await expect(chip).toHaveAttribute("href", /sessionId=mock-worker-1/);

  await page.locator("#stopButton").click();
  await expect(page.locator("#stopButton")).toBeHidden();
  await expect(card.locator(".customCardSessionChip")).toHaveCount(1);

  await app.idle(binding.sessionId);
  expect(app.log("response", binding.sessionId)).toMatchObject([
    { stopReason: "aborted", signalAborted: true },
  ]);
  const history = rows((await app.messages(binding.sessionId)).messages);
  expect(
    history.filter((row) => record(row.raw).customType === "probe"),
  ).toMatchObject([
    { raw: { content: "hello from an extension", display: true } },
  ]);
  expect(app.requests(binding.sessionId)).toHaveLength(1);
});
