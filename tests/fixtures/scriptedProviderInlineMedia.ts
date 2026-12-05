import { imageArtifactFiles } from "./scriptedProviderImageArtifact.js";
export type InlineArtifactKind = "markdown" | "image" | "video" | "audio";
export const inlineArtifactNames = Object.freeze({ markdown: "report.md", image: "e2e-test.png", video: "e2e-video-artifact.webm", audio: "e2e-audio-artifact.mp3" });
export function inlineArtifactLimit(kind: InlineArtifactKind): number {
  if (!Object.hasOwn(inlineArtifactNames, kind)) throw new Error("Unknown closed inline artifact kind");
  return kind === "image" ? 4 : 8;
}
/** Broad candidate detection is for refusal; acceptance remains exact, unencoded and queryless. */
export function inlineArtifactCandidate(pathname: string): boolean {
  try { return Object.values(inlineArtifactNames).some(name => decodeURIComponent(pathname).endsWith(`/${name}`)); }
  catch { return true; }
}
export function assertInlineArtifactRoute(origin: string, sessionId: string, kind: InlineArtifactKind, value: string, method: string): void {
  if (!Object.hasOwn(inlineArtifactNames, kind) || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(sessionId)
    || method !== "GET" || value !== `${new URL(origin).origin}/api/session-artifacts/${sessionId}/${inlineArtifactNames[kind]}`) throw new Error("Inline artifact exact owned GET route refused");
}
export function assertAudioDownloadBody(origin: string, sessionId: string, value: string, method: string, status: number, mime: string, bytes: Uint8Array): void {
  assertInlineArtifactRoute(origin, sessionId, "audio", value, method);
  if (status !== 200 || mime.split(";", 1)[0]?.trim().toLowerCase() !== "audio/mpeg") throw new Error("Native audio download source GET/MIME refused");
  assertAudioDownloadBytes(bytes);
}
export function assertAudioDownloadBytes(bytes: Uint8Array): void {
  const canonical = imageArtifactFiles().find(item => item.name === inlineArtifactNames.audio)!;
  if (!Buffer.from(bytes).equals(canonical.bytes)) throw new Error("Canonical three-byte audio download refused");
}
