import { describe, expect, it, vi } from "vitest";
import commandBarExtension, { COMMAND_BAR_KEY } from "../examples/pi-web-extensions/command-bar.js";
import { createWebUiBridge } from "../server/extensions/webUi.js";

function start(web: unknown) {
  const handlers = new Map<string, Function>();
  commandBarExtension({ on: (event: string, handler: Function) => handlers.set(event, handler) } as any);
  return handlers.get("session_start")!({}, { ui: { web } });
}

describe("command bar example extension", () => {
  it("puts a search box that opens the palette in the centre of the title bar", async () => {
    let ui: any;
    const bridge = createWebUiBridge({
      emit: () => undefined, clientCount: () => 1, withWorkLease: (_session: any, _label: string, operation: () => Promise<any>) => operation(),
      createNewSession: async () => ({}), sessionCwd: () => process.cwd(), state: () => ({}),
    } as any);
    const session = {
      sessionId: "session", sessionFile: "/tmp/session.jsonl", agent: { waitForIdle: async () => undefined },
      bindExtensions: async (options: any) => { ui = options.uiContext; },
    };
    await bridge.bind(session);
    start(ui.web);
    expect(bridge.entries(session).webContributions).toContainEqual({
      version: 1, key: COMMAND_BAR_KEY, slot: "title-bar", kind: "static", title: "Search actions and sessions",
      view: { text: "Search actions and sessions", tone: "neutral", type: "search" }, region: "center", priority: 0,
      effect: { type: "open-command-palette" }, invokes: false,
    });
  });

  it("registers nothing on a host without the title bar slot or the palette effect", () => {
    for (const capabilities of [
      { slots: ["footer"], effects: ["open-command-palette"] },
      { slots: ["title-bar"], effects: ["open-panel"] },
      undefined,
    ]) {
      const web = { capabilities, contribute: vi.fn() };
      start(capabilities ? web : undefined);
      expect(web.contribute).not.toHaveBeenCalled();
    }
  });
});
