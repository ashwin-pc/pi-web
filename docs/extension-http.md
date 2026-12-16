# Scoped HTTP access for server-side extensions

Trusted pi-web extensions can use the existing HTTP API without a browser cookie,
or a user-created integration token. Core issues short-lived,
in-memory credentials and enforces their scope in the normal authentication gate.
There is no HTTP endpoint for issuing these credentials and no implicit localhost
trust exemption.

## Using the client

The factory lives on the existing server-side `ctx.ui.web` bridge; its historical
`ui` namespace does **not** mean it is available to browser JavaScript. Detect the
optional facility when supporting older pi-web releases.

```ts
import type { PiWebExtensionAPI, PiWebHttpClient } from "@ashwin-pc/pi-web/extensions";

export default function example(pi: PiWebExtensionAPI) {
  let client: PiWebHttpClient | undefined;
  pi.on("session_start", (_event, ctx) => {
    if (!ctx.ui.web.createApiClient) throw new Error("Update pi-web for scoped HTTP access");
    client = ctx.ui.web.createApiClient({
      name: "example.workers",
      scopes: ["sessions.create", "sessions.read", "sessions.write"],
    });
  });
  pi.registerCommand("worker", {
    handler: async () => {
      if (!client) throw new Error("Extension runtime has not started");
      const response = await client.request("POST", "/api/sessions/new", { body: {} });
      if (!response.ok) throw new Error(`Create failed (${response.status})`);
      const { sessionId } = await response.json();
      await client.request("POST", "/api/prompt", {
        body: { sessionId, message: "Inspect this workspace" },
      });
    },
  });
  pi.on("session_shutdown", () => { client?.dispose(); client = undefined; });
}
```

The client accepts `GET`/`POST`, a relative `/api/` path, an optional JSON `body`,
and an optional abort `signal`. It returns a normal `Response`; HTTP errors are
not silently retried. Missing `sessionId` defaults to the calling **agent** session,
not the active browser tab. No caller-supplied Authorization, Cookie, arbitrary
URL, or redirect is accepted. The transport connects to this child application's
loopback HTTP listener, not the public supervisor/proxy. Loopback or wildcard
binding is required (the default is supported; IPv6 loopback is also supported).

The address and actual port come from the listening socket (including `localhost`
resolving to IPv6 and IPv4/IPv6 wildcard binds). Clients may be created before
listening; requests made before listening fail explicitly and can be retried after
startup. Non-loopback, non-wildcard listeners are unsupported.

The verifier also requires a loopback socket peer (IPv4, IPv6 or IPv4-mapped IPv6),
without trusting `Forwarded` or `X-Forwarded-For`. This is defense in depth, not
proof of the original caller: a reverse proxy connecting over loopback presents a
loopback peer even for remote users. Do not forward `PiWebExtension` credentials
through public proxies; credentials remain the authentication boundary.

For least-privilege work on the owning session, omit create/delete and `sessionIds`:

```ts
const client = ctx.ui.web.createApiClient!({
  name: "example.local-helper",
  scopes: ["sessions.read", "sessions.write"],
});
await client.request("GET", "/api/messages");
await client.request("POST", "/api/session/name", { body: { name: "Reviewed" } });
```

## Scope and target policy

| Scope | Exact permitted HTTP operations |
| --- | --- |
| `sessions.read` | GET `/api/state`, `/api/messages`, `/api/messages/image`, `/api/session/reference`, `/api/models` |
| `sessions.create` | POST `/api/new-chat`, `/api/sessions/new` |
| `sessions.write` | POST `/api/prompt`, `/api/abort`, `/api/session/name`, `/api/model`, `/api/session-ui-state/read` |
| `sessions.delete` | POST `/api/sessions/delete` |
| `sessions.message` | POST `/api/session/message` (fixed attributed agent text, not arbitrary custom-message injection) |

All other route/method combinations are denied, including auth management,
bootstrap/logout, API-token minting, settings mutation, restart, mock endpoints,
artifacts and WebSocket ticket issuance. This first version is an intentionally
small route catalogue; new API families need explicit core policy and tests.

By default, targets are the calling agent session plus sessions created by this
client. A successful creation adds its id on the **server**, not on the strength of
a caller-provided lineage claim. `sessionIds: [id, ...]` adds explicit targets;
`sessionIds: "all"` requests instance-wide session operations. Orchestration uses
`all` because its tools deliberately operate on user-selected sessions and restored
workers as well as newly spawned children. Neither route scope nor target scope is
inferred from UI focus. Both are checked server-side even for a copied credential.
GET routes accept a single `sessionId`. The reference route additionally
accepts one `entryId` for an exact entry, or one `tail` (a whole number from 1
to 200) for the last entries of the session; `/api/messages/image` requires one bounded `imageId`;
`/api/messages` permits the optional `images=inline` compatibility selector or
`scope=branch` for uncompacted live lineage.
Unknown or duplicate selectors are rejected. POST routes accept no query
parameters. Browser viewer identity headers are rejected, and extension requests
never acquire or move browser viewer leases (including body `clientId`).

