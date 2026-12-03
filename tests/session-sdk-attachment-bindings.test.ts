import { describe, expect, it } from "vitest";
import { rm } from "node:fs/promises";
import { dirname } from "node:path";
import { record, rows, withScriptedHost } from "./fixtures/scriptedProviderHostApp.js";

describe("normal SDK attachment API bindings", () => {
  it("base-18595807cfd1 api:478-509 uploads generic attachments and keeps their bytes out of agent context", async () => {
    await withScriptedHost(async app => {
      const binding = await app.prepareAttachmentApi();
      // Preserve the original raw request sequence: no admission wait or idle
      // observation is inserted between prompt202 and the immediate messages GET.
      const upload = await app.attachmentApiFetch(binding, "/api/attachments?name=tiny.png&mediaType=image%2Fpng", {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: Buffer.from("png"),
      });
      expect(upload.status).toBe(201);
      const attachment = record(record(await upload.json()).attachment);

      const res = await app.attachmentApiFetch(binding, "/api/prompt", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "describe this", attachments: [attachment] }),
      });
      expect(res.status).toBe(202);

      const messages = rows(record(await (await app.attachmentApiFetch(binding, "/api/messages")).json()).messages);
      expect(messages.at(-2)).toMatchObject({
        text: "describe this",
        attachments: [{ name: "tiny.png", mediaType: "image/png", bytes: 3 }],
      });
      expect(messages.at(-1)?.text).toBe("Mock response.");

      // These are intentionally NOT valid image bytes despite name/MIME. No
      // decoder, inline image or model-image-understanding claim is made.
      if (typeof attachment.contentUrl !== "string") throw new Error("Expected uploaded attachment content URL");
      const content = await app.attachmentApiFetch(binding, attachment.contentUrl);
      expect(content.status).toBe(200);
      expect(Buffer.from(await content.arrayBuffer()).toString()).toBe("png");

      // The original disappearance/410 oracle is intentional, not role cleanup.
      // Authenticate the exact actual UUID directory and sole uploaded file
      // before retaining the original directory-removal operation.
      await app.assertOwnedUploadDirectory(binding, attachment);
      if (typeof attachment.path !== "string") throw new Error("Expected owned uploaded attachment path");
      await rm(dirname(attachment.path), { recursive: true, force: true });
      const missing = await app.attachmentApiFetch(binding, attachment.contentUrl);
      expect(missing.status).toBe(410);

      // Only after all original oracles: exact actual pointer/context/privacy,
      // callback/settlement/public-history/deleted-file proof. Filenames and MIME
      // legitimately contain png; naive text.includes("png") is not privacy proof.
      await app.attachmentApiDrain(binding);
    });
  });
});
