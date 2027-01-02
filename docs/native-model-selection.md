# Native session model selection

The unchanged composer picker uses the owning adapter's catalog. [External drivers](harness-authoring.md) expose `modelOperations` on live handles and optionally `modelCatalog(cwd)` or `prepareDraft(input)` before the first message. Pi keeps its existing model service and native empty-session reuse. No extra modal, selector or visible label is added. Observed/pending settings stay separate; next-turn hints use title/accessibility metadata only. Catalog IDs are not interchangeable across harnesses.

A draft's `current` means the model an untouched first turn will use in the same workspace and configuration. The [adapter checker](harness-authoring.md) can verify this against a controlled first turn, including the provider, native ID and display name. A pending choice is separate. If a driver cannot resolve a model, it omits `current`; the composer says **Default model** rather than naming a guess.

## Codex 0.166.0

The public app-server contract exposes `model/list` and `turn/start.model`, not `thread/settings/update`. Catalog reads do not start a thread. Selection stages the native `model` value (not catalog row `id`); the first/next real turn carries that override. The host promotes observed settings only after native turn acknowledgment. Rejection preserves the previous observed model and explicit intent, without replay or global default writes. Existing session-local `selectedModel` persistence and revalidation remain in place. The separately validated 0.155.0-alpha.16 metadata-update path is unchanged.

Draft discovery reads `config/read` for that workspace and matches `config.model` to a single visible `model/list` selection value. The catalog's `isDefault` is not evidence of the effective configuration. Missing, ambiguous, profile-dependent or unlisted values leave the model unspecified; users can still select a listed model. No config text is returned. The preview is a snapshot, not a new stored preference or a lock on external configuration changes. Codex resolves the native default at creation; an explicit choice still wins.

The picker uses `supportedReasoningEfforts` and `defaultReasoningEffort` for the selected model. An explicit level travels in `turn/start.effort`; the staged choice is not an observation from the native thread. The 0.166.0 installed-CLI loopback test checks the resulting Responses API reasoning effort both before and after tool execution.

## Antigravity 1.5.14: retained first-message preparation

ACP `initialize` supplies no picker catalog. The authoritative model option arrives in `session/new.configOptions`; independent `agy models` and legacy effort-suffixed catalogs are not substitutes and are not merged or guessed.

1. New, harness/folder configuration, and ordinary state/model reads start no AG process.
2. Opening the existing picker explicitly authorizes adapter-owned draft setup through authenticated `POST /api/session/prepare-models`, fenced by the current draft revision. The adapter creates the draft's eventual ACP session and reads its advertised catalog. No prompt is sent.
3. An explicit choice, including choosing the current native default, persists intent and requires `session/set_config_option` ACK/readback on that same session. It does not change global settings.
4. First send transfers that retained handle into the normal admission path, preserving both web identity and the prepared native session ID. It does not create another session or send a dummy prompt. Duplicate accepted client IDs still return their receipt.

Missing catalogs/setup errors remain errors, not invented choices or defaults. A rejected/stale explicit model blocks send until repaired through an advertised choice. The catalog never gains a fake fallback row for an unavailable saved ID. Model mutation and setup are session-owned, so their busy flags cannot leak into another tab/session's controls. The picker reads `thought_level` for the current model from the same configuration. Switching model refreshes the choices rather than submitting the previous model's level. An explicit level requires native acknowledgment and readback, including the correct model. When a prepared session expires, the replacement first restores the selected model, then validates the saved level against that model's choices. If a live agent advertises no models, the control stays readable but disabled rather than blank.

### Ownership and cleanup

Prepared handles are separate from running sessions, in the existing registry's owned draft lifecycle—not a second session registry or a global authenticated catalog cache. Preparation is scoped to its immutable adapter registration/profile context, harness and cwd. Version-1 bindings and drafts now carry optional `selectedThinkingLevel` beside `selectedModel`. Absent values require no migration. Older builds ignore the level and will not reapply it. Selecting a different model clears the previous explicit level. The native identity is promoted to `bindings` only with first admission. Started native sessions, Pi storage/IDs, auth and default settings remain unchanged.

- A cwd/harness change, retirement or explicit cancellation disposes old preparation; late cancelled setup cannot attach to a replacement draft. Revision guards reject stale setup/model writes.
- Idle preparation expires after **120 seconds**. At most **four** prepared handles are retained; least-recent idle preparation is reaped before another is admitted. In-flight setup/model ACKs are not idle, and disposing jobs count toward the bound.
- Cleanup attempts bounded `session/close` only for confirmed-owned, unprompted AG sessions, then reaps the owned process. A rejected duplicate native identity is never closed as if owned. A promoted/running handle is never subject to this preparation timer. Unconfirmed retirement retains its resource slot and blocks replacements; failed initial setup with unconfirmed process retirement blocks new launches from that adapter. It is not blindly retried—inspect/reconcile ownership before restarting the isolated adapter.
- Explicit selection survives idle/count cleanup and reload. The next explicit setup or first send obtains a fresh authoritative catalog and reapplies/ACKs intent before prompting. Unavailable intent blocks rather than falling back. An unsubmitted draft may receive a fresh native identity after expiry/reload; a warm retained preparation uses the same identity for first send. This is separate from [verified cold reopen of started AG sessions](antigravity.md#verified-restart-recovery).
- Creating metadata sessions can leave native databases, logs or project/config artifacts even after disposal. Cleanup bounds live resources, not native disk history. No native directories or global defaults are deleted/rewritten by this lifecycle.

For **first-message model preparation**, only a typed refusal **before the prompt-admission checkpoint and any native prompt call** may return `submitted:false`. The composer then restores text and reconciles state/history without an uncertain-send latch or automatic retry. Generic errors, transport uncertainty and any checkpointed admission remain fail-closed; they never gain this receipt or get replayed.

### Evidence boundaries

Controlled regular-browser coverage verifies first-ever pre-message picker setup, exact native ID/model ACK before first prompt, current-default confirmation, missing catalog/error, stale model repair with restored text, harness cancellation/process reaping, and separate sessions. Shared first-message model conformance also exercises Pi and Codex through their ordinary pickers. Dedicated ownership tests cover idle/count bounds, reload intent, stale revisions, late cancellation, uncertain ACK and exactly-once admission.

The installed AG 1.5.14 network-confined metadata probe (`tests/native-harness/real-antigravity-models.test.ts`) independently verified authoritative catalog discovery, ACK/readback and unknown-ID rejection without a prompt. That test does not establish real-provider inference. A [separate restart test](antigravity.md#verified-restart-recovery) exercises a documented loopback endpoint with the real CLI. No real provider/auth access is needed by the controlled tests above.
