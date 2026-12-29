import { describe, expect, it } from "vitest";
import { fileExtension, fileKind, hasSource, isWithin, joinPath, parentPath, relativePath, shortAge } from "../src/files/fileKinds.js";

describe("files in the browser", () => {
  it("knows what can be previewed and what has a source", () => {
    expect(["a.PNG", "b.htm", "c.md", "d.mov", "e.opus", "f.pdf", "g.ts", "Makefile"].map(fileKind)).toEqual(["image", "html", "markdown", "video", "audio", "pdf", "file", "file"]);
    expect(["a.png", "a.svg", "c.md", "f.pdf", "Makefile"].map(hasSource)).toEqual([false, true, true, false, true]);
    expect(["a/b.tar.gz", ".bashrc", "Makefile"].map(fileExtension)).toEqual(["gz", "", ""]);
  });

  it("walks absolute and relative paths", () => {
    expect(["/a/b", "/a", "/", "a/b", "a"].map(parentPath)).toEqual(["/a", "/", "/", "a", ""]);
    expect([joinPath("/", "a"), joinPath("/a", "b"), joinPath("", "b")]).toEqual(["/a", "/a/b", "b"]);
    expect([isWithin("/a", "/a/b"), isWithin("/a", "/ab"), isWithin("/", "/ab"), isWithin("/a", "/a")]).toEqual([true, false, true, true]);
    expect([relativePath("/a", "/a/b/c"), relativePath("/a", "/x"), relativePath("/", "/x"), relativePath("/a", "/a")]).toEqual(["b/c", "/x", "x", "."]);
  });

  it("says how old something is in as few characters as possible", () => {
    const now = Date.parse("2026-06-10T12:00:00Z");
    expect(["2026-06-10T11:59:50Z", "2026-06-10T11:15:00Z", "2026-06-10T02:00:00Z", "2026-06-07T12:00:00Z", "nonsense", undefined].map((value) => shortAge(value, now))).toEqual(["now", "45m", "10h", "3d", "", ""]);
    expect(shortAge("2026-05-01T12:00:00Z", now)).toMatch(/May/);
  });
});
