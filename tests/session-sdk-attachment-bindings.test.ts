import { rm } from "node:fs/promises";
import { dirname } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { text } from "./fixtures/scriptedModel.js";
import { parseAttachmentMarkup } from "../server/shared/attachments.js";
import { join } from "node:path";
import { readdirSync } from "node:fs";
type Binding = { sessionId: string };
import { record, rows, ScriptedHost } from "./fixtures/scriptedHost.js";

describe("normal SDK attachment API bindings", () => {
  let host: ScriptedHost | undefined;
  let prepared: Binding | undefined;

  beforeAll(async () => {
    host = await ScriptedHost.start();
    try {
      prepared = {
        sessionId: await host.initial({
          name: "Fixture attachment",
          turns: [[text()]],
        }),
      };
    } catch (primary) {
      try {
        await host.close();
      } catch (cleanup) {
        throw new AggregateError(
          [primary, cleanup],
          "Attachment setup/cleanup failures",
        );
      }
      throw primary;
    }
  }, 70_000);

  afterAll(async () => {
    if (host) await host.close();
  });
  afterEach(({ task }) => {
    if (task.result?.state === "fail") console.error(host?.diagnostics());
  });

  function fetchBound(binding: Binding, path: string, init: RequestInit = {}) {
    if (!host) throw new Error("Missing host");
    const target = new URL(path, host.origin);
    let body = init.body;
    if (target.pathname === "/api/prompt" && typeof body === "string")
      body = JSON.stringify({
        ...record(JSON.parse(body)),
        sessionId: binding.sessionId,
      });
    if (["/api/messages", "/api/attachments"].includes(target.pathname))
      target.searchParams.set("sessionId", binding.sessionId);
    return fetch(target, {
      ...init,
      body,
      headers: {
        ...host.headers,
        "x-pi-web-test-client-intent": "api-test",
        ...init.headers,
      },
    });
  }
  it("uploads generic attachments and keeps their bytes out of agent context", async ({
    signal,
  }) => {
    const app = host;
    const binding = prepared;
    if (!app || !binding) throw new Error("Attachment API setup incomplete");

    const upload = await fetchBound(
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

    const res = await fetchBound(binding, "/api/prompt", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "describe this",
        attachments: [attachment],
      }),
      signal,
    });
    expect(res.status).toBe(202);

    const messages = rows(
      record(
        await (await fetchBound(binding, "/api/messages", { signal })).json(),
      ).messages,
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
    const content = await fetchBound(binding, attachment.contentUrl, {
      signal,
    });
    expect(content.status).toBe(200);
    expect(Buffer.from(await content.arrayBuffer()).toString()).toBe("png");

    signal.throwIfAborted();
    expect(attachment.path).toBe(
      join(
        app.root,
        "workspace/.pi/web/attachments",
        String(attachment.id),
        "tiny.png",
      ),
    );
    expect(readdirSync(dirname(String(attachment.path)))).toEqual(["tiny.png"]);
    if (typeof attachment.path !== "string")
      throw new Error("Expected owned uploaded attachment path");
    signal.throwIfAborted();
    await rm(dirname(attachment.path), { recursive: true, force: true });
    const missing = await fetchBound(binding, attachment.contentUrl, {
      signal,
    });
    expect(missing.status).toBe(410);

    signal.throwIfAborted();
    await app.idle(binding.sessionId);
    expect(app.requests(binding.sessionId)).toHaveLength(1);
    const user = app
      .requests(binding.sessionId)[0]!
      .messages.filter((row) => row.role === "user")[0]!;
    expect(
      Array.isArray(user.content) &&
        user.content.every((part) => part.type === "text"),
    ).toBe(true);
    const wireText =
      typeof user.content === "string"
        ? user.content
        : user.content
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("");
    const parsed = parseAttachmentMarkup(wireText, join(app.root, "workspace"));
    expect(parsed.text).toBe("describe this");
    expect(parsed.attachments).toMatchObject([
      {
        id: attachment.id,
        name: "tiny.png",
        mediaType: "image/png",
        bytes: 3,
        path: attachment.path,
      },
    ]);
    for (const field of ["data", "base64", "contentUrl"])
      expect(wireText).not.toContain(`"${field}"`);
    app.budget.remaining("work");
  });
});
