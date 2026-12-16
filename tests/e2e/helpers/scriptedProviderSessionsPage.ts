import { expect, type Page } from "@playwright/test";
import {
  type Binding,
  type MessageActionsScenario,
  type RuntimeScenario,
} from "../../fixtures/scriptedProviderControl.js";
import { ScriptedProviderHostApp } from "../../fixtures/scriptedProviderHostApp.js";
import type { SessionDefaultsScenario } from "../../fixtures/scriptedProviderSessionDefaults.js";
import { ScriptedProviderPage, type ScriptedBrowserSettings } from "./scriptedProviderPage.js";
import { seedSessionUiState } from "./sessionUiState.js";
export async function openSessionDefaults(
  app: ScriptedProviderHostApp,
  page: Page,
  scenario: SessionDefaultsScenario,
): Promise<{
  owner: ScriptedProviderPage;
  binding: Binding;
  drainAndVerify(): Promise<void>;
}> {
  if (scenario !== "sessionDefaultsPin" && scenario !== "sessionDefaultsReuse")
    throw new Error("Unknown finite session-defaults profile");
  const creations: unknown[] = [];
  const started: Promise<void>[] = [];
  const failures: unknown[] = [];
  const limit = scenario === "sessionDefaultsPin" ? 2 : 3;
  const owner = await ScriptedProviderPage.openWith(app, page, "session-defaults", async () => {
    const binding = await app.prepareSessionDefaults(scenario);
    return {
      binding,
      ownsAdditionalSession: (sessionId) => app.isSessionDefaultsOwnedSession(binding, sessionId),
      beforeNavigate: async () => {
        page.on("response", (response) => {
          const url = new URL(response.url());
          if (
            url.origin !== app.origin ||
            url.pathname !== "/api/sessions/new" ||
            response.request().method() !== "POST" ||
            !response.ok()
          )
            return;
          if (creations.length >= limit) {
            failures.push(new Error("Finite session-defaults creation response bound"));
            return;
          }
          const slot = creations.length;
          creations.push(undefined);

          started.push(
            (async () => {
              creations[slot] = await response.json();
            })().catch((error) => {
              failures.push(error);
            }),
          );
        });
      },
    };
  });
  return {
    owner,
    binding: owner.binding,
    drainAndVerify: async () => {
      await Promise.all([...started]);
      if (failures.length)
        throw new AggregateError(failures, "Session-defaults passive creation observation failed");
      if (creations.length !== limit)
        throw new Error("Session-defaults creation response count mismatch");
      for (const payload of creations)
        await app.recordSessionDefaultsResponse(owner.binding, payload);
      await app.sessionDefaultsDrain(owner.binding);
    },
  };
}
export async function openProviderError(
  app: ScriptedProviderHostApp,
  page: Page,
  density: "compact" | "comfortable",
): Promise<{
  owner: ScriptedProviderPage;
  binding: Binding;
  drainAndVerify(): Promise<void>;
}> {
  if (density !== "compact" && density !== "comfortable")
    throw new Error("Unknown provider error density");
  const owner = await ScriptedProviderPage.openWith(app, page, "markdown", async () => ({
    binding: await app.create("providerErrorTree"),
    beforeNavigate: async () => {
      if (density === "compact") {
        const response = await page.request.patch(`${app.origin}/api/settings`, {
          headers: app.mutationHeaders,
          data: { appearance: { density: "compact" } },
        });
        expect(response.status()).toBe(200);
        await response.dispose();
      }
    },
  }));
  return {
    owner,
    binding: owner.binding,
    drainAndVerify: () => app.providerErrorTreeDrain(owner.binding),
  };
}
export async function openMessageActions(
  app: ScriptedProviderHostApp,
  page: Page,
  scenario: MessageActionsScenario,
): Promise<{ owner: ScriptedProviderPage; binding: Binding }> {
  const owner = await ScriptedProviderPage.openWith(app, page, "markdown", async () => ({
    binding: await app.prepareMessageActions(scenario),
  }));
  return { owner, binding: owner.binding };
}
export async function openRoles(
  app: ScriptedProviderHostApp,
  page: Page,
  scenario: RuntimeScenario,
  settings: ScriptedBrowserSettings,
  pins: "none" | "current" | "both" = "both",
): Promise<Readonly<{ owner: ScriptedProviderPage; current: Binding; older: Binding }>> {
  if (pins !== "none" && pins !== "current" && pins !== "both")
    throw new Error("Unknown finite runtime pin setup");
  const owner = await ScriptedProviderPage.openWith(app, page, settings, async () => {
    const roles = await app.prepareRuntimeRoles(scenario);
    // none mirrors the old reset's initialized empty pins; never hide a duplicate tab in DOM.
    await seedSessionUiState(
      page,
      {
        pinnedSessions:
          pins === "none"
            ? []
            : [
                { id: roles.current.sessionId },
                ...(pins === "both" ? [{ id: roles.older.sessionId }] : []),
              ],
      },
      { ownedOrigin: app.origin, mutationHeaders: app.mutationHeaders },
    );
    return { binding: roles.current, older: roles.older };
  });
  if (!owner.older) throw new Error("Actual older role binding missing");
  return Object.freeze({ owner, current: owner.binding, older: owner.older });
}
