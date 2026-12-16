import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const imageBytes = readFileSync(new URL("./showcase-artifact.jpg", import.meta.url));
export interface ImageArtifactOwnership {
  readonly path: string;
}

export function inspectImageArtifacts(
  workspace: string,
  expected?: ImageArtifactOwnership,
  _profile = "visual",
): ImageArtifactOwnership {
  const path = join(workspace, ".pi/web/artifacts/e2e-test.jpg");
  if (expected && expected.path !== path)
    throw new Error("Image belongs to another test workspace");
  if (!readFileSync(path).equals(imageBytes)) throw new Error("Image artifact bytes changed");
  return { path };
}

export function prepareImageArtifacts(
  workspace: string,
  profile = "visual",
): ImageArtifactOwnership {
  const directory = join(workspace, ".pi/web/artifacts");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "e2e-test.jpg"), imageBytes);
  return inspectImageArtifacts(workspace, undefined, profile);
}

/** Ignore additive SDK metadata; check only the history fields used here. */
export function assertImageArtifactSystem(value: unknown): void {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected SDK system message");
  const raw = value as Record<string, unknown>;
  if (raw.role !== "system" || typeof raw.timestamp !== "number" || !Number.isFinite(raw.timestamp))
    throw new Error("Invalid SDK system message timestamp");
  if (
    typeof raw.content !== "string" &&
    (!Array.isArray(raw.content) ||
      raw.content.some(
        (part) =>
          !part ||
          typeof part !== "object" ||
          part.type !== "text" ||
          typeof part.text !== "string",
      ))
  )
    throw new Error("Invalid SDK system message content");
}
