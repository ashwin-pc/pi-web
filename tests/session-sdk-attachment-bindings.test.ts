import { rm } from "node:fs/promises";
import { dirname } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Binding } from "./fixtures/scriptedProviderControl.js";
import { record, rows, ScriptedProviderHostApp } from "./fixtures/scriptedProviderHostApp.js";

describe("normal SDK attachment API bindings", () => {
  let host: ScriptedProviderHostApp | undefined;
  let prepared: Binding | undefined;

  beforeAll(async () => {
    host = await ScriptedProviderHostApp.start();
    try {
      prepared = await host.prepareAttachmentApi();
    } catch (primary) {
      try {
        await host.close();
      } catch (cleanup) {
        throw new AggregateError([primary, cleanup], "Attachment setup/cleanup failures");
      }
      throw primary;
    }
  }, 70_000);

  afterAll(async () => {
    if (host) await host.close();
  });
  afterEach(({ task }) => {
    if (task.result?.state === "fail") console.error(host?.failureDiagnostics());
  });

  it("uploads generic attachments and keeps their bytes out of agent context", async ({
    signal,
  }) => {
    const app = host;
    const binding = prepared;
    if (!app || !binding) throw new Error("Attachment API setup incomplete");

    const upload = await app.attachmentApiFetch(
      binding,
      "/api/attachments?name=tiny.png&mediaType=image%2Fpng",
      {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: Buffer.from("png"),
        signal,
      },
    );
    expect(upload.status).toBe(201);
    const attachment = record(record(await upload.json()).attachment);

    const res = await app.attachmentApiFetch(binding, "/api/prompt", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "describe this", attachments: [attachment] }),
      signal,
    });
    expect(res.status).toBe(202);

    const messages = rows(
      record(await (await app.attachmentApiFetch(binding, "/api/messages", { signal })).json())
        .messages,
    );
    expect(messages.at(-2)).toMatchObject({
      text: "describe this",
      attachments: [{ name: "tiny.png", mediaType: "image/png", bytes: 3 }],
    });
    expect(messages.at(-1)?.text).toBe("Mock response.");

    // These are intentionally NOT valid image bytes despite name/MIME. No
    // decoder, inline image or model-image-understanding claim is made.
    if (typeof attachment.contentUrl !== "string")
      throw new Error("Expected uploaded attachment content URL");
    const content = await app.attachmentApiFetch(binding, attachment.contentUrl, { signal });
    expect(content.status).toBe(200);
    expect(Buffer.from(await content.arrayBuffer()).toString()).toBe("png");

    signal.throwIfAborted();
    await app.assertOwnedUploadDirectory(binding, attachment);
    if (typeof attachment.path !== "string")
      throw new Error("Expected owned uploaded attachment path");
    signal.throwIfAborted();
    await rm(dirname(attachment.path), { recursive: true, force: true });
    const missing = await app.attachmentApiFetch(binding, attachment.contentUrl, { signal });
    expect(missing.status).toBe(410);

    signal.throwIfAborted();
    await app.attachmentApiDrain(binding);
    app.budget.remaining("work");
  });
});
