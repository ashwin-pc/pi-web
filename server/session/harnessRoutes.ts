import type { IncomingMessage, ServerResponse } from 'node:http';
import type { BaseSessionStateDto, InteractionResponseDto } from './dto.js';
import type { DecoratedSessionState } from './hostEvents.js';
import type { HarnessSessionService } from './harnessService.js';
import { SessionServiceError } from './errors.js';

interface HarnessRoutes {
  sessionService: HarnessSessionService;
  readBody(req: IncomingMessage): Promise<unknown>;
  sendJson(res: ServerResponse, status: number, value: unknown): void;
  resolveSessionId(value: unknown): string;
  decorateServiceState(base: BaseSessionStateDto): Promise<DecoratedSessionState>;
  broadcast(value: unknown): void;
  noteViewerLeaseFromRequest(req: IncomingMessage, target: { sessionId: string }): void;
  transferCurrentTabUiState(previous: string, id: string, title: string, cwd: string): Promise<unknown>;
}

/** Called only after the normal API authentication and mutation gates. */
export async function handleHarnessRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: HarnessRoutes,
) {
  const { sessionService: service, sendJson, resolveSessionId } = deps;
  const reply = (status: number, value: unknown) => {
    sendJson(res, status, value);
    return true;
  };
  if (req.method === 'GET') {
    if (url.pathname === '/api/harnesses') return reply(200, { ok: true, ...service.catalog() });
    if (url.pathname === '/api/interactions') {
      const id = resolveSessionId(url.searchParams.get('sessionId'));
      return reply(200, { ok: true, interactions: await service.interactions(id) });
    }
  }
  if (req.method !== 'POST') return false;
  const read = async () => (await deps.readBody(req)) as Record<string, unknown>;
  const publish = async (base: BaseSessionStateDto) => {
    const state = await deps.decorateServiceState(base);
    deps.broadcast({ type: 'state_changed', ...state });
    return reply(200, { ok: true, ...state });
  };
  switch (url.pathname) {
    case '/api/interactions/respond': {
      const body = await read();
      if (
        typeof body?.id !== 'string' ||
        !body.id ||
        body.id.length > 512 ||
        (body.sessionId !== undefined &&
          (typeof body.sessionId !== 'string' || !body.sessionId || body.sessionId.length > 512))
      ) {
        return reply(400, { ok: false, error: 'Invalid interaction identity' });
      }
      if (!(await service.respondInteraction(body as unknown as InteractionResponseDto))) {
        return reply(404, { ok: false, error: 'Interaction request not found' });
      }
      return reply(200, { ok: true });
    }
    case '/api/session/approval-mode': {
      const body = await read();
      if (
        !body ||
        typeof body.sessionId !== 'string' ||
        !body.sessionId.trim() ||
        typeof body.revision !== 'string' ||
        !body.revision ||
        body.revision.length > 128 ||
        typeof body.mode !== 'string' ||
        !body.mode ||
        body.mode.length > 128 ||
        Object.keys(body).some((k) => !['sessionId', 'revision', 'mode'].includes(k))
      ) {
        throw new SessionServiceError(
          'A session, current revision and advertised approval mode are required',
          400,
        );
      }
      return publish(await service.setApprovalMode(body.sessionId, body.revision, body.mode));
    }
    case '/api/session/prepare-models': {
      const body = await read();
      if (
        !Number.isSafeInteger(body?.creationRevision) ||
        Number(body.creationRevision) < 0 ||
        (body.cancel !== undefined && typeof body.cancel !== 'boolean')
      ) {
        throw new SessionServiceError('A current draft revision is required', 400);
      }
      return publish(
        await service.prepareModels(
          resolveSessionId(body.sessionId),
          Number(body.creationRevision),
          body.cancel === true,
        ),
      );
    }
    case '/api/session/selection': {
      const body = await read();
      if (
        typeof body?.harnessId !== 'string' ||
        !body.harnessId ||
        typeof body.cwd !== 'string' ||
        !body.cwd
      ) {
        throw new SessionServiceError('harnessId and cwd are required', 400);
      }
      const source = resolveSessionId(body.sessionId);
      const revision = typeof body.creationRevision === 'number' ? body.creationRevision : undefined;
      const state = await deps.decorateServiceState(
        await service.configureEmpty(source, body.harnessId, body.cwd, revision),
      );
      deps.noteViewerLeaseFromRequest(req, await service.identity(state.sessionId));
      let sessionUiState: unknown;
      if (state.sessionId !== source) {
        // The owner is already created. Metadata failure cannot conceal its ID.
        try {
          sessionUiState = await deps.transferCurrentTabUiState(
            source,
            state.sessionId,
            state.sessionTitle,
            state.cwd,
          );
        } catch {
          /* best effort */
        }
      }
      return reply(200, { ok: true, ...state, ...(sessionUiState ? { sessionUiState } : {}) });
    }
    default:
      return false;
  }
}
