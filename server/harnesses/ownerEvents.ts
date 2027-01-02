import type { SessionServiceEvent } from '../session/dto.js';
import type { Provider } from './provider.js';
import type { Ownership } from './ownership.js';

function subject(event: SessionServiceEvent) {
  switch (event.type) {
    case 'wire': {
      const body = event.value;
      if (body && typeof body === 'object' && !Array.isArray(body)) return body.sessionId;
      return;
    }
    case 'interaction':
      return event.request.sessionId;
    case 'state':
      return event.state.sessionId;
    default:
      return event.sessionId;
  }
}

/** A subscription is not an ownership claim. Keep synchronous delivery for a
 * single live web index; otherwise verify against all indexes, in event order.
 * An unreadable or conflicting index must never broadcast another owner's row. */
export function subscribeOwner(
  source: Provider,
  owners: Ownership,
  listener: (event: SessionServiceEvent) => void,
) {
  if (!source.subscribe || !source.harness.enabled || !source.harness.available) return;
  let active = true;
  let delivery = Promise.resolve();
  const unsubscribe = source.subscribe((event) => {
    if (!active || !source.harness.enabled || !source.harness.available) return;
    const id = subject(event);
    if (typeof id !== 'string' || !id) {
      // Extension settings describe the entire web runtime, not one session.
      if (
        source.web &&
        event.type === 'wire' &&
        event.value &&
        typeof event.value === 'object' &&
        !Array.isArray(event.value) &&
        event.value.type === 'web_settings_schemas_changed'
      )
        listener(event);
      return;
    }
    if (owners.reserved(id)) return;
    if (source.web && owners.indexed.length === 1) {
      // Shutdown is emitted immediately after removing the live object.
      if (event.type === 'shutdown' || source.web.sessionForId(id)) listener(event);
      return;
    }
    delivery = delivery
      .then(async () => {
        if (!active || owners.reserved(id)) return;
        const claim = await owners.find(id);
        if (active && claim?.owner === source && !owners.reserved(id)) listener(event);
      })
      .catch(() => {
        /* No positive claim or the observer has gone away. */
      });
  });
  return () => {
    active = false;
    unsubscribe();
  };
}