Target restrictions are **not filesystem restrictions**: `sessions.create` accepts
an arbitrary existing, accessible `cwd`, not just the owning session's workspace.
Combining create and write allows starting a session there and executing prompts
with its normal agent/tool authority. This deliberately preserves cross-worktree
orchestration; use only trusted extensions and tasks.

Installed extensions already execute trusted local code. They may request any
of this finite catalogue; there is not a new administrator consent screen or
per-package allowlist. The caller-provided `name` is a diagnostic label, **not
verified package provenance**. Access logs include the core-bound parent agent
session and this label, never the credential. Scopes limit the supported API and
credential blast radius; they do not sandbox malicious in-process extensions,
prevent prompt-driven code execution, or introduce multi-user resource ownership.

## Admission, interruption, and live branch reads

These generic, opt-in contracts do not implement an extension's task or delivery
policy. Older hosts may not support them; HTTP **202** is not an acknowledgement
of admission, consumption, or persistence.

### Prompt admission

`POST /api/prompt` remains asynchronous (**202**) by default. With
`waitFor: "admission"`, **200** returns
`{ ok: true, sessionId, admission: "confirmed" }` only after the SDK
reports how it dispatched the prompt (`started`, `queued` or `handled`). A
prompt that was stopped while it was being prepared is still `confirmed`: it
stays in the transcript as a stopped turn. An SDK error before any dispatch
report fails the request.
When admission cannot be proven (including an SDK-deferred call returning without
its callback), **202** returns `{ ok: true, sessionId, admission: "unknown" }`.
This is a non-error, not proof of rejection: retain
tracking and do not resend automatically. A transport error or timeout after
submission also does not prove non-admission. Confirmation does not mean the
prompt was consumed, saved, or completed; streaming prompts may be queued.
Core neither adds task markers nor parses commands for the caller.

### Optional prompt presentation

An authenticated extension client with `sessions.write` may add a browser-only
brief to an ordinary prompt, including later prompts in an existing session.
Browsers and ordinary API tokens cannot submit it (**403**). Sender identity is
derived from the authenticated extension client, never JSON or editable session
origin metadata.

```ts
presentation: {
  label: "Assigned task", // nonempty, at most 80 characters
  body: "Run the isolated tests and report the results", // literal prompt excerpt
}
```

Only `label` and `body` are accepted. `body` must be nonblank, at most 100,000
characters, and a literal substring of the actual submitted text **after attachment
serialization**. An unrelated excerpt, caller-supplied preview, ID or source field
is rejected with **400 before SDK dispatch**. The server derives the preview by
collapsing whitespace in that excerpt and taking at most 320 characters. Callers
should omit this optional field when its bounds would reject an otherwise valid
prompt. If the complete serialized prompt exceeds the 100,000-character Technical
details limit, it is dispatched normally but keeps ordinary rendering, even when
its excerpt is short. History applies the same fallback to older records, so a
brief never hides the tail of a long model-facing prompt.

The SDK receives the original user prompt, roles and content unchanged. Admission,
queuing, dispatch markers, raw/reference/copy text and model context are unchanged.
The complete original text remains available in the brief's literal Technical
details disclosure. Prefix-looking ordinary text never opts itself into a brief.

The public SDK does not expose an invocation ID. A small operation-scoped guard
matches an exact, all-text user `message_end` observed during a single immediate
host invocation. Overlapping host invocations, queued prompts, transformed or
handled input, cancellation, and unsupported image/non-text content fall back to
ordinary rendering; no timer or first-user policy is involved. These guarantees
cover **host-observable operations**, not arbitrary trusted extension code that
calls the SDK directly (for example, a handled-input hook emitting identical text).
This is not an additional admission, consumption, or delivery guarantee.

For a matching event the host immediately adds top-level `event.presentation`:
`{ layout: "brief", label, body, preview, sourceSessionId }`. The SDK message is
not mutated; an SDK-supplied `presentation` property is not trusted as host UI
metadata. Presentation is faithful to the SDK text snapshot observed at this
public event boundary, not a promise against another trusted listener mutating
that message afterward. The host rechecks the actual persisted entry's hash before
saving reload metadata.

