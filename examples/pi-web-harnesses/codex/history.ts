import {
  CodexRpcError,
  CodexTransport,
  object,
  type NativeObject,
} from "./transport.js";
import { canonicalNative, requiredString } from "./protocol.js";

const paginatedHistoryCaps = {
  pages: 32,
  turns: 256,
  items: 4096,
  bytes: 2 * 1024 * 1024,
  cursorBytes: 4 * 1024,
  deadlineMs: 10_000,
} as const;
/** History loading owns bounded protocol validation; lifecycle owns admission and quarantine. */
export async function loadPaginatedHistory(
  rpc: CodexTransport,
  resumeThread: NativeObject,
  resumeResponse: NativeObject,
  expectedId: string,
  owner: {
    assertLive(rpc: CodexTransport): void;
    unavailable(error: string): void;
    turnStatus(value: unknown): unknown;
  },
): Promise<NativeObject> {
  const cursorField = (
    value: unknown,
    field: string,
    required = false,
  ): string | null | undefined => {
    if (value === undefined && !required) return undefined;
    if (value === null) return null;
    if (
      typeof value !== "string" ||
      !value ||
      Buffer.byteLength(value) > paginatedHistoryCaps.cursorBytes
    )
      throw new CodexRpcError(`Invalid Codex paginated ${field}`, "protocol");
    return value;
  };
  // Resume cursors describe its partial window. A fresh asc scan from null to
  // nextCursor:null is the independent completeness authority; do not compare opaque cursors.
  cursorField(resumeResponse.turnsBackwardsCursor, "resume turns cursor");
  cursorField(resumeResponse.itemsBackwardsCursor, "resume items cursor");
  const started = Date.now(),
    seenCursors = new Set<string>(),
    turns = new Map<string, NativeObject>();
  let cursor: string | null = null,
    itemCount = 0,
    bytes = 0,
    pages = 0;
  do {
    if (
      ++pages > paginatedHistoryCaps.pages ||
      Date.now() - started > paginatedHistoryCaps.deadlineMs
    )
      throw new CodexRpcError(
        "Codex paginated history exceeded the bounded loader deadline",
        "protocol",
      );
    owner.assertLive(rpc);
    const remaining = paginatedHistoryCaps.deadlineMs - (Date.now() - started);
    if (remaining <= 0)
      throw new CodexRpcError(
        "Codex paginated history exceeded the bounded loader deadline",
        "protocol",
      );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expiry = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        owner.unavailable(
          "Codex paginated history exceeded the bounded loader deadline",
        );
        void rpc.dispose(); // Bounds host admission; it does not claim native operation preemption.
        reject(
          new CodexRpcError(
            "Codex paginated history exceeded the bounded loader deadline",
            "timeout",
            true,
          ),
        );
      }, remaining);
    });
    let page: unknown;
    try {
      page = await Promise.race([
        rpc.request("thread/turns/list", {
          threadId: expectedId,
          cursor,
          limit: paginatedHistoryCaps.turns,
          sortDirection: "asc",
          itemsView: "full",
        }),
        expiry,
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
    owner.assertLive(rpc);
    const result = object(page);
    if (!result || !Array.isArray(result.data))
      throw new CodexRpcError(
        "Invalid Codex paginated turns response",
        "protocol",
      );
    const next = cursorField(result.nextCursor, "next cursor", true);
    cursorField(result.backwardsCursor, "backwards cursor");
    if (next === undefined)
      throw new CodexRpcError(
        "Invalid Codex paginated next cursor",
        "protocol",
      );
    if (typeof next === "string" && seenCursors.has(next))
      throw new CodexRpcError(
        "Invalid or repeated Codex paginated history cursor",
        "protocol",
      );
    if (!result.data.length && next !== null)
      throw new CodexRpcError(
        "Empty Codex paginated history page continued",
        "protocol",
      );
    for (const value of result.data) {
      const turn = object(value);
      if (!turn || !Array.isArray(turn.items) || turn.itemsView !== "full")
        throw new CodexRpcError("Incomplete Codex paginated turn", "protocol");
      const turnId = requiredString(turn.id, "paginated turn ID");
      owner.turnStatus(turn.status);
      const normalized = canonicalNative(turn);
      bytes += Buffer.byteLength(normalized);
      itemCount += turn.items.length;
      if (
        bytes > paginatedHistoryCaps.bytes ||
        itemCount > paginatedHistoryCaps.items ||
        (turns.size >= paginatedHistoryCaps.turns && !turns.has(turnId))
      )
        throw new CodexRpcError(
          "Codex paginated history exceeded bounded limits",
          "protocol",
        );
      const previous = turns.get(turnId);
      if (previous && canonicalNative(previous) !== normalized)
        throw new CodexRpcError(
          "Conflicting duplicate Codex paginated turn",
          "protocol",
        );
      const itemIds = new Set<string>();
      for (const item of turn.items) {
        const nativeItem = object(item);
        if (
          !nativeItem ||
          typeof nativeItem.type !== "string" ||
          !nativeItem.type
        )
          throw new CodexRpcError("Malformed Codex paginated item", "protocol");
        const itemId = requiredString(nativeItem.id, "paginated item ID");
        if (itemIds.has(itemId))
          throw new CodexRpcError(
            "Conflicting duplicate Codex paginated item",
            "protocol",
          );
        itemIds.add(itemId);
      }
      turns.set(turnId, turn);
    }
    if (typeof next === "string") seenCursors.add(next);
    cursor = next === null ? null : next;
  } while (cursor !== null);
  return { ...resumeThread, turns: [...turns.values()] };
}
