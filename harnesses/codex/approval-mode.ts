import type { ApprovalModeDto } from '@ashwin-pc/pi-web/harnesses';

export const approvalChoices: ApprovalModeDto['choices'] = [
  {
    id: 'untrusted',
    label: 'Untrusted',
    description:
      'Ask for approval of commands not considered trusted by Codex. Native sandbox and reviewer remain unchanged.',
  },
  {
    id: 'on-request',
    label: 'On request',
    description: 'Codex decides when to request approval. Native sandbox and reviewer remain unchanged.',
  },
  {
    id: 'never',
    label: 'Never ask',
    description:
      'Do not request approval; operations needing approval may fail. Does not grant unrestricted access or change the sandbox or reviewer.',
  },
];
export function approvalMode(settings: Record<string, unknown>, pending?: string): ApprovalModeDto {
  const policy = settings.approvalPolicy;
  const sandbox = settings.sandboxPolicy ?? settings.sandbox;
  return {
    ...(typeof policy === 'string'
      ? { current: policy }
      : policy && typeof policy === 'object'
        ? { current: `granular: ${JSON.stringify(policy)}` }
        : {}),
    ...(pending ? { pending } : {}),
    choices: approvalChoices.map((choice) => ({ ...choice })),
    timing: 'next-turn',
    ...(sandbox !== undefined
      ? { sandbox: typeof sandbox === 'string' ? sandbox : JSON.stringify(sandbox) }
      : {}),
    ...(typeof settings.approvalsReviewer === 'string' ? { reviewer: settings.approvalsReviewer } : {}),
  };
}
