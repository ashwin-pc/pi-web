import { expect, test, type Page } from "@playwright/test";
import { useTranscriptDensity } from "./helpers/transcriptDensity.js";

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
});

test("streams assistant thinking parts as separate cards", async ({ page }) => {
  await page.goto("/");
  await page.locator("#prompt").fill("please show a thinking card");
  await page.locator("#primaryButton").click();

  const card = page.locator(".toolCard.toolCard--thinking").last();
  await expect(card.locator(".toolCardName")).toHaveText("thinking");
  await expect(card).toHaveClass(/toolCard--thinkingStreaming/);
  await expect(card.locator(".toolCardBody")).toContainText("First I will inspect the request");
  await expect(page.locator(".message.assistant > .body:empty")).toHaveCount(0);
  await expect(card.locator(".toolCardThinkingHeading")).toHaveText("Inspecting request");
  await expect(card.locator(".toolCardThinkingHeading")).toHaveCSS("font-weight", "800");
  await expect(card.locator(".toolCardBody")).not.toContainText("**Inspecting request**");

  await expect(page.locator(".message.assistant").last()).toContainText("Final answer after thinking.");
  await expect(page.locator(".message.assistant").last()).not.toContainText("First I will inspect");
});

test("long thinking can be opened as soon as it ends, while the run goes on", async ({ page }) => {
  await checkThinkingExpansion(page, "comfortable");
});

test("compact thinking opens from its header and expands fully while the run goes on", async ({ page }) => {
  await checkThinkingExpansion(page, "compact");
});

async function checkThinkingExpansion(page: Page, density: "comfortable" | "compact") {
  await useTranscriptDensity(page, density);
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-density", density);
  await page.locator("#prompt").fill("please show a long thinking card");
  await page.locator("#primaryButton").click();

  const card = page.locator(".toolCard.toolCard--thinking").last();
  await expect(card).toHaveClass(/toolCard--thinkingStreaming/);
  await expect(card).not.toHaveClass(/toolCard--thinkingStreaming/);
  // The run is still going, so the card has not been redrawn from the saved transcript.
  await expect(page.locator("#stopButton")).toBeVisible();

  const body = card.locator(".toolCardBody");
  const toggle = card.locator(".toolCardCollapseToggle");
  await expect(body).toHaveClass(/collapsed/);
  await expect(toggle).toHaveCount(1);
  if (density === "compact") {
    const header = card.locator(".toolCardExpandToggle");
    await expect(toggle).toBeHidden();
    await expect(header).toHaveAttribute("aria-expanded", "false");
    await header.click();
    await expect(header).toHaveAttribute("aria-expanded", "true");
  }
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toBeVisible();

  await toggle.click();
  await expect(body).not.toHaveClass(/collapsed/);
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(body).toContainText("line 40.");
  expect(await body.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);

  await body.click();
  await expect(body).toHaveClass(/collapsed/);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");

  // Stop the held run so it does not answer into the next test.
  await page.locator("#stopButton").click();
  await expect(page.locator("#stopButton")).toBeHidden();
}
