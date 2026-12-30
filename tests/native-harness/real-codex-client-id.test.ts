import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { realCodexFixture } from "./real-codex-fixture.js";
import {
  CodexTransport,
  object,
} from "../../examples/pi-web-harnesses/codex/transport.js";
import { initialize } from "../../examples/pi-web-harnesses/codex/protocol.js";
import type { CodexHandle } from "../../examples/pi-web-harnesses/codex/lifecycle.js";

it.skipIf(process.env.PI_WEB_TEST_REAL_CODEX !== "1")(
  "Codex 0.166 thread/read retains exact client ID across native process restart",
  async () => {
    const command =
      process.env.PI_WEB_REAL_CODEX_COMMAND ??
      join(homedir(), ".local/bin/codex");
    const fixture = await realCodexFixture(command);
    const transports: CodexTransport[] = [];
    const connect = async () => {
      const rpc = new CodexTransport(
        { command, env: fixture.env, cwd: fixture.work },
        {
          notification() {},
          request(request) {
            rpc.reject(request.id);
          },
          closed() {},
          observation() {},
        },
      );
      transports.push(rpc);
      await initialize(rpc);
      return rpc;
    };
    try {
      expect(
        execFileSync(command, ["--version"], {
          env: fixture.env,
          encoding: "utf8",
        }).trim(),
      ).toBe("codex-cli 0.166.0");
      const rpc = await connect();
      const started = object(
        await rpc.request("thread/start", {
          cwd: fixture.work,
          ephemeral: false,
          historyMode: "paginated",
        }),
      );
      const threadId = object(started?.thread)?.id;
      const clientId = "exact-client-id-366";
      const response = object(
        await rpc.request("turn/start", {
          threadId,
          clientUserMessageId: clientId,
          input: [
            { type: "text", text: "Isolated scripted loopback fixture input." },
          ],
        }),
      );
      const turnId = object(response?.turn)?.id;
      let read: ReturnType<typeof object>;
      await expect
        .poll(
          async () => {
            read = object(
              await rpc.request("thread/read", {
                threadId,
                includeTurns: true,
              }),
            );
            const turns = object(read?.thread)?.turns as
              Array<Record<string, unknown>> | undefined;
            return turns?.find((turn) => turn.id === turnId)?.status;
          },
          { timeout: 20000 },
        )
        .toBe("completed");
      await rpc.dispose();
      const restarted = await connect();
      const authoritative = object(
        await restarted.request("thread/read", {
          threadId,
          includeTurns: true,
        }),
      );
      const turns = object(authoritative?.thread)?.turns as Array<
        Record<string, unknown>
      >;
      const turn = turns.find((turn) => turn.id === turnId)!;
      const user = (turn.items as Array<Record<string, unknown>>).find(
        (item) => item.type === "userMessage",
      )!;
      expect(user.clientId).toBe(clientId);
      expect(turn.id).toBe(turnId);
      const resumed = object(
        await restarted.request("thread/resume", { threadId }),
      );
      const resumedThread = object(resumed?.thread)!;
      const resumedTurns = resumedThread.turns as Array<
        Record<string, unknown>
      >;
      const resumedTurn = resumedTurns.find((turn) => turn.id === turnId)!;
      expect(
        (resumedTurn.items as Array<Record<string, unknown>>).find(
          (item) => item.type === "userMessage",
        )?.clientId,
      ).toBe(clientId);
      await restarted.dispose();
      const requestCount = fixture.requests.length;
      const handle = (await fixture.adapter.open({
        cwd: fixture.work,
        sessionId: "reopened-host-session",
        nativeSession: {
          harnessId: "codex",
          sessionId: threadId as string,
          persistence: "persistent",
          status: "resumable",
        },
      })) as CodexHandle;
      try {
        expect(handle.state().phase).toBe("idle");
        expect(await handle.findAdmission(clientId)).toEqual({
          clientMessageId: clientId,
          nativeExecutionId: turnId,
          firstMessage: "Isolated scripted loopback fixture input.",
        });
        expect(
          await handle.findAdmission("different-client-id"),
        ).toBeUndefined();
        expect(fixture.requests.length).toBe(requestCount); // Reconciliation never invokes the model or replays input.
      } finally {
        await handle.dispose();
      }
      expect(fixture.requests.length).toBeGreaterThan(0);
    } finally {
      await Promise.all(transports.map((rpc) => rpc.dispose()));
      await fixture.dispose();
    }
  },
  45000,
);
