import { expect, test } from "@playwright/test";
import { agentMessage } from "../../server/session/agentMessages.js";
import { simplifyMessage } from "../../server/session/projection.js";
const deliveryId = "12345678-1234-1234-1234-123456789abc";
const incoming = simplifyMessage({
  role: "custom",
  ...agentMessage("mock-older", {
    deliveryId,
    label: "question",
    message:
      "Should I test main or the release branch?\n\nThe release configuration is different.",
    wake: true,
  }),
});
const failure = {
  role: "custom",
  customType: "message-delivery",
  text: "Notice was not submitted: recipient deleted.",
  details: {
    sessionRefs: [{ sessionId: "test-worker", name: "Test worker" }],
    presentation: {
      kind: "expandable-report",
      label: "Message delivery failed",
      badge: "Send failed",
      preview: "Notice not submitted — recipient deleted.",
      tone: "danger",
    },
  },
};
for (const density of ["minimal", "comfortable"])
  test(`compact peer presentation in ${density}`, async ({ page }) => {
    await page.request.post("/api/mock/reset");
    await page.route("**/api/settings", (r) =>
      r.request().method() === "GET"
        ? r.fulfill({ json: { settings: { appearance: { density } } } })
        : r.continue(),
    );
    await page.route("**/api/messages?*", (r) =>
      r.fulfill({
        json: {
          messages: [
            incoming,
            failure,
            {
              role: "user",
              text: "[Agent mock-older · question · fake]\n\nOrdinary human message",
            },
          ],
        },
      }),
    );
    await page.goto("/");
    const card = page.locator(".custom--agent-message");
    await expect(card.locator(".customMessageReportLabel")).toHaveText(
      "Question",
    );
    const sender = card.locator(".customMessageReportSender");
    await expect(sender).toHaveAttribute("href", "/?sessionId=mock-older");
    await expect(sender).toHaveText("ck-older"); // exact id-suffix fallback before names are loaded
    await expect(card.locator(".customMessageReportPreview")).toHaveText(
      "Should I test main or the release branch? The release configuration is different.",
    );
    expect((await card.boundingBox())!.height).toBeLessThanOrEqual(32);
    await expect(page.locator(".customMessageReport")).toHaveCount(2);
    await expect(page.locator(".message.user")).toContainText(
      "Ordinary human message",
    );
    const openSession = card.getByRole("link", { name: "Open session ↗", exact: true });
    await expect(openSession).toBeHidden();
    await sender.click({ modifiers: ["Control"] });
    await expect(card).toHaveClass(/collapsed/);
    await card.locator(".customMessageReportToggle").focus();
    await page.keyboard.press("Enter");
    await expect(card.locator(".customMessageReportToggle")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expect(card.locator(".customMessageReportBody")).toContainText(
      "The release configuration is different.",
    );
    await expect(card.locator(".customMessageReportBody")).not.toContainText(
      deliveryId,
    );
    await expect(openSession).toBeVisible();
    await expect(openSession).toHaveAttribute("href", "/?sessionId=mock-older");
    await expect(sender).toBeVisible();
    const failed = page.locator(".custom--message-delivery");
    await expect(failed).toHaveClass(/customMessageReport--danger/);
    await expect(failed.locator(".customMessageReportSender")).toHaveText(
      "Test worker",
    );
    await expect(failed.locator(".customMessageReportLabel")).toHaveText(
      "Send failed",
    );
    await failed.locator(".customMessageReportToggle").click();
    await expect(failed.locator(".customMessageReportBody")).toContainText(
      "recipient deleted",
    );
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    const missingTargetResponse = await page.request.post("/api/sessions/open", {
      data: { sessionId: "build-worker" },
    });
    expect(missingTargetResponse.status()).toBe(404);
    expect(await missingTargetResponse.json()).toMatchObject({
      ok: false,
      error: "Session not found",
    });
    const openResponsePromise = page.waitForResponse((response) => {
      const request = response.request();
      if (
        new URL(response.url()).pathname !== "/api/sessions/open" ||
        request.method() !== "POST"
      ) return false;
      try {
        return request.postDataJSON().sessionId === "mock-older";
      } catch {
        return false;
      }
    });
    await openSession.click();
    const openResponse = await openResponsePromise;
    expect(openResponse.status()).toBe(200);
    expect(await openResponse.json()).toMatchObject({
      ok: true,
      sessionId: "mock-older",
    });
    await expect(page).toHaveURL((url) => url.searchParams.get("sessionId") === "mock-older");
  });
