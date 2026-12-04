import { describe, expect, it } from "vitest";
import {
  agentMessage,
  agentMessageView,
} from "../server/session/agentMessages.js";
import { customMessageReportData } from "../server/shared/customMessageReports.js";
import { simplifyMessage } from "../server/session/projection.js";
const message = agentMessage("source-session", {
  deliveryId: "12345678-1234-1234-1234-123456789abc",
  label: "review-request",
  message: "Which branch?\n\nPlease check the release build.",
  wake: true,
});
describe("generic agent-message UI projection", () => {
  it("projects a linked opaque badge without changing the saved envelope", () => {
    const before = JSON.stringify(message);
    const raw = { role: "custom", ...message };
    const projected = simplifyMessage(raw);
    expect(projected).toMatchObject({
      role: "custom",
      text: message.content[0].text,
      details: {
        senderSessionId: "source-session",
        presentation: { badge: "Review request", tone: "neutral" },
        sessionRefs: [{ sessionId: "source-session" }],
      },
    });
    expect(customMessageReportData(projected!)?.text).toBe(
      "Which branch?\n\nPlease check the release build.",
    );
    expect(projected?.raw).toEqual(raw);
    expect(JSON.stringify(message)).toBe(before);
  });
  it("never reclassifies a human typing the same envelope", () => {
    expect(
      simplifyMessage({ role: "user", content: message.content }),
    ).toMatchObject({ role: "user", text: message.content[0].text });
  });
  it("does not strip arbitrary text or link incidental metadata", () => {
    expect(agentMessageView(message, "Different text")).toBeUndefined();
    expect(
      agentMessageView(
        { ...message, customType: "other-extension" },
        message.content[0].text,
      ),
    ).toBeUndefined();
    expect(
      agentMessageView(
        {
          ...message,
          details: {
            ...message.details,
            senderSessionId: "javascript:alert(1)",
          },
        },
        message.content[0].text,
      ),
    ).toBeUndefined();
  });
});
