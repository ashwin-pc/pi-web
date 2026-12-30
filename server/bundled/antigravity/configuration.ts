import { jsonRoundTrip } from '../../session/native/dto.js';
import type { SessionSnapshotDto, ModelOperations } from '@ashwin-pc/pi-web/harnesses';
import { AcpError, object, text } from './protocol.js';
import type { AcpTransport } from './transport.js';
import { modelCatalog, type ModelCatalog } from './models.js';
import { thinkingConfig } from './thinking.js';
import { modeConfig } from './mode.js';

interface ConfigurationHost {
  readonly snapshot: SessionSnapshotDto;
  readonly harnessId: string;
  controlPending: boolean;
  controlCount(): number;
  live(): AcpTransport;
  stateEvent(): void;
  state(): SessionSnapshotDto;
}
/** Native model, thinking and approval-mode acknowledgments share one control gate. */
export class AntigravityConfiguration {
  constructor(private readonly host: ConfigurationHost) {}
  catalog: ModelCatalog = { models: [] };
  modelMutation: 'idle' | 'pending' | 'uncertain' = 'idle';
  readonly modelOperations: ModelOperations = {
    supportsSelection: () => this.host.snapshot.capabilities.models === true,
    mutationState: () => this.modelMutation,
    list: async () => {
      this.host.live();
      return {
        cwd: this.host.snapshot.cwd,
        current: this.host.snapshot.model,
        models: jsonRoundTrip(this.catalog.models),
        thinkingLevel: this.host.snapshot.thinkingLevel ?? '',
        thinkingLevels: this.host.snapshot.thinkingLevels ?? [],
      };
    },
    select: async (choice) => {
      const rpc = this.host.live();
      if (
        choice.kind !== 'native' ||
        !this.host.snapshot.capabilities.models ||
        !this.catalog.models.some((model) => model.id === choice.model)
      )
        throw new AcpError('Model is not in the advertised Antigravity catalog');
      if (
        this.host.snapshot.phase !== 'idle' ||
        this.host.snapshot.activeExecution ||
        this.modelMutation !== 'idle' ||
        this.host.controlPending
      )
        throw new AcpError('Antigravity model selection requires an idle session');
      const changeModel = choice.thinkingLevel === undefined || this.host.snapshot.model?.id !== choice.model;
      if (
        !changeModel &&
        choice.thinkingLevel !== undefined &&
        !this.host.snapshot.thinkingLevels?.includes(choice.thinkingLevel)
      )
        throw new AcpError('Thinking level is not in the advertised Antigravity thinking choices');
      this.modelMutation = 'pending';
      this.host.stateEvent();
      try {
        if (changeModel) {
          const request = rpc.request('session/set_config_option', {
            sessionId: this.host.snapshot.nativeSession.sessionId,
            configId: 'model',
            value: choice.model,
          });
          await request.sent;
          const result = object(await request.result);
          if (!result || !Array.isArray(result.configOptions))
            throw new AcpError('Invalid ACP model selection acknowledgment');
          this.applyConfig(result.configOptions);
          if (this.catalog.current?.id !== choice.model)
            throw new AcpError('Antigravity did not acknowledge the selected model');
          this.host.stateEvent();
        }
        if (
          choice.thinkingLevel !== undefined &&
          !this.host.snapshot.thinkingLevels?.includes(choice.thinkingLevel)
        )
          throw new AcpError('Selected model does not advertise the requested thinking level', -32602);
        if (choice.thinkingLevel !== undefined && choice.thinkingLevel !== this.host.snapshot.thinkingLevel) {
          const thinking = rpc.request('session/set_config_option', {
            sessionId: this.host.snapshot.nativeSession.sessionId,
            configId: 'thought_level',
            value: choice.thinkingLevel,
          });
          await thinking.sent;
          const ack = object(await thinking.result);
          if (!ack || !Array.isArray(ack.configOptions))
            throw new AcpError('Invalid ACP thinking acknowledgment');
          this.applyConfig(ack.configOptions);
          if (this.catalog.current?.id !== choice.model)
            throw new AcpError('Antigravity thinking acknowledgment changed the selected model');
          if (this.host.snapshot.thinkingLevel !== choice.thinkingLevel)
            throw new AcpError('Antigravity did not acknowledge the selected thinking level');
        }
        this.modelMutation = 'idle';
        delete this.host.snapshot.error;
        this.host.stateEvent();
        return this.host.state();
      } catch (error) {
        this.modelMutation =
          error instanceof AcpError && typeof error.code === 'number' ? 'idle' : 'uncertain';
        if (this.modelMutation === 'uncertain' && !rpc.closed)
          rpc.fail(new AcpError('Antigravity model update could not be reconciled'));
        this.host.stateEvent();
        throw error;
      }
    },
  };
  applyConfig(value: unknown): void {
    const catalog = modelCatalog(value, this.host.harnessId),
      thinking = thinkingConfig(value);
    const mode = modeConfig(value);
    this.host.snapshot.approvalMode = mode;
    if (mode)
      this.host.snapshot.nativeSettings = {
        ...this.host.snapshot.nativeSettings,
        mode: mode.current,
      };
    this.catalog = catalog;
    this.host.snapshot.capabilities.models = this.catalog.models.length > 0;
    this.host.snapshot.capabilities.thinkingLevel = thinking.levels.length > 0;
    this.host.snapshot.thinkingLevel = thinking.current;
    this.host.snapshot.thinkingLevels = thinking.levels;
    if (this.catalog.current) {
      this.catalog.current = {
        ...this.catalog.current,
        thinkingLevels: thinking.levels,
        reasoning: thinking.levels.length > 0,
      };
      this.catalog.models = this.catalog.models.map((model) =>
        model.id === this.catalog.current!.id ? this.catalog.current! : model,
      );
      this.host.snapshot.model = this.catalog.current;
    }
  }
  async setApprovalMode(mode: string): Promise<void> {
    const rpc = this.host.live(),
      prior = this.host.snapshot.approvalMode;
    if (
      this.host.snapshot.phase !== 'idle' ||
      this.host.snapshot.activeExecution ||
      this.modelMutation !== 'idle' ||
      this.host.controlPending ||
      this.host.controlCount() ||
      !prior?.choices.some((c) => c.id === mode)
    )
      throw new AcpError('An idle session and an advertised mode are required');
    if (mode === prior.current) return;
    const model = this.host.snapshot.model?.id,
      thinking = this.host.snapshot.thinkingLevel;
    this.host.controlPending = true;
    try {
      const request = rpc.request('session/set_config_option', {
        sessionId: this.host.snapshot.nativeSession.sessionId,
        configId: 'mode',
        value: mode,
      });
      await request.sent;
      const result = object(await request.result);
      if (modeConfig(result?.configOptions)?.current !== mode)
        throw new AcpError('Antigravity did not acknowledge the mode');
      this.applyConfig(result!.configOptions);
      if (this.host.snapshot.model?.id !== model || this.host.snapshot.thinkingLevel !== thinking)
        throw new AcpError('Antigravity mode update changed other settings');
      this.host.stateEvent();
    } catch (error) {
      if (
        !(
          error instanceof AcpError &&
          typeof error.code === 'number' &&
          this.host.snapshot.approvalMode?.current === prior.current
        ) &&
        !rpc.closed
      )
        rpc.fail(new AcpError('Antigravity mode update could not be verified'));
      throw error;
    } finally {
      this.host.controlPending = false;
    }
  }
  applyStartupModes(value: unknown): void {
    if (value !== undefined) {
      const modes = object(value);
      if (!modes || !Array.isArray(modes.availableModes)) throw new AcpError('Invalid ACP modes');
      const current = text(modes.currentModeId, 'current mode', 512);
      if (
        !modes.availableModes.some((v) => object(v)?.id === current) ||
        (this.host.snapshot.approvalMode &&
          (this.host.snapshot.approvalMode.current !== current ||
            this.host.snapshot.approvalMode.choices.some(
              (c) => !(modes.availableModes as unknown[]).some((v) => object(v)?.id === c.id),
            )))
      )
        throw new AcpError('Invalid ACP current mode');
      this.host.snapshot.nativeSettings = { mode: current };
    }
  }
}
