import { afterEach, describe, expect, it } from "vitest";
import { artifactMatches, normalizeArtifactFilter } from "../server/shared/artifactMatching.js";
import { matchingArtifactPreview, setArtifactPreviews } from "../src/extensions/artifactPreviews.js";
import { createWebUiBridge } from "../server/extensions/webUi.js";

async function setup() {
  let ui: any;
  const bridge = createWebUiBridge({ emit: () => {}, clientCount: () => 1,
    withWorkLease: (_session: any, _label: string, operation: () => Promise<any>) => operation(),
    createNewSession: async () => ({}), sessionCwd: () => process.cwd(), state: () => ({}) } as any);
  const session = { sessionId: "matching", sessionFile: "/tmp/matching.jsonl", agent: { waitForIdle: async () => {} }, bindExtensions: async (options: any) => { ui = options.uiContext; } };
  await bridge.bind(session);
  return { bridge, session, ui, descriptors: () => bridge.entries(session).webContributions };
}
const context = (name: string) => ({ name, path: `/api/session-artifacts/matching/${name}`, kind: "file" });
afterEach(() => setArtifactPreviews([]));

describe("canonical artifact filters", () => {
  it("preserves compound suffixes and normalizes identically for rendering and invocation", async () => {
    const { bridge, session, ui, descriptors } = await setup();
    // Assembly first also proves it cannot hijack a later STL renderer.
    for (const [key, extension] of [["assembly", " .ASSEMBLY.JSON "], ["stl", ".stl"]]) {
      ui.web.contribute(key, { slot: "artifact-preview", kind: "rendered", match: { kinds: ["file"], extensions: [extension] }, render: () => ({ html: `<p>${key}</p>` }) });
    }
    expect(descriptors()[0].match).toEqual({ kinds: ["file"], extensions: [".assembly.json"] });
    setArtifactPreviews(JSON.parse(JSON.stringify(descriptors())));
    for (const [name, key] of [["MODEL.ASSEMBLY.JSON", "assembly"], ["model.stl", "stl"], ["project.3mf", undefined], ["bundle.zip", undefined]]) {
      expect(matchingArtifactPreview(name!, "file")?.key).toBe(key);
      if (key) await expect(bridge.invokeContribution(session, { slot: "artifact-preview", key, event: { context: context(name!) } })).resolves.toMatchObject({ html: `<p>${key}</p>` });
      else await expect(bridge.invokeContribution(session, { slot: "artifact-preview", key: "assembly", event: { context: context(name!) } })).rejects.toThrow("Artifact preview does not match this artifact");
    }
  });

  it.each([[], ["assembly.json"], [".bad/extension"], [".bad..suffix"], [42], " .stl ", null])("fails closed for invalid or empty restrictions: %j", async extensions => {
    const { bridge, session, ui, descriptors } = await setup();
    ui.web.contribute("invalid", { slot: "artifact-preview", kind: "rendered", match: { extensions }, render: () => ({ html: "<p>invalid</p>" }) });
    expect(descriptors()).toEqual([]);
    setArtifactPreviews([{ key: "invalid", match: { extensions } }]);
    expect(matchingArtifactPreview("model.stl", "file")).toBeUndefined();
    await expect(bridge.invokeContribution(session, { slot: "artifact-preview", key: "invalid", event: { context: context("model.stl") } })).rejects.toThrow("does not match");
  });

  it("keeps unspecified filters unrestricted, while invalid kinds fail closed", async () => {
    expect(artifactMatches({}, context("bundle.zip"))).toBe(true);
    expect(artifactMatches({ kinds: [] }, context("bundle.zip"))).toBe(false);
    expect(artifactMatches({ kinds: ["invalid"] }, context("bundle.zip"))).toBe(false);
    expect(normalizeArtifactFilter({ extensions: [".STL", 42, ".stl"] })).toEqual({ kinds: undefined, extensions: [".stl"] });
    const { bridge, session, ui, descriptors } = await setup();
    ui.web.setArtifactPreview("wildcard", { title: "All files", render: () => ({ html: "<p>any</p>" }) });
    setArtifactPreviews(JSON.parse(JSON.stringify(descriptors())));
    expect(matchingArtifactPreview("bundle.zip", "file")?.key).toBe("wildcard");
    await expect(bridge.invokeContribution(session, { slot: "artifact-preview", key: "wildcard", event: { context: context("bundle.zip") } })).resolves.toMatchObject({ html: "<p>any</p>" });
  });

  it("uses the same restrictions for artifact actions", async () => {
    const { bridge, session, ui, descriptors } = await setup();
    ui.web.setArtifactAction("assembly", { title: "Assembly", extensions: [".ASSEMBLY.JSON"], invoke: () => ({ message: "ok" }) });
    expect(descriptors()[0].match).toEqual({ extensions: [".assembly.json"], kinds: undefined });
    await expect(bridge.invokeContribution(session, { slot: "artifact-action", key: "assembly", event: { context: context("model.assembly.json") } })).resolves.toMatchObject({ message: "ok" });
    await expect(bridge.invokeContribution(session, { slot: "artifact-action", key: "assembly", event: { context: context("bundle.zip") } })).rejects.toThrow("does not match");
  });
});
