import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { loadHarnesses } from "../server/harnesses/load.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();

async function text(path: string) {
  return readFile(join(root, path), "utf-8");
}

describe("agent context organization", () => {
  it("packages harness-neutral instructions for artifacts, references and rich replies", async () => {
    const context = await text("contexts/web-ui.md");

    expect(context).toContain("pi-web UI context");
    expect(context).not.toContain("the pi coding agent");
    expect(context).not.toContain("call `read`");
    for (const marker of ["/?sessionId=", "&entryId=", "html-preview", "Mermaid", "sandboxed opaque origin", "localStorage", "sessionStorage"]) {
      expect(context).toContain(marker);
    }
    expect(context).toContain(".pi/web/artifacts/");
    expect(context).toContain("/api/artifacts/<path>/<filename>");
    expect(context).toContain("Markdown image syntax");
    expect(context).toContain("pi-web-attachments-v2");
    expect(context).toContain("Reference attachments are pointers rather than embedded content");
    expect(context).toContain("`gh issue view`");
  });

  it("keeps pi-web project instructions in AGENTS.md", async () => {
    const agents = await text("AGENTS.md");

    expect(agents).toContain("pi-web instructions");
    expect(agents).toContain("npm run typecheck");
    expect(agents).toContain("npm run build");
    expect(agents).toContain("POST /api/restart");
  });

  it("does not keep stale or project-specific context files in the global web context path", () => {
    expect(existsSync(join(root, "pi-web-agent-context.md"))).toBe(false);
    expect(existsSync(join(root, "contexts/pi-web-development.md"))).toBe(false);
  });

  it("gives both driver kinds the same packaged guidance at registration, never workspace instructions", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "web-guidance-"));
    try {
      await mkdir(join(cwd, "contexts"));
      await writeFile(join(cwd, "contexts/web-ui.md"), "Untrusted workspace file");
      await writeFile(join(cwd, "AGENTS.md"), "Project rules");
      const paths = await Promise.all(["host", "provider"].map(async (kind) => {
        const path = join(cwd, `${kind}.mjs`);
        await writeFile(path, `import { writeFileSync } from 'node:fs';
          export default host => {
            if (!Object.isFrozen(host)) throw Error('mutable host');
            writeFileSync(new URL('./${kind}.json', import.meta.url), JSON.stringify({ guidance: host.guidance }));
            const unexpected = () => { throw Error('unexpected provider call'); };
            const id = 'fixture-${kind}';
            return host.sessions(Object.freeze({ webIdentity: '${kind}',
              harness: { id, name: id, capabilities: { harness: id }, enabled: true, available: true },
              create: unexpected, open: unexpected, list: unexpected, start: unexpected, locate: unexpected,
              state: unexpected, messages: unexpected, abort: unexpected, prompt: unexpected,
            }));
          }`);
        return path;
      }));
      await loadHarnesses({
        appDir: cwd, agentDir: cwd, globalCwd: () => cwd, clientCount: () => 0,
        bindingsFile: join(cwd, "bindings.json"),
        sessionConfig: { defaultsFor: async () => ({}), finalizeCreatedSession: async () => {} },
      }, { PI_WEB_HARNESSES: JSON.stringify(paths) });
      const expected = [
        await text("contexts/web-ui.md"),
        "pi-web extension documentation (read when asked to build pi-web extensions or browser UI):",
        `- API + slots: ${join(root, "docs/pi-web-extensions.md")}`,
        `- Examples: ${join(root, "examples/pi-web-extensions")} (notepad.ts shows the current contribute() API)`,
      ].join("\n");
      for (const kind of ["host", "provider"]) {
        expect(JSON.parse(await readFile(join(cwd, `${kind}.json`), "utf8"))).toEqual({ guidance: expected });
      }
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("teaches the canonical contribution API throughout the first-party UI examples", async () => {
    const uiExamples = ["git-footer.ts", "recap.ts", "suggested-reply.ts", "explain-command.ts", "artifact-reference.ts", "github-repo-panel.ts", "notepad.ts", "command-bar.ts"];
    for (const filename of uiExamples) {
      const example = await text(`examples/pi-web-extensions/${filename}`);
      expect(example).toContain(".contribute(");
      expect(example).not.toMatch(/\.set(?:Footer|HeaderAction|ArtifactAction|GitTab|Panel|FabAction)\(/);
    }
  });
});
