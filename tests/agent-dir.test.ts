import { expect, it } from "vitest";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveAgentDir } from "../src/webHome.js";
it("preserves Pi agent directory path conventions without loading the SDK", () => {
  expect(resolveAgentDir({})).toBe(join(homedir(), ".pi", "agent"));
  for (const [input, expected] of [["~", homedir()], ["~/profile", join(homedir(), "profile")], ["relative", "relative"], ["/tmp/profile", "/tmp/profile"], [pathToFileURL("/tmp/profile").href, "/tmp/profile"]]) {
    expect(resolveAgentDir({ PI_CODING_AGENT_DIR: input })).toBe(expected);
  }
});
