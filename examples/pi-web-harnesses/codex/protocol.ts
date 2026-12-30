import type { ModelDto } from "@ashwin-pc/pi-web/harnesses";
import { codexProtocolProfile, type CodexProtocolProfile } from "./profiles.js";
import {
  CodexRpcError,
  CodexTransport,
  object,
  type NativeObject,
} from "./transport.js";

export function canonicalNative(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalNative).join(",")}]`;
  const row = value as Record<string, unknown>;
  return `{${Object.keys(row)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalNative(row[key])}`)
    .join(",")}}`;
}

export function isServiceRejection(error: unknown): error is CodexRpcError {
  return (
    error instanceof CodexRpcError &&
    typeof error.code === "number" &&
    !error.ambiguous
  );
}
export function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value || value.length > 4_096)
    throw new CodexRpcError(`Invalid Codex ${field}`, "protocol");
  return value;
}
export function nativeThread(response: unknown): NativeObject {
  const thread = object(object(response)?.thread);
  if (!thread)
    throw new CodexRpcError("Codex did not return thread metadata", "protocol");
  requiredString(thread.id, "thread ID");
  if (typeof thread.ephemeral !== "boolean")
    throw new CodexRpcError(
      "Codex did not expose native persistence",
      "protocol",
    );
  return thread;
}
export async function initialize(
  rpc: CodexTransport,
): Promise<CodexProtocolProfile> {
  const result = object(
    await rpc.request("initialize", {
      clientInfo: { name: "pi_web", title: "Pi Web", version: "0.6.0" },
      // Negotiates approval choices/context, not native configuration or new public endpoints.
      capabilities: { experimentalApi: true, requestAttestation: false },
    }),
  );
  const profile = codexProtocolProfile(result);
  rpc.notify("initialized");
  return profile;
}

export async function modelCatalog(
  rpc: CodexTransport,
  harnessId: string,
  onDefault?: (model: ModelDto) => void,
): Promise<ModelDto[]> {
  const models: ModelDto[] = [],
    cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const response = object(
      await rpc.request("model/list", {
        limit: 100,
        includeHidden: false,
        ...(cursor ? { cursor } : {}),
      }),
    );
    if (!response || !Array.isArray(response.data))
      throw new CodexRpcError("Invalid Codex model catalog", "protocol");
    for (const value of response.data) {
      const model = object(value);
      if (!model || model.hidden === true) continue;
      const id = requiredString(model.model, "model selection value");
      const thinkingLevels = Array.isArray(model.supportedReasoningEfforts)
        ? model.supportedReasoningEfforts.flatMap((value) => {
            const effort = object(value)?.reasoningEffort;
            return typeof effort === "string" ? [effort] : [];
          })
        : [];
      models.push({
        thinkingLevels,
        ...(typeof model.defaultReasoningEffort === "string" &&
        thinkingLevels.includes(model.defaultReasoningEffort)
          ? { defaultThinkingLevel: model.defaultReasoningEffort }
          : {}),
        id,
        provider: harnessId,
        name: typeof model.displayName === "string" ? model.displayName : id,
        reasoning:
          Array.isArray(model.supportedReasoningEfforts) &&
          model.supportedReasoningEfforts.length > 0,
      });
      if (model.isDefault === true) onDefault?.(models[models.length - 1]);
    }
    cursor =
      response.nextCursor == null
        ? undefined
        : requiredString(response.nextCursor, "model cursor");
    if (cursor && cursors.has(cursor))
      throw new CodexRpcError("Repeated Codex model cursor", "protocol");
    if (cursor) cursors.add(cursor);
    if (cursors.size > 32 || models.length > 4096)
      throw new CodexRpcError(
        "Codex model catalog exceeds integration bounds",
        "protocol",
      );
  } while (cursor);
  return models;
}