Reload metadata is server-only, keyed by session ID, actual SDK entry ID,
prompt SHA-256 (UTF-16LE code units), UTF-16 excerpt offsets, label and authenticated
source. It lives in `<configured-ui-state-file>.prompt-presentations/`, in one
atomically replaced JSON file per session with a SHA-256 filename derived from the
session ID. No request supplies a filesystem path. Each file retains **the newest
256 records** in save order; saving an existing entry replaces its record and moves
it to newest. Eviction only removes cosmetic formatting: older messages remain
available as ordinary user bubbles with their complete SDK text and actions.

These records are not part of shared UI state: saving does **not** initialize that
state, bump its revision, rotate its five backups, or broadcast anything to tabs.
Neither UI-state GET nor live UI-state events expose them, and browser PATCH/reset
cannot modify the separate files. There are no age-based expiry or background
cross-session scans. Successful native session deletion schedules best-effort
removal of that session's cosmetic file; cleanup failure is logged without changing
the native deletion receipt. Deletions performed outside pi-web may leave an
orphaned cosmetic file.

There are **no new SDK state entries or hidden tree nodes**: SDK IDs, parent links,
file history and model context remain canonical. History and branch user DTOs
receive the same optional `presentation` only when the entry ID and original
content hash match.

Host metadata persistence is best-effort and asynchronous. Slow/rejected storage
never delays admission, SDK execution or live output. A live brief can therefore
revert to the original ordinary bubble on reload if cosmetic metadata could not
be saved, after retention eviction, or after rollback to a host that does not read
the separate files. Missing, corrupt or unreadable cosmetic files also fall back
to ordinary rendering. There is no migration of metadata from the unreleased
shared-UI-state prototype; those previews fall back cosmetically. This never loses
or rewrites the original prompt. Presentation does not prove that SDK history or
host metadata was durably saved.

### Awaiting abort

`POST /api/abort` remains **202** by default. With `waitFor: "idle"`, **200** returns
`{ ok: true, sessionId, idle: true, pendingMessageCount: number | null }` only after
SDK abort **and pending host prompt/retry invocations settle**, including delayed
preflight. `pendingMessageCount` snapshots the public SDK **user** steering and
follow-up queue count; `null` means unknown. A zero user count with retained SDK
custom input is also reported as unknown, so it cannot authorize automated
replacement. Idle does not prove queue emptiness,
and zero user messages does not prove invisible custom queues empty. Failures
propagate; a bounded settlement timeout returns failure, never `idle: true`.
Do not redirect on a failed receipt or substitute a fixed sleep. Automated
replacement should require a known zero user count; queued/unknown input need
not prevent an ordinary user prompt from consuming it. This does not clear human
steering, abort user shell work, or wait for recursive worker settlement.

These options add no sticky global prompt gate or recovery-required error field.
Ordinary non-wait prompt/abort, retry, navigation, reload, and disposal keep their
baseline behavior. This is not a completion replay or runtime-incarnation capability.

### Uncompacted live lineage

`GET /api/messages?sessionId=<id>&scope=branch` returns the existing
`{ ok: true, messages: MessageDto[] }` envelope for the **uncompacted current
lineage**, with projected `entryId`, `parentEntryId`, `role`, `text`, and `raw`.
Images are omitted, not replaced with compacted-context image references. The
route requires `sessions.read` and the usual target authorization; invalid or
duplicate `scope` selectors return **400**. Without `scope`, the existing model
context projection is unchanged.

This is live SDK history, potentially memory-only, not saved-disk proof. The
extension must locate its own task boundary; core does not filter by markers.
Neither this route nor the bounded text `/api/session/reference` is an exhaustive
saved custom-message receipt reader.

### Typed cross-session agent messages

A client with explicit `sessions.message` authority can POST `/api/session/message`:

```ts
await client.request("POST", "/api/session/message", { body: {
  sessionId: recipientId,
  deliveryId: crypto.randomUUID(),
  label: "review", // opaque extension-defined label
  message: "Literal text, not an SDK command",
  wake: false,
} });
```

Only authenticated extension clients can use this operation; browser sessions and
ordinary API tokens cannot impersonate agents. Core derives the sender from the
client's owning session, independently of its diagnostic name. The usual target
checks apply. Additional fields, including sender, role, customType, details or
presentation, are rejected. Text is limited to 100,000 characters.

The fixed SDK `agent-message` custom entry includes sender, label and delivery ID
in model/UI-visible text and structured metadata. Labels match
`/^[a-z][a-z0-9-]{0,31}$/`; core assigns them no workflow meaning. `wake` is selected by extension
policy. Core calls public `sendCustomMessage` with `deliverAs: "followUp"`: human
steering precedes actionable peer follow-ups. `wake:false` appends context without
starting a turn; while busy, SDK insertion waits until turn end.

