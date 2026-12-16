import { type Page, type Response } from "@playwright/test";
import { type Binding } from "../../fixtures/scriptedProviderControl.js";
import { ScriptedProviderHostApp, record } from "../../fixtures/scriptedProviderHostApp.js";
import { nativeToolPaths } from "../../fixtures/scriptedProviderNativeTools.js";
import { ScriptedProviderPage } from "./scriptedProviderPage.js";
export async function prepareCompaction(
  app: ScriptedProviderHostApp,
  page: Page,
  scenario: "compactionSummary" | "branchSummaryRetry",
): Promise<{
  binding: Binding;
  tokensBefore(): number;
  startSummary(): Promise<void>;
  observedEvents(): Record<string, unknown>[];
  drainAndVerify(): Promise<void>;
}> {
  const events: Record<string, unknown>[] = [];
  const failures: unknown[] = [];
  const owner = await ScriptedProviderPage.openWith(
    app,
    page,
    scenario === "compactionSummary" ? "markdown" : "reset-only",
    async () => {
      const prepared = await app.prepareCompactionHistory(scenario);
      return {
        ...prepared,
        beforeNavigate: async () => {
          page.on("websocket", (socket) => {
            const url = new URL(socket.url());
            if (url.origin.replace(/^ws/, "http") !== app.origin || url.pathname !== "/ws") return;
            socket.on("framereceived", (frame) => {
              try {
                const text =
                  typeof frame.payload === "string"
                    ? frame.payload
                    : frame.payload.toString("utf8");
                if (text.length > 131072 || Buffer.byteLength(text) > 131072)
                  throw new Error("Native summary frame bound");
                const wire = record(JSON.parse(text));
                if (wire.type !== "agent_event") return;
                const event = record(wire.event);
                if (
                  ![
                    "compaction_start",
                    "compaction_end",
                    "auto_retry_start",
                    "auto_retry_end",
                  ].includes(String(event.type))
                )
                  return;
                if (wire.sessionId !== prepared.binding.sessionId || events.length >= 8)
                  throw new Error("Native summary event scope/count refused");
                events.push(event);
              } catch (error) {
                if (failures.length < 8) failures.push(error);
              }
            });
          });
        },
      };
    },
    false,
  );
  const active = owner.binding;
  return {
    binding: active,
    tokensBefore: () => app.compactionTokensBefore(active),
    startSummary: async () => {
      await owner.waitHello();
      app.startBranchSummary(active);
    },
    observedEvents: () => [...events],
    drainAndVerify: async () => {
      const errors = [...failures, ...owner.failures];
      try {
        await app.compactionDrain(owner.binding, events);
      } catch (error) {
        errors.push(error);
      }
      if (errors.length)
        throw new AggregateError(errors, "Native summary browser/source verification failed", {
          cause: errors[0],
        });
    },
  };
}
export async function prepareTerminateFixture(
  app: ScriptedProviderHostApp,
  page: Page,
): Promise<{ target: string; drainAndVerify(): Promise<void> }> {
  let manualCount = 0;
  let failed = false;
  const responses: Response[] = [];
  const owner = await ScriptedProviderPage.openWith(
    app,
    page,
    "reset-only",
    async () => {
      const binding = await app.prepareInitial("incompleteTerminate", "current");
      return {
        binding,
        beforeNavigate: async () => {
          page.on("request", (request) => {
            const url = new URL(request.url());
            if (url.pathname !== "/api/session/retry") return;
            try {
              const body = record(request.postDataJSON());
              manualCount++;
              if (
                manualCount !== 1 ||
                request.method() !== "POST" ||
                url.origin !== app.origin ||
                url.search ||
                url.hash ||
                Object.keys(body).join(",") !== "sessionId" ||
                body.sessionId !== binding.sessionId
              )
                throw new Error("Terminate manual request refused");
            } catch {
              failed = true;
            }
          });
          page.on("response", (response) => {
            if (new URL(response.url()).pathname !== "/api/session/retry") return;
            if (responses.length) failed = true;
            else responses.push(response);
          });
          page.on("requestfailed", (request) => {
            if (new URL(request.url()).pathname === "/api/session/retry") failed = true;
          });
        },
      };
    },
    false,
  );
  const target = new URL("/", app.origin);
  target.searchParams.set("sessionId", owner.binding.sessionId);
  return {
    target: target.href,
    drainAndVerify: async () => {
      await app.terminateFixtureDrain(owner.binding);
      if (failed || owner.failures.length || manualCount !== 1 || responses.length !== 1)
        throw new Error("Terminate browser lifecycle refused");
      const response = responses[0]!;
      const body = record(await response.json());
      if (response.status() !== 202 || body.ok !== true)
        throw new Error("Terminate public Continue response refused");
      if (failed || owner.failures.length || manualCount !== 1 || responses.length !== 1)
        throw new Error("Terminate browser observation changed");
    },
  };
}
export async function prepareNativeTools(
  app: ScriptedProviderHostApp,
  page: Page,
  kind: "tool" | "pending" | "edit",
): Promise<{
  binding: Binding;
  readPath: string;
  editPath: string;
  drainAndVerify(): Promise<void>;
}> {
  const owner = await ScriptedProviderPage.openWith(
    app,
    page,
    "markdown",
    async () => {
      const prepared = await app.prepareNativeToolScenario(kind);
      return { binding: prepared.binding };
    },
    false,
  );
  return {
    binding: owner.binding,
    readPath: nativeToolPaths.read,
    editPath: nativeToolPaths.edit,
    drainAndVerify: async () => {
      const errors: unknown[] = [...owner.failures];
      try {
        await app.nativeToolDrain(owner.binding);
      } catch (error) {
        errors.push(error);
      }
      if (errors.length)
        throw new AggregateError(errors, "Native tools browser/source verification failed", {
          cause: errors[0],
        });
    },
  };
}
