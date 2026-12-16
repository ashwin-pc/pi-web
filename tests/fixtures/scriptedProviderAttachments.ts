import {
  attachmentFence,
  serializeAttachmentMarkup,
  type FileMessageAttachment,
} from "../../server/shared/attachments.js";

export const attachmentPlans = {
  attachmentApiInvalidPng: {
    input: "describe this",
    name: "tiny.png",
    mime: "image/png",
    requests: 1,
    title: false,
  },
} as const;
export type AttachmentScenario = keyof typeof attachmentPlans;
export function isAttachmentScenario(value: unknown): value is AttachmentScenario {
  return value === "attachmentApiInvalidPng";
}
export function attachmentBytes(_scenario: AttachmentScenario): Buffer {
  return Buffer.from("png"); // Deliberately invalid image bytes; this is a file-pointer test.
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function assertAttachmentDescriptor(
  scenario: AttachmentScenario,
  workspace: string,
  value: unknown,
): asserts value is FileMessageAttachment {
  if (!isAttachmentScenario(scenario) || !object(value))
    throw new Error("Invalid attachment descriptor");
  const plan = attachmentPlans[scenario];
  if (
    value.type !== "file" ||
    typeof value.id !== "string" ||
    !/^[a-f0-9-]{36}$/i.test(value.id) ||
    value.name !== plan.name ||
    value.mediaType !== plan.mime ||
    value.bytes !== attachmentBytes(scenario).length ||
    value.path !== `${workspace}/.pi/web/attachments/${value.id}/${plan.name}` ||
    value.contentUrl !== `/api/attachments/${value.id}/${plan.name}` ||
    ["data", "dataUrl", "base64", "content"].some((key) => Object.hasOwn(value, key))
  )
    throw new Error("Attachment metadata or privacy mismatch");
}
export function attachmentInput(scenario: AttachmentScenario, file: FileMessageAttachment): string {
  return serializeAttachmentMarkup(attachmentPlans[scenario].input, [file]);
}
export function parseAttachmentInput(
  scenario: AttachmentScenario,
  workspace: string,
  text: string,
): FileMessageAttachment {
  const prefix = `${attachmentPlans[scenario].input}\n\n${attachmentFence}\n`;
  if (!text.startsWith(prefix) || !text.endsWith("\n~~~"))
    throw new Error("Wrong attachment input");
  const parsed: unknown = JSON.parse(text.slice(prefix.length, -4));
  if (
    !object(parsed) ||
    parsed.version !== 2 ||
    !Array.isArray(parsed.attachments) ||
    parsed.attachments.length !== 1 ||
    !object(parsed.attachments[0])
  )
    throw new Error("Wrong attachment envelope");
  const stored = parsed.attachments[0];
  if (
    ["data", "dataUrl", "base64", "content", "contentUrl"].some((key) => Object.hasOwn(stored, key))
  )
    throw new Error("Inline attachment data or browser URL entered SDK input");
  const file = {
    ...stored,
    contentUrl: `/api/attachments/${String(stored.id)}/${String(stored.name)}`,
  };
  assertAttachmentDescriptor(scenario, workspace, file);
  if (text !== attachmentInput(scenario, file)) throw new Error("Noncanonical attachment input");
  return file;
}
export interface AttachmentFileIdentity {
  readonly size: number;
  readonly sha256: string;
}
export interface AttachmentInputReceipt {
  readonly version: 1;
  readonly nonce: string;
  readonly sessionId: string;
  readonly request: number;
  readonly text: string;
  readonly mode: "idle";
  readonly file: FileMessageAttachment;
  readonly physical: AttachmentFileIdentity;
}