**202** returns `{ ok:true, sessionId, messageId, state:"queued" }`. This is not
proof of saving, reading, or even eventual execution. The route has no durable
mailbox and does not make repeated POSTs idempotent. Its caller must journal intent,
avoid resending uncertain attempts, and verify saved records. Known service
rejections before SDK invocation (404/409/501) include `submitted:false`; only
that explicit contract permits a retry without ambiguity recovery. HTTP status
alone, a gateway failure, or an SDK throw does not establish non-submission. The bundled
[orchestrator](pi-web-extensions.md#typed-peer-messages) reuses its existing
saved-record delivery helper for this ownership.

Core does not intercept model requests, write read markers, create completion
watches, or add messaging policy to the system prompt.

General custom-message injection remains trusted **in-process** `pi.sendMessage`;
the HTTP operation cannot select arbitrary custom types, display or details.

## Transcript images

By default, `GET /api/messages` replaces embedded image `data` fields in
`raw.content` with `imageUrl` references, retaining `type` and `mimeType`. Fetch
those relative URLs with the same scoped client; each response returns the image
bytes. Both history and image reads require `sessions.read`, and the usual
session-target restrictions apply to both routes. Only raster image MIME types
are served, with `nosniff` and `no-store` headers. References are content-addressed
and may return 404 after history navigation or edits; refresh history in that case.

```ts
const history = await client.request("GET", "/api/messages");
const { messages } = await history.json();
for (const message of messages) {
  for (const block of message.raw?.content || []) {
    if (block.type === "image" && block.imageUrl) {
      const image = await client.request("GET", block.imageUrl);
      if (image.ok) await image.arrayBuffer(); // process the original image bytes
    }
  }
}
```

Clients that still need embedded base64 image data can request
`GET /api/messages?images=inline`. Live tool events retain their existing image
representation. Transcript JSON negotiates gzip via `Accept-Encoding`; a normal
fetch `Response` exposes the decoded body.

## Credentials and lifecycle

- A dedicated `PiWebExtension` Authorization scheme is resolved by the same auth
  kernel. It never falls through to open, legacy, browser-session or API-token auth.
- Secrets are generated by core, kept inside the client closure and stored hashed
  in the in-memory verifier. They never enter the auth store, browser contributions,
  environment, query strings, transcript or settings inventory.
- Credentials expire after five minutes; a still-active client renews lazily before
  expiry, without a network login or a user-managed refresh token. Previous
  credentials overlap only until their original expiry for in-flight requests.
- `dispose()` revokes the client's credentials immediately and aborts its pending
  requests. Core additionally invalidates clients when the SDK runner changes on
  reload, the agent session is disposed, or the server restarts. A new runtime must
  obtain a new client. Already-authorized application operations may finish;
  revocation is not a transactional cancellation of work already admitted.
- Browser logout does not cancel an admitted agent run or invalidate its extension
  clients. Stop/cancel the agent work separately. Internal credentials cannot be
  used to manage browser credentials or request supervisor restart.
- Requests have a 20-second timeout, redirects are rejected, and there is no
  automatic retry of mutations. Client count is bounded (32 per session, 1024 per
  instance); explicit target lists are bounded, and default created-target sets
  stop admitting creations at 4096 entries rather than silently widening access.
  Rejections return 403 and emit a static server warning naming the limit and
  recovery (dispose/recreate the client); no secret, target id or request data is
  logged. Recreated clients no longer automatically target the old children.

## Orchestration migration

The bundled `session-orchestrator.ts` now uses this factory rather than fetching
localhost with a permanent browser token. It works with passkey/password-only deployments and
needs no additional setup. It explicitly declares session read/create/write/delete/message
scopes and cross-session access, disposes the client during `session_shutdown`,
and gives an actionable error on older hosts instead of restoring legacy auth.
These tools are model-callable authority, not merely extension-internal plumbing:
prompt injection in task text or material read by the model can influence their use.
With `sessionIds: "all"`, read/write can inspect or steer unrelated sessions; delete
can remove sessions across the instance. Delete is retained for existing rollback
cleanup when a worker spawn fails, rather than silently breaking that behavior.
Extensions that do not need those powers should use default targets and omit
create/delete, as in the least-privilege example above.
Update both core and the installed extension. Copied versions will not change
automatically; symlinked examples follow checkout updates. Reload resources after
updating the installed files; same-protocol process claims survive reload.
For genuinely uncertain wakeup submissions, see the separate
[restart-only recovery boundary](pi-web-extensions.md#durable-wakeups-and-recovery).
No restart or configuration change is performed automatically.

Named API tokens remain the mechanism for **external** integrations. Browser
sessions remain the mechanism for human login. Extension credentials are internal,
core-managed capabilities with a separate lifecycle, not another login method.
