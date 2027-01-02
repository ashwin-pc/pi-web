import type { IndexedAdapter } from './indexed.js';
import type { WebExtensionPorts } from './platform.js';
import type { SessionService, SessionServiceEvent } from '../session/dto.js';
import type { LocalSessionService } from '../session/service.js';
import type { WorkspaceExtensionTrust } from '../extensions/workspaceTrust.js';
import type { ArtifactMentions } from '../session/sessionArtifacts.js';
import type {
  HarnessCapabilitiesDto,
  BaseSessionStateDto,
  InteractionRequestDto,
  ModelsResultDto,
} from '../session/views.js';
import type { HarnessDescriptorDto } from '../session/native/dto.js';
import type { HarnessRegistry } from '../session/harnessRegistry.js';

/** Host-side integrations supplied by an owner, not host services given to it. */
export type WebFeatures = Pick<
  LocalSessionService,
  | 'sessionForId'
  | 'sessionForPath'
  | 'hasActiveWorkForPath'
  | 'hasActiveRetryForPath'
  | 'interactions'
  | 'respondInteraction'
  | 'acquireViewer'
  | 'connectViewer'
  | 'disconnectViewer'
  | 'viewerSession'
  | 'lifecycleSnapshot'
  | 'cwdForSession'
  | 'require'
  | 'projectState'
  | 'webUiEntries'
  | 'settingsSchemas'
  | 'settingsSchemaEntry'
  | 'notifySettingsChanged'
  | 'modelOptionTokens'
  | 'knownCwds'
  | 'responsePreviews'
  | 'workspaceTrustState'
  | 'extensionStatus'
  | 'reloadExtensions'
  | 'storeCapture'
  | 'deriveArtifactPreview'
  | 'connectArtifactPreview'
  | 'invokeContribution'
  | 'invokeHeaderAction'
  | 'invokeArtifactAction'
  | 'invokeGitTab'
  | 'invokePanel'
  | 'transcriptImage'
  | 'context'
  | 'tree'
  | 'navigate'
  | 'abortBranchSummary'
  | 'switchCwd'
  | 'dismissNotice'
  | 'executeShell'
  | 'executeCommand'
  | 'readSession'
  | 'sendAgentMessage'
  | 'retry'
  | 'abortCompaction'
> & { trust: WorkspaceExtensionTrust; ports?: WebExtensionPorts };

/** The router sees one contract, irrespective of where the ID was assigned. */
export interface Provider
  extends
    Omit<IndexedAdapter, 'webIdentity' | 'harness' | 'locate'>,
    Partial<
      Pick<SessionService, 'commands' | 'notices' | 'setModel' | 'respondInteraction' | 'rename' | 'delete'>
    > {
  readonly harness: HarnessDescriptorDto & { capabilities: HarnessCapabilitiesDto };
  readonly drafts?: Pick<
    HarnessRegistry,
    'isDraft' | 'configureDraft' | 'replaceDraft' | 'cancelPreparation' | 'prepareModels'
  >;
  readonly web?: WebFeatures;
  locate?(id: string, cwd?: string): Promise<{ cwd: string } | undefined>;
  view?(id: string): Promise<BaseSessionStateDto>;
  identity?(id: string): Promise<{ sessionId: string; sessionFile: string; cwd: string }>;
  runtime?(id: string): ReturnType<HarnessRegistry['runtime']>;
  settlementRuntime?(id: string): ReturnType<HarnessRegistry['settlementRuntime']>;
  create(previousId?: string, cwd?: string, deferred?: boolean): Promise<BaseSessionStateDto>;
  models?(id: string, options?: { refresh?: boolean; force?: boolean }): Promise<ModelsResultDto>;
  setModel?(
    id: string,
    provider: string,
    model: string,
    effort?: string,
    revision?: number,
  ): Promise<BaseSessionStateDto>;
  setApprovalMode?(id: string, revision: string, mode: string): Promise<BaseSessionStateDto>;
  interactions?(id: string): InteractionRequestDto[] | Promise<InteractionRequestDto[]>;
  subscribe?(listener: (event: SessionServiceEvent) => void): () => void;
  artifactMentions?(id: string, cwd: string): Promise<ArtifactMentions>;
}
