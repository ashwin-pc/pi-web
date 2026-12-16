import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { FileMessageAttachment } from "../../server/shared/attachments.js";
import {
  assertAttachmentDescriptor,
  attachmentBytes,
  attachmentPlans,
  isAttachmentScenario,
  type AttachmentFileIdentity,
  type AttachmentScenario,
} from "./scriptedProviderAttachments.js";
import { summaryReadMarkers } from "./scriptedProviderCompaction.js";
import type { ScriptedControl } from "./scriptedProviderControl.js";
import {
  defaultsBindingName,
  isSessionDefaultsScenario,
} from "./scriptedProviderSessionDefaults.js";
import { RoleName, roleNames, Scenario } from "./scriptedScenarioData.js";
export const nativeInputRefusalMarkers = Object.freeze([
  "native-input-refused-model",
  "native-input-refused-images",
  "native-input-refused-registry",
  "native-input-refused-cwd",
  "native-input-refused-source",
  "native-input-refused-streaming",
  "native-input-refused-busy",
  "native-input-refused-idle",
  "native-input-refused-owner",
  "native-input-refused-text",
  "native-input-refused-sequence",
  "native-input-refused-tools",
  "native-input-refused-name",
  "native-input-refused-startup",
  "native-input-refused-commands",
  "native-input-refused-loadout",
  "native-input-refused-file",
  "native-input-refused-exception",
] as const);
export type NativeInputRefusalMarker = (typeof nativeInputRefusalMarkers)[number];
export const markers = [
  ...nativeInputRefusalMarkers,
  ...summaryReadMarkers,
  "summary-controller-input",
  "summary-controller-complete",
  "summary-controller-error",
  "native-sdk-ended",
  "native-sdk-aborted",
  "reveal-continuation",
  "reveal-sdk-ended",
  "website-read-start",
  "website-read-admitted",
  "website-read-end",
  "website-write-start",
  "website-write-admitted",
  "website-write-end",
  "custom-hook-entered",
  "custom-hook-returned",
  "custom-sdk-aborted",
  "custom-model-aborted",
  "loaded",
  "input",
  "request",
  "prefix",
  "held",
  "thinking-prefix",
  "tool-partial",
  "tool-final",
  "tool-result",
  "context",
  "done",
  "error",
  "aborted",
  "refused",
  "sdk-tool-start",
  "sdk-tool-update",
  "sdk-tool-end",
  "read-admitted",
  "read-boundary",
  "session-start-entered",
  "startup-model-absent",
  "startup-model-expected",
  "startup-model-unexpected",
  "startup-tools-verified",
] as const;
export type Marker = (typeof markers)[number];
export type Gate = "model" | "tool" | "finish";
export interface Binding {
  readonly version: 1;
  readonly nonce: string;
  readonly sessionId: string;
  readonly scenario: Scenario;
  readonly name: string;
  readonly role?: RoleName;
}
export interface LoadedReceipt {
  readonly version: 1;
  readonly nonce: string;
  readonly sessionId: string;
  readonly provider: string;
  readonly model: string;
  readonly api: string;
  readonly extensionPath: string;
}
export interface StartupCommandReceipt {
  readonly version: 1;
  readonly nonce: string;
  readonly sessionId: string;
  readonly source: "session_start:getCommands";
  readonly available: boolean;
  readonly excludedBuiltinsAbsent: boolean;
}
export type AttemptOutcome = "started" | "done" | "error" | "aborted" | "refused";
export interface AttemptReceipt {
  readonly version: 1;
  readonly nonce: string;
  readonly attempt: number;
  readonly sessionId: string | null;
  readonly ownerSessionId?: string;
  readonly outcome: AttemptOutcome;
  readonly admitted: number | null;
}
export function attemptNumber(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > 64)
    throw new Error("Attempt receipt bound");
  return value;
}
export function gateKey(value: unknown): Gate {
  if (value !== "model" && value !== "tool" && value !== "finish")
    throw new Error("Unknown fixture gate");
  return value;
}
export const MAX_BYTES = 4096;
export const markerNames: readonly string[] = markers;
export function sessionKey(value: string): string {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value))
    throw new Error("Invalid actual session ID");
  return value;
}
export function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
export function expectedBindingName(
  control: Readonly<Pick<ScriptedControl, "sessionDefaultsRegistry">>,
  sessionId: string,
  scenario: Scenario,
  role?: RoleName,
): string {
  return isSessionDefaultsScenario(scenario)
    ? defaultsBindingName(control.sessionDefaultsRegistry(), sessionId, scenario)
    : isAttachmentScenario(scenario) && attachmentPlans[scenario].title
      ? "Current mock session"
      : role === undefined
        ? `Fixture ${scenario}`
        : roleNames[role];
}
export function ordinal(value: number): number {
  if (value !== 1 && value !== 2) throw new Error("Invalid request ordinal");
  return value;
}
export function checkSignal(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error("fixture aborted");
}
export function inspectOwnedAttachment(
  workspace: string,
  scenario: AttachmentScenario,
  file: FileMessageAttachment,
  expected?: AttachmentFileIdentity,
): AttachmentFileIdentity {
  assertAttachmentDescriptor(scenario, workspace, file);
  const bytes = readFileSync(file.path);
  if (!bytes.equals(attachmentBytes(scenario)))
    throw new Error("Uploaded attachment bytes differ from the actual test input");
  const snapshot = { size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  if (expected && (expected.size !== snapshot.size || expected.sha256 !== snapshot.sha256))
    throw new Error("Uploaded attachment contents changed");
  return snapshot;
}
