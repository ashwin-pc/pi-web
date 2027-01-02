# pi-web extensions

pi-web supports two extension styles:

1. **Regular pi extensions** — the same extensions you use in the pi TUI.
2. **pi-web extensions** — extensions written the same way, but placed in pi-web-only locations and typed with `PiWebExtensionAPI` so they can use browser-specific APIs like `ctx.ui.web.setFooter()`.

Both styles run through pi's existing extension runtime. pi-web does not have a separate extension engine.

## Which kind should I write?

| Use case | Location | Type import | Runs in pi TUI? | Runs in pi-web? |
| --- | --- | --- | --- | --- |
| Agent behavior, tools, commands, prompts, permission gates | `.pi/extensions` or `~/.pi/agent/extensions` | `ExtensionAPI` from `@earendil-works/pi-coding-agent` | Yes | Yes |
| Browser-only UI such as HTML footers | `.pi/web/extensions` or `~/.pi/web/extensions` | `PiWebExtensionAPI` from `@ashwin-pc/pi-web/extensions` | No | Yes |

Use a regular pi extension when the extension should behave the same in terminal pi and pi-web. Use a pi-web extension when it depends on browser UI or HTML rendering.

## Adding a session owner instead of a Pi extension

To run another agent that owns its own conversation, use the [harness driver guide](./harness-authoring.md). This is a separate, trusted server plugin, not a Pi extension. Import the `HarnessPlugin` type from `@ashwin-pc/pi-web/harnesses` and return `host.sessions(driver)`. A `SessionAdapter` supplies `SessionHandle`s for host-assigned web IDs. An `IndexedAdapter` supplies its own existing web IDs and a read-only ownership lookup. Either way, the driver owns history and execution; the default never claims unknown IDs. Indexed providers can name their view contracts with the type-only exports `IndexedSessionStateDto`, `IndexedSessionInfoDto`, `IndexedMessageDto` and `IndexedSessionPromptInput`; these do not change the native-driver `MessageDto`. Import all of them from the public `/harnesses` entry point, never a private host path. Runtime exports remain `NativePromptRejectedError`, `DEFAULT_APPROVAL_TIMEOUT_MS` and `validQuestionResponse`. `/harnesses/testing` provides driver checks. Register trusted drivers in default-first order with `PI_WEB_HARNESSES`; authenticated `GET /api/harnesses` lists their advertised capabilities. See [configuration and compatibility](./native-harnesses.md) before changing registrations. Existing Pi extensions do not need to change and are not automatically loaded into other agents.

`HarnessHost.guidance` is a read-only installation string for the driver's additive system-instruction channel. Typed hosts and test doubles must supply it. It grants no permissions and must not be sent as a user message.

## Regular pi extension in pi-web

Regular pi extensions continue to work in pi-web:

```ts
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  pi.on("session_start", (_event, ctx) => {
    ctx.ui.notify("Loaded in pi and pi-web", "info");
  });
}
```

Put that in `.pi/extensions/example.ts` or `~/.pi/agent/extensions/example.ts`.

### Asking for input

Ordinary Pi extension calls to `await ctx.ui.select(title, choices)`, `input(title, placeholder)` and `editor(title, prefill)` put the composer into answer mode. A selection offers only the supplied choices; text fields are separate from the parked chat draft. The extension receives the selected label or entered text, or `undefined` on cancellation. `confirm(title, message)` and a permission-marked `select` use separate decision buttons. Cancellation is not confirmation. The default wait is seven days for these decisions and two minutes for ordinary questions. Previously all dialogs used a two-minute default and losing the last browser cancelled them. Extensions that require a short wait should set `timeout` explicitly (milliseconds, e.g. `{ timeout: 120_000 }`) or supply an abort signal. Waiting holds a work lease. If no browser is connected when the extension asks, the call returns its default immediately (`false` for confirmation). Reloading the last browser no longer dismisses an already pending request: the session owns it until response, abort, disposal or expiry. The original `interaction_request` event and legacy extension replies remain supported.

There is no new model tool. A terminal-only `ctx.ui.custom()` widget is not a browser form. Use the standard methods for portable questions, not for secrets or credentials.

### What `ctx.ui.notify()` does in pi-web

In terminal pi a notification is a line that scrolls away. In pi-web it becomes a **notice**: a row in the transcript that stays until someone dismisses it.

| | Behavior |
| --- | --- |
| Where it appears | After the last message the transcript shows at the moment `notify()` is called. Every browser that has the session open draws it in the same place, and it is still there after a reload. |
| Levels | `"info"` (default), `"warning"` and `"error"` set the row's style. A web address in the text becomes a link. |
| Removing it | Each notice has a dismiss control. Dismissing it removes it in every browser. An extension cannot remove a notice, and cannot mark one as temporary. |
| Repeats | Saying the same text at the same level again, with no new message and no other notice in between, keeps the one notice that is already there. |
| How long it lasts | Notices are kept in memory with the loaded session, the newest 100 per session, each up to 8,000 characters. They are not written to the session file: unloading the session or restarting the server drops them. |
| Extension commands | When a person runs an extension's slash command, pi-web also keeps the command line as a row above the notices the command produces. |

Because a notice stays, call `notify()` for things the person should read: the answer to a command, a problem, a link to follow. Do not call it for progress or for a message on every turn. The example above notifies on every `session_start`, which is fine for a demonstration; a real extension that did so would leave a row each time a session starts. For ongoing state, a pi-web extension can use the [Footer API](#footer-api) instead.

## pi-web extension

A pi-web extension looks the same, but imports `PiWebExtensionAPI` and lives in a pi-web-only extension directory:

```ts
import type { PiWebExtensionAPI } from "@ashwin-pc/pi-web/extensions";

export default function (pi: PiWebExtensionAPI) {
  pi.on("session_start", (_event, ctx) => {
    ctx.ui.web.setFooter("hello", "Hello from pi-web");
  });
}
```

Put that in `.pi/web/extensions/example.ts` or `~/.pi/web/extensions/example.ts`.

`PiWebExtensionAPI` mirrors pi's `ExtensionAPI`, but the handler context has `ctx.ui.web` for browser-only APIs.

The same holds for tools. `pi.registerTool()` on `PiWebExtensionAPI` takes a `PiWebToolDefinition`: pi's `ToolDefinition` whose `execute()` receives a `PiWebExtensionToolContext`, which is pi's `ExtensionToolContext` with pi-web's `ui` (including `ctx.ui.web`). Leave `ctx` unannotated and `registerTool` infers it, or annotate it with that type. Annotating it as `PiWebExtensionContext` also compiles, but hides the members only a tool's context has.

```ts
import type { PiWebExtensionAPI, PiWebExtensionToolContext } from "@ashwin-pc/pi-web/extensions";
import { Type } from "typebox";

export default function (pi: PiWebExtensionAPI) {
  pi.registerTool({
    name: "show_note",
    label: "Show note",
    description: "Show a note in the footer",
    parameters: Type.Object({ text: Type.String() }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx: PiWebExtensionToolContext) {
      ctx.ui.web.setFooter("note", params.text);
      return { content: [{ type: "text", text: "Shown." }], details: {} };
    },
  });
}
```

## pi-web extension locations

pi-web-only extensions are loaded from:

| Location | Scope |
| --- | --- |
| `.pi/web/extensions/*.ts` | Project-local, pi-web only |
| `.pi/web/extensions/*/index.ts` | Project-local directory extension |
| `~/.pi/web/extensions/*.ts` | User-global, pi-web only |
| `~/.pi/web/extensions/*/index.ts` | User-global directory extension |

These are separate from regular pi extension locations on purpose. A pi-web extension can use HTML and browser-specific APIs without promising that the same UI works in the terminal TUI.

Project-local resources require workspace trust before pi-web loads them. This
single decision covers `.pi/web/extensions`, regular `.pi/extensions`, project
settings, and packages declared by `.pi/settings.json`. When protected
resources are present, pi-web shows a nonblocking notice listing discovered
extension entries and package declarations. Choose **Trust and load** only
after reviewing both the displayed resolved workspace path and the listed
resources; approval is bound to that exact session and canonical path. Choose
**Not now** to continue without loading protected project resources.

pi-web uses pi's native project-trust store under the configured agent
directory (`trust.json`), so saved CLI decisions and pi-web decisions are
shared. Paths are canonicalized, so symlink aliases share one decision. The CLI
can save a decision for a parent directory; pi-web offers only the exact
workspace approval action. A saved decision applies before pi's global
`defaultProjectTrust` fallback, so a saved denial overrides global `"always"`
and a saved grant overrides global `"never"`.

The global `defaultProjectTrust` values are `"ask"` (the default), `"always"`,
and `"never"`. Configure that global pi setting through pi; pi-web does not add
a separate preference. `"always"` makes a protected current workspace appear
in **Preferences → Workspace trust** so it can be explicitly revoked, but does not
save a per-workspace grant unless the owner chooses **Trust and load**.

Extension-provided `project_trust` handlers are a scoped follow-up. The current
public SDK does not expose a safe hook that resolves those handlers before
pi-web must select explicit `.pi/web/extensions` paths. pi-web therefore honors
native saved decisions and the global fallback without claiming the complete
handler chain.

Trust and revocation require an authenticated browser owner session; API tokens,
extension-scoped clients, and direct open/legacy/external requests cannot change
workspace trust. Legacy and external browser sign-in establish the existing
session cookie during normal UI startup before the trust action becomes
available. An intentionally unauthenticated instance must configure and use a
browser sign-in method before it can grant workspace extension trust.

Workspace trust can be revoked from **Preferences → Workspace trust**. Revocation
saves an explicit denial for that path so an inherited trusted-parent or global
`"always"` decision cannot immediately re-enable it. Each live session keeps
the trust state from its last completed resource load. Granting or revoking in
one session does not interrupt or automatically reload other sessions; they
show a pending notice with an explicit **Reload** action. A pending grant notice
loads the newly trusted resources, while a pending revoke notice unloads them.
Reload stays disabled with an explanation while that session is responding or
compacting, then becomes available when it settles. A failed trust-policy reload
leaves the desired and applied decisions mismatched, so the notice remains
pending. A granted workspace also remains pending when loading falls back to
the extension-free loader, because no project extensions were applied.
Unrelated extension load failures remain visible in **System status → Extensions** and
do not keep a workspace trust notice open after the policy itself was applied.
User-global extensions under
`~/.pi/web/extensions`, user-global pi resources, and bundled pi-web extensions
remain trusted.

## Contribution API

`ctx.ui.web.contribute(key, spec)` is the canonical API for browser surfaces. Specs use an explicit `slot` and `kind`; pi-web normalizes them immediately into versioned descriptors. Passing `undefined` clears every contribution registered under that key. Keys are identities across slots, so prefix them with your extension name (for example, `acme-notes.panel`) to avoid collisions with other extensions and convenience wrappers.

```ts
ctx.ui.web.contribute("worker-status", {
  slot: "panel",
  kind: "rendered",
  title: "Worker status",
  render: async (event) => ({
    html: `<button data-web-action="refresh">Refresh</button>`,
  }),
});
```

Rendered contributions receive the shared `{ action, payload, fields, context }` event envelope. Static contributions currently support the `footer`, `title-bar`, and `fab` slots; rendered contributions support `header-action`, `artifact-action`, `artifact-preview`, `git-tab`, `panel`, `system-info`, `composer-suggestion`, `tool-action`, and `activity-action`.

Independently distributed extensions should inspect `ctx.ui.web.capabilities` before using newer facilities. It reports the additive runtime contract: `apiVersion`, `slots`, `kinds`, and `effects`.

When backing data changes without a browser interaction, call `ctx.ui.web.update(key)`. pi-web emits a lightweight invalidation and an active panel or Git tab pulls a fresh render. Updates for hidden surfaces do no work; they render when next opened.

```ts
revision += 1;
ctx.ui.web.update("worker-status");
```

The typed `setFooter`, `setHeaderAction`, `setArtifactAction`, `setGitTab`, `setPanel`, and `setFabAction` methods remain supported convenience wrappers over this registry.

### Keyboard shortcuts

**An extension declares the keys for its own contribution.** Adding or moving a key is a change to the extension, never to pi-web. The extension chooses *which* key; pi-web fixes what a key *does* for each kind of contribution, and where it may fire.

Add `shortcut` to a `panel` contribution (or to `setPanel`), or to a `composer-input` capture contribution:

```ts
ctx.ui.web.setPanel("notes", {
  title: "Global notepad", label: "Notepad", icon: "notebook-pen",
  shortcut: { key: "n" },
  render,
});

ctx.ui.web.contribute("acme.dictation", {
  slot: "composer-input", kind: "capture", title: "Dictate",
  capture: { media: "audio" },
  shortcut: [{ key: "," }, { key: ",", mod: true }],
  invoke,
});
```

| Slot | What the key does |
| --- | --- |
| `panel` | Opens the panel, or closes it when it is the one showing. |
| `composer-input` capture | Starts the capture: on the selected assistant text (a new comment), in the comment being edited (chords only), or else in the composer. The same key finishes a recording. `Esc` cancels; that key is pi-web's and is shared by every capture. |

Other slots ignore `shortcut`.

The shape is `{ key, mod?, shift? }`: one shortcut, or a list of up to four.

| Declaration | Meaning |
| --- | --- |
| `{ key: "n" }` | A single key. It acts only while no text field has focus and no menu or dialog is open, and stops when the user turns single keys off in shortcut help. Declare a chord as well if the action should be reachable while typing. |
| `{ key: "n", mod: true }` | `Ctrl+N`, or `Cmd+N` on macOS. Works while typing. |
| `{ key: "n", mod: true, shift: true }` | Adds Shift. `shift` needs `mod`, and a letter or a function key. |
| `{ key: "!" }`, `{ key: "<", mod: true }`, `{ key: "1" }` | A symbol or a digit: declare the character itself. It matches whether or not the user's keyboard layout needs Shift to type it, as pi-web's own symbol and digit keys do, so `shift` is not accepted with one. |

Validation happens when the contribution is registered, and an unusable value throws a `TypeError`:

- `key` must be one visible character or `"F1"` to `"F12"`. Named keys such as Enter, Escape and the arrows are not accepted.
- `mod` and `shift` must be booleans.
- At most four shortcuts per contribution. A repeated combination counts once.

**pi-web's own keys win.** A declared key that pi-web uses, or that an earlier contribution already took (captures are considered before panels), is ignored, and the browser console says so once. The contribution still works and is still listed in the action search. The browser also keeps a few chords for itself, such as `Ctrl/Cmd+N`, `T` and `W`; a page cannot take those.

Whatever is in effect appears in shortcut help (`?`), in the action search (`Ctrl/Cmd+K`), in the launcher tooltip for a panel, and in the tooltip of a capture's button. A contribution with no declared key has no key; it is still in the action search. The published descriptor carries the validated list as `shortcuts`.

An older pi-web ignores `shortcut`, so an extension can declare it unconditionally. pi-web's own keys are listed in [keyboard-shortcuts.md](keyboard-shortcuts.md).

### Composer suggestions

A `composer-suggestion` / `rendered` contribution offers up to two prompt chips above the composer. Choosing one replaces the draft; it never sends. Check `ctx.ui.web.capabilities.slots` before registering on older hosts.

```ts
ctx.ui.web.contribute("acme.next-step", {
  slot: "composer-suggestion",
  kind: "rendered",
  title: "Next step",
  render: async () => ({
    suggestions: [{ label: "Review the patch", prompt: "Review the patch and suggest any missing tests." }],
  }),
});
pi.on("agent_end", (_event, ctx) => ctx.ui.web.update("acme.next-step"));
```

The browser receives metadata only (`version`, `key`, `slot`, `kind`, `title`, optional `label`) and pulls with `POST /api/web-contributions/invoke`, body `{ sessionId, slot: "composer-suggestion", key, event: { action: "suggest" } }`. Core calls `render({ action: "suggest" })` and responds `{ ok: true, suggestions: [{ label, prompt }] }`. Labels have whitespace folded, controls removed, are trimmed and capped at 48 characters. Prompts retain line breaks and tabs, remove other controls, are trimmed and capped at 8,000 characters. Entries missing either string are dropped; at most two valid entries remain. Returning nothing or an empty list removes the chips. Handler failures log a server warning and return an empty list, not a UI error; unknown keys return 404. HTML and effects are not supported in this slot.

Every source is pulled once when a loaded, idle session is shown. `update(key)` pulls that source again (deferred until idle during a run); registering later pulls once and withdrawing removes its chips. Starting a turn drops every chip and cancels in-flight browser pulls. Stopping pulls only sources invalidated during that turn, not all sources automatically. A transcript changed outside the tab is evaluated as a newly shown session. Extensions that need ongoing suggestions should call `update()` when their own state changes.

Core is a generic, source-only host: it provides no default chips, staleness policy, timers, or `composer.catchUpAfterHours` setting. Contributions appear in registration order, with two per contribution and six total, truncating from the end without filtering or rewriting. The strip hides while a user-written draft exists, and supports close, Escape and downward-swipe dismissal until the session's newest entry changes.

#### Opt-in Recap and Suggested reply examples

The [Recap example](../examples/pi-web-extensions/recap.ts) offers **Catch me up** after the current transcript's newest visible message becomes stale. Installing the extension opts in; no source is enabled automatically. It does not call a model, including after turns: choosing the chip only fills the draft with a short recap request, which you can edit and send yourself. This is a composer chip, not the former model-backed Recap header action.

Install from the repository root for one project:

```sh
mkdir -p .pi/web/extensions
cp examples/pi-web-extensions/recap.ts .pi/web/extensions/recap.ts
```

Or install globally:

```sh
mkdir -p ~/.pi/web/extensions
cp examples/pi-web-extensions/recap.ts ~/.pi/web/extensions/recap.ts
```

Run `/reload` or restart pi-web after installation. Project-local installation requires workspace trust. Remove the installed file and reload to uninstall.

**Preferences → Extension settings → Recap** owns `recap.settings.catchUpAfterHours`: default **4 hours**, **0 = Never**, maximum **8760 hours**, with fractional values rounded to whole hours. Changes apply immediately to every live registration. Recap reads the current branch through public SDK transcript helpers; empty sessions and messages with unusable timestamps never qualify. Its own bounded, non-process-blocking timer refreshes a session left open at the staleness crossing, and turn completion, branch navigation and compaction recompute it. Shutdown clears the timer. No host timer or global composer preference is involved. Previous `composer.catchUpAfterHours` values do not migrate into this independent opt-in setting.

The separate [Suggested reply example](../examples/pi-web-extensions/suggested-reply.ts) demonstrates an opt-in, cached model-backed suggestion. Install it independently using the same directories, then enable its own **Suggested reply** extension setting. It remains distinct from Recap and does not automatically generate replies after every turn. Its model is pi-web's [helper model](#helper-model).

### Tool actions

A `tool-action` / `rendered` contribution puts a button on tool cards in the transcript. Choosing it calls the extension with that tool call, and the Markdown it returns is shown inside the card, under the arguments. The answer may also carry [notes on an argument](#notes-on-an-argument), which pi-web marks in the argument where the card already shows it. Check `ctx.ui.web.capabilities.slots` before registering on older hosts.

```ts
ctx.ui.web.contribute("acme.explain", {
  slot: "tool-action",
  kind: "rendered",
  title: "Explain",            // tooltip, accessible name, and heading of the answer
  icon: "sparkles",            // icon-only button; add `label` to show text as well
  match: { tools: ["bash"] },  // omit to offer the action on every tool call
  render: async ({ context, signal }) => ({
    markdown: await explain(context.args.command, signal),
  }),
});
```

| Field | Meaning |
| --- | --- |
| `title` | Required. The button's tooltip and accessible name. Also the heading of the answer when there is no `label`. |
| `label` | Optional text on the button. |
| `icon` | Optional icon name from pi-web's icon set. With an `icon` and no `label` the button is icon-only. With neither, the button shows the `title`. |
| `match.tools` | Optional list of 1 to 50 tool names. The action is offered only on calls to those tools. |

The handler receives `{ context, signal }`:

- `context` is `{ toolCallId, toolName, args, state }`. pi-web reads it from the session's current branch: the browser names the call by id only, so a handler is never given a call the agent did not make, or arguments the agent did not send. `state` is `"running"` until the branch holds a result for the call, then `"success"` or `"error"`. Read the result itself through `ctx.sessionManager` when the handler needs it.
- `signal` is aborted when the browser stops waiting, for example because the user hid the answer while it was loading. Pass it to slow work.

The handler returns `{ markdown }`, at most 50,000 characters, `{ annotations }` (see [Notes on an argument](#notes-on-an-argument)), or both. Anything else in the result is ignored. Returning neither, or throwing, shows the error in the card with a **Try again** button, so do not cache a failure.

Where the button appears:

- Compact and minimal density: in the card's Arguments row, straight after the word "Arguments", once the card is expanded. A card gains no extra row. Folding the arguments hides the buttons with them.
- Comfortable density, which has no Arguments row, and any card that has no Arguments row (a call without arguments, or the script tool's card): at the right of the card header. Opening an answer from the header of a folded card unfolds it.
- A card shows at most four actions, in registration order; later ones are left out. When labelled actions do not fit the row, their labels are shortened, so prefer an icon alone or a one-word label.
- Only cards for the agent's tool calls get actions. A shell command the user ran from the composer has no tool call.

How the answer behaves:

- It opens under the arguments. On a card at least 640 pixels wide, in compact and minimal density, it opens beside them.
- The button is a toggle: choosing it again hides the answer. The answer also has a **Hide** button, and on a touch screen a swipe to the left hides it. The answer's header names the swipe until it has been used once in that browser.
- One answer shows per card. Choosing another action on the same card replaces it.
- A hidden answer is kept by the browser, per tool call and action, until the page is reloaded, so the button shows it again without calling the extension. The extension is called again only after a failure or a reload. Cache on the extension side, by `toolCallId`, when the work is expensive.
- An answer belongs to its tool call, so it stays open when the transcript is redrawn.
- Opening or closing an answer does not move the card on screen. The transcript scrolls only when the top of the answer would otherwise be out of view, and then only far enough to show it.
- A wide table or code block scrolls sideways inside the answer.

The browser receives metadata only (`version`, `key`, `slot`, `kind`, `title`, optional `label`, `icon` and `match`) and calls `POST /api/web-contributions/invoke` with body `{ sessionId, slot: "tool-action", key, event: { context: { toolCallId } } }`. The response is `{ ok: true, label, markdown }`, plus `annotations: { arg, items: [{ start, end, note }] }` when the answer has notes pi-web could place; `start` and `end` are positions in that argument's text. An unknown key, or a tool call that is not on the session's current branch, returns 404; a missing call id, or a tool the action does not match, returns 400.

#### Notes on an argument

An answer can attach notes to exact quotes from one argument of the tool call. pi-web marks each quote in the argument where the card already shows it, and the answer shows one note at a time. An answer with fifty notes is therefore no taller than an answer with one, and nothing is quoted twice.

```ts
render: async ({ context }) => ({
  markdown: "Counts the checks of a PR by status.",   // optional overview, shown under the note
  annotations: {
    target: { arg: "command" },                        // a key of context.args whose value is a string
    items: [
      { quote: "gh pr checks 7 2>&1", note: "Lists the checks, with error output." },
      { quote: "sort", note: "Groups identical statuses together." },
      { quote: "uniq -c", note: "Counts each status." },
    ],
  },
}),
```

| Field | Meaning |
| --- | --- |
| `target.arg` | The argument the quotes come from: a key of `context.args`. Its value must be a string. |
| `items[].quote` | Text copied from that argument exactly. Leading and trailing spaces are ignored. |
| `items[].note` | One line of plain text, at most 300 characters. It is not Markdown. |

How pi-web places the notes:

- Give the items in the order their quotes appear in the argument. pi-web looks for each quote after the end of the one before it, so a repeated quote means its next occurrence, and quotes cannot overlap.
- A quote that is not found is left out, and the other notes still show. This is the check that a note is never shown against text the agent did not send: a handler whose quotes come from a model needs no check of its own.
- At most 200 notes are kept.
- pi-web looks in the argument as the session holds it, not in anything the browser sends.

What the reader gets:

- Every quote is underlined in the argument, and the current one is highlighted. The argument's text, and the colours of highlighted code, are unchanged.
- The answer's header gains a stepper: previous, a counter such as `3/17`, next. Under it, one line shows the current note. The line is as tall as the answer's tallest note, so stepping moves nothing below it. Keep notes about the same length.
- Pressing a marked quote goes to its note. Pressing the note line goes to the next note, and after the last to the first. The Left and Right arrow keys step while focus is in the answer. On a touch screen a swipe on the note line steps too: left for the next note, right for the one before. The answer's header names that swipe until it has been used once in that browser.
- Where the argument is not on screen (the Arguments row is folded, or comfortable density, which has no Arguments row), each note leads with its quote. A quote longer than 48 characters is cut short there; pressing it shows it whole.
- The answer remembers its note, and whether long quotes were opened. Hiding it takes the marks off; showing it again returns to the same note. A redraw of the transcript keeps both, and keeps keyboard focus on the control that had it.

Limits of this version:

- **Text arguments only.** The target is one argument whose value is a string, such as `bash`'s `command` or `write`'s `content`. A list or an object, such as `edit`'s `edits`, is shown as formatted JSON, where a quote may not stand as it was written, so it is not marked.
- **Not the output.** `target` is an object so that other texts of the card, such as the tool's output, can be named later without changing this shape. Today `{ arg }` is the only target.
- **A target pi-web cannot mark is ignored**, and the rest of the answer still shows: an argument that is missing or is not a string, a card that shows no arguments at all (the script tool's card), or a pi-web from before this field. The stepper is left out with it. Keep `markdown` useful on its own for that reason. `capabilities` does not report this field.

#### Actions on a run of tool calls

Minimal density folds consecutive tool calls into one row, such as "10 tools · 2 thinking". An `activity-action` / `rendered` contribution puts a button on that row. Choosing it calls the extension with the run's tool calls, and the answer opens under the row. Check that `ctx.ui.web.capabilities.slots` includes `activity-action` before registering.

```ts
ctx.ui.web.contribute("acme.explain-run", {
  slot: "activity-action",
  kind: "rendered",
  title: "Explain",            // tooltip, accessible name, and heading of the answer
  icon: "sparkles",            // icon-only button; add `label` to show text as well
  render: async ({ context, signal }) => ({
    markdown: await summarise(context.calls, signal),
    annotations: {
      target: { calls: true },
      items: context.calls.map((call) => ({ toolCallId: call.toolCallId, note: describe(call) })),
    },
  }),
});
```

`title`, `label` and `icon` mean what they do for a tool action. There is no `match`: the action is offered on every run.

The handler receives `{ context, signal }`:

- `context.calls` is the run's tool calls in order, 1 to 200 of them, each as a tool action receives it: `{ toolCallId, toolName, args, state }`. The browser names the calls by id only and pi-web reads each one from the session's current branch, so a handler is never given a call the agent did not make. pi-web does not check that the calls stand next to each other in the session, so do not rely on it. A thinking step in the run is not a call and is not listed; read it, and the calls' results, through `ctx.sessionManager`.
- `signal` is aborted when the browser stops waiting.

The handler returns `{ markdown }`, at most 50,000 characters, `{ annotations }`, or both. Returning neither, or throwing, shows the error under the row with a **Try again** button.

`annotations` attaches notes to calls of the run:

| Field | Meaning |
| --- | --- |
| `target` | `{ calls: true }`: the notes are attached to the run's calls. It is the only target today. |
| `items[].toolCallId` | One of `context.calls`. A note for any other call is left out. A call takes one note; a second one for it is left out. |
| `items[].note` | One line of plain text, at most 300 characters. It is not Markdown. |

The notes are shown in the run's order, whatever order they are given in. Not every call needs a note.

What the reader gets:

- The button follows the run's label, and the row keeps its height. The answer opens under the row, with the same header, **Hide** button, swipe to hide and kept answers as on a tool card.
- With notes, the answer has the same stepper and one-line note as [notes on an argument](#notes-on-an-argument): previous, a counter, next; the arrow keys; a press or a swipe on the note.
- While the run is folded, each note leads with its call, as the call's card names it (the tool and the start of what it was given). Unfolded, the call is marked in the run's list, the answer stays at the top of the transcript while the list scrolls under it, and the transcript scrolls only as far as needed to show the marked call.
- An answer belongs to the run, which is named by its first call, so it stays open when the transcript is redrawn, at the same note and with keyboard focus on the same control. When the run has changed since the answer was asked for, because it gained a call or a call that was still running has finished, the answer says "out of date" and has an **Ask again** button. Cache on the extension side with that in mind: the same first call does not mean the same run, and a call's `state` may have changed.
- A card inside an unfolded run keeps its own tool actions and its own answer.

Limits of this version:

- **Minimal density only.** Compact and comfortable density do not fold calls into runs, so there is no row for the button.
- **Runs of more than 200 calls get no button.**
- **A run is what the transcript folds:** consecutive tool calls and thinking steps, ended by any text the agent writes, a user message, or a failed call. A failed call stands on its own row and is not part of a run.
- A pi-web from before this slot ignores the contribution.

The browser receives metadata only (`version`, `key`, `slot`, `kind`, `title`, optional `label` and `icon`) and calls `POST /api/web-contributions/invoke` with body `{ sessionId, slot: "activity-action", key, event: { context: { toolCallIds } } }`. The response is `{ ok: true, label, markdown }`, plus `annotations: { calls: [{ toolCallId, note }] }` when the answer has notes pi-web could place. An unknown key, or a call that is not on the session's current branch, returns 404; a list that is empty, has more than 200 ids or names a call twice returns 400.

#### Opt-in Explain example

The [Explain example](../examples/pi-web-extensions/explain-command.ts) adds an icon-only **Explain** button in two places: on `bash` cards, and on a run of tool calls in minimal density.

On a `bash` card it makes one model call per command, only when asked, and caches the answer for the session. The model is given the working directory, what the agent wrote and thought just before the call, and the command; it answers with a short overview (one sentence, what the command changes, and why the agent ran it) and a note on each piece of the command: each command, each stage of a pipeline, the opening of a loop. The pieces are [notes on the `command` argument](#notes-on-an-argument), so they are marked in the command itself and read one at a time. The answer is written for a reader who has not followed the agent's work: everyday words, no shell jargon, and each note understandable on its own. Install it like the other examples:

```sh
mkdir -p ~/.pi/web/extensions
cp examples/pi-web-extensions/explain-command.ts ~/.pi/web/extensions/explain-command.ts
```

On a run it answers with three sentences (what the run achieved, what it changed, and how it ended, including anything that failed) and one [note per call](#actions-on-a-run-of-tool-calls) saying what that call did and what came of it. It makes one model call per run, only when asked. Two things differ from the card:

- **The model is given more.** For each call it gets the tool, what the call was given, whether it worked and the start of its result, along with the user's request that started the work and what the agent wrote between the calls. The card's Explain sends no tool output.
- **A long run is cut down to fit one call.** The request has room for about 12,000 characters, shared between the calls, so each call of a long run is shown to the model more briefly. Each call keeps at least 160 characters, so a run of more than 75 calls sends more than that: about 32,000 characters for the largest run, 200 calls. A run of more than 40 calls gets notes for the 40 that matter most.

Explain has no settings of its own. Its answer comes from pi-web's [helper model](#helper-model), the same one Suggested reply uses, so one choice in Preferences covers both. It needs the helper model, and registers each button only on a pi-web that has its slot: `tool-action` for cards, `activity-action` for runs.

Suggested reply used to have its own model field. Its settings moved to schema version 2, which keeps the on/off toggle and drops that field, so choose the model once under **Preferences → Helper model** after upgrading.

### Composer audio capture

A `composer-input` / `capture` contribution adds host-owned microphone controls to the main composer **and linked quote-comment editors**, plus a recording shortcut beside **Reply** on the assistant-text selection toolbar. All registered audio-capture contributions are available in these surfaces; the selection shortcut opens a comment editor and starts recording there. The extension stays server-side: pi-web owns `getUserMedia`, `MediaRecorder`, record/stop/cancel controls, authenticated upload, temporary-file cleanup, and applying the returned browser effect. This does **not** allow extension JavaScript in the browser and does not turn audio into a durable message attachment.

Despite their names, `composer-input` and `insert-composer-text` are not restricted to the main composer. For a capture invocation, the host binds text insertion to **the editor that started that capture**, not whichever editor happens to be focused when transcription finishes. A capture started from a quote comment inserts into that comment and leaves the main composer draft untouched. The comment remains editable until the user explicitly confirms it; on touch devices, insertion does not automatically open the keyboard.

Only one capture operation may be active per browser page across the main composer and all comment editors. Starting another capture cancels the previous operation, including pending microphone permission, live recording, or upload/transcription. Core stops owned media tracks and suppresses stale transcript effects; it does not move or clear existing editor text. Extensions must honor the invocation's abort signal because server-side work may already have started when a different editor takes over.

The extension is still invoked with `slot: "composer-input"` and the same capture event; no editor-kind discriminator is sent. There is no per-surface opt-out flag. This slot is intended for reusable audio-to-editor-text input such as dictation, whose output is valid in either editor. Extensions, including non-dictation capture uses, must not assume their text always targets the main prompt. If a workflow requires main-composer-only semantics or knowledge of the destination, it should not register this capture contribution; use another appropriate contribution surface for that workflow.

```ts
ctx.ui.web.contribute("acme.dictation", {
  slot: "composer-input",
  kind: "capture",
  title: "Dictate",
  label: "Dictation",
  icon: "mic",
  capture: {
    media: "audio",
    maxSeconds: 120,
    maxBytes: 25_000_000,
    // Optional. The browser picks the first MediaRecorder-supported value.
    mimeTypes: ["audio/webm", "audio/ogg"],
  },
  async invoke({ capture, signal }) {
    // capture.path is a validated private temporary file available only during
    // this invocation. Read/transcribe it before invoke() returns and propagate
    // signal to subprocesses/network work so Cancel and disconnects stop work.
    const text = await transcribe(capture.path, { signal });
    return {
      effects: [{ type: "insert-composer-text", text, placement: "selection" }],
    };
  },
});
```

A capture can declare the keys that start it with `shortcut`; see [Keyboard shortcuts](#keyboard-shortcuts). pi-web itself assigns no key to a capture.

Limits are additive and fail closed: `maxSeconds` defaults to and is clamped to 120; `maxBytes` defaults to and is clamped to 25 MB. When omitted, `mimeTypes` keeps core's default audio policy. When specified, it must be a non-empty array of at most 20 valid `audio/*` MIME strings; entries are normalized by removing parameters, lowercasing, and de-duplicating, while any invalid entry rejects the contribution. A syntactically valid type such as `audio/x-private` can still name a container or codec unavailable in the browser or extension decoder, so extension owners must advertise only formats their complete pipeline supports. Core bounds bytes and the host-reported recording duration; extensions that decode untrusted media must also validate the actual container, codec, and decoded duration before transcription. Each upload is bound to its session, contribution key, and opaque registration revision (replacing a contribution invalidates captures from the previous registration), can be consumed by one invocation only, and is deleted when the invocation finishes (with a five-minute expiry as fallback). On POSIX it lives in a mode-0700 temporary directory as a mode-0600 file; on Windows it inherits the current user's temporary-directory ACL because POSIX mode bits do not define Windows access control. The browser-provided capture path is ignored; the server injects the validated `{ path, mimeType, size, durationMs }` record.

`insert-composer-text` is intentionally browser-scoped and never submits a prompt or confirms a comment. For capture results, `placement`—`selection` (default), `cursor`, or `end`—is relative to the originating editor's value and selection. Core applies it only if that editor still belongs to the same session and its draft revision and selection are unchanged. Edits, selection changes, session switches, cancellation, page unload, a removed/submitted comment, and stale completions leave the destination draft untouched; they never redirect the transcript into another editor.

Independently distributed extensions should check that `ctx.ui.web.capabilities.slots` includes `composer-input`, `kinds` includes `capture`, and `effects` includes `insert-composer-text` before registering this contribution.

The [local dictation example](../examples/pi-web-extensions/dictation/README.md) provides private, on-device transcription with explicit family/runtime selection: Parakeet or Whisper through MLX on Apple Silicon, and Whisper through faster-whisper on macOS, Linux, or Windows CPU. Runtime packages and model IDs are extension-owned and configurable; model weights remain outside the repository in a user-managed path or external cache. Core capture APIs remain model-agnostic.

The [global notepad example](../examples/pi-web-extensions/notepad.ts) demonstrates a rendered panel, explicit FAB launcher, persisted cross-session data, and `update()` invalidation across every live session.

## Footer API

`ctx.ui.web.setFooter(key, footer)` sets a footer region between the composer and pinned session tabs. Multiple extensions can set independent footer regions by using different keys.

Clear a footer by passing `undefined`:

```ts
ctx.ui.web.setFooter("hello", undefined);
```

### Plain text

```ts
ctx.ui.web.setFooter("git", "🌿 main");
```

### Multiple text lines

```ts
ctx.ui.web.setFooter("git", ["🌿 main", "clean"]);
```

### Custom HTML

```ts
ctx.ui.web.setFooter("git", {
  kind: "html",
  html: `<div style="display:flex;justify-content:space-between">
    <span>🌿 <strong>main</strong></span>
    <span style="color:#86efac">● clean</span>
  </div>`,
});
```

HTML is rendered as trusted extension-provided markup. pi-web extensions run with the same local trust model as regular pi extensions, so only install extensions from sources you trust.

## Header action API

`ctx.ui.web.setHeaderAction(key, action)` contributes an icon button to the status bar. Clicking it invokes your extension handler and shows what it answers; see [Bar actions](#bar-actions-what-a-click-can-answer-with). `title` is the button's tooltip and accessible name, and `label` is the heading of what it opens (it defaults to `title`). `icon` is any icon pi-web ships (listed under [Title bar item API](#title-bar-item-api)); a name it does not know falls back to a star.

```ts
ctx.ui.web.setHeaderAction("recap", {
  icon: "scroll-text",
  title: "Session recap",
  label: "Recap",
  invoke: async () => ({ markdown: "## What this session is about\n..." }),
});
```

Clear an action by passing `undefined`:

```ts
ctx.ui.web.setHeaderAction("recap", undefined);
```

For prompt-chip output rather than a header action, see the [Recap](../examples/pi-web-extensions/recap.ts) and [Suggested reply](../examples/pi-web-extensions/suggested-reply.ts) examples.

## Bar actions: what a click can answer with

A status bar [header action](#header-action-api) and a [title bar item](#title-bar-item-api) are both **bar actions**: a control of yours in one of pi-web's bars, whose click calls your handler and shows its answer. They share one result type, `PiWebBarActionResult`, and pi-web shows it the same way in either bar. pi-web draws the control; what opens from it is yours.

Return at most one of `markdown`, `menu` and `html`, and optionally `effects`:

| Return | What the user sees |
|---|---|
| `{ markdown }` | Text in a dismissible popover. |
| `{ menu: [{ label, value, checked?, icon?, disabled? }] }` | A menu of choices under the control. pi-web draws it and handles the arrow keys, Escape and clicking away. Give `checked` on every entry to show one of them as the current choice. |
| `{ html }` | Your own markup in the popover. Plain buttons and inputs get pi-web's compact look, and your own classes and styles override it. |
| `{ effects: [{ type: "open-panel", key }] }` | That registered panel opens. |
| `{ effects: [{ type: "open-command-palette" }] }` | pi-web's action search opens. |

Your handler is called again when the user acts on what you showed, with an event that says what they did:

| `event` | When |
|---|---|
| none | The user clicked the control. You must show or open something. |
| `{ action: "pick", payload: { value } }` | The user picked a menu entry. |
| `{ action, payload, fields }` | The user clicked a `data-web-action` control or submitted a form in your HTML. `payload` is the control's `data-web-payload` (parsed as JSON when it is JSON) and `fields` are the form's values, as in a [panel](#fab-and-right-panel-api). A `data-web-action` on a `<form>` runs when the form is submitted, after the browser's own validation, and not when something inside the form is clicked. |

After a pick or an action you may return nothing, which closes what was open, or return a new `markdown`, `menu` or `html` to replace it.

A menu, from a title bar item:

```ts
ctx.ui.web.contribute("acme.branch", {
  slot: "title-bar", kind: "static",
  title: "Git branch", icon: "git-branch", region: "left",
  view: { text: current },
  invoke: async (event) => {
    if (event?.action === "pick") {
      await checkout((event.payload as { value: string }).value);
      return;
    }
    return { menu: branches.map((name) => ({ label: name, value: name, checked: name === current })) };
  },
});
```

Your own HTML, from a header action:

```ts
ctx.ui.web.setHeaderAction("acme.builds", {
  title: "Builds", icon: "flag",
  invoke: async (event) => {
    if (event?.action === "rerun") await rerun((event.payload as { build: number }).build);
    return { html: `<h4>Last builds</h4>${chart()}
      <button data-web-action="rerun" data-web-payload='{"build":${latest}}'>Re-run</button>` };
  },
});
```

The limits:

- A click must show or open something: an answer with none of these is an error, and so is a panel that is not registered.
- A menu shows its first 50 entries. A `label` is one line, cut at 80 characters. A `value` is a non-empty string, handed back exactly as you gave it, so one longer than 500 characters is an error, not shortened.
- `markdown` and `html` are each cut at 200,000 characters. HTML is rendered as trusted extension-provided markup, like a panel's.

What the user can count on in either bar:

- A handler that answers quickly is shown at once. One that takes longer than about a third of a second gets feedback in the meantime: a "Loading…" popover after a click or a pick, or your HTML dimmed, with what the user typed still in it, after an action inside it. A handler that throws shows its error in the popover.
- Closing the popover drops an answer that is still on its way: it does not open later on its own. So does removing the control.
- A second click on the control closes what the first one opened.

The two bars differ in two ways:

| | Status bar header action | Title bar item |
|---|---|---|
| Where the popover goes | The status bar's corner, until it is closed. | Under the item. It follows the item when the window is resized, and also closes on Escape or a click elsewhere. |
| When the bar's controls change | What a header action opened closes. | What is open stays open, with the keyboard in it, while other items update. It goes only when its own item goes. |

A menu always drops from its control.

## Title bar item API

When pi-web runs as an installed desktop app in Chrome or Edge with its title bar hidden (Window Controls Overlay), it adds a **title bar row** above the app. The window buttons sit in its corners, its empty space drags the window, and the rest of pi-web keeps its browser-tab layout below it. A `title-bar` contribution puts one item in that row.

Nothing else shows these items. A browser tab or a phone has no title bar row, so use a [header action](#header-action-api) for a button that must be reachable everywhere.

You say **what the item shows** and **what a click does**. pi-web draws it, so the row always reads as one bar.

```ts
ctx.ui.web.contribute("acme.branch", {
  slot: "title-bar",
  kind: "static",
  title: "Git branch",          // tooltip and accessible name
  icon: "git-branch",
  view: { text: branch },
  invoke: async () => ({ markdown: `**${ahead}** commits ahead of main` }),
});
```

### What it shows

| You give | pi-web draws |
|---|---|
| `view.text`, with or without an `icon` | A status item: short text, coloured by `view.tone`. |
| An `icon` and no text | A button. `title` is its tooltip. |
| `view.type: "search"` and `view.text` | A search box in the centre, with the text as its placeholder. In a narrow window, or in the left or right region, it is drawn as a search button instead. |

- `view.text` is one line. Line breaks collapse to spaces, and text longer than 40 characters is cut.
- `view.tone` is `neutral` (default), `accent`, `success`, `warning`, or `danger`. It colours the item's text and icon, and nothing else.
- `icon` is any icon pi-web ships, by its lucide name: `app-window`, `archive`, `book-open`, `code`, `flask-conical`, `heart`, `pause`, `rocket`, `zap`, `inbox`, `clock`, `bug`, `wrench`, `terminal`, `lightbulb`, `layers`, `chevrons-up-down`, `arrow-left`, `bell`, `bookmark`, `brain`, `check`, `circle-check`, `chevron-right`, `columns-3`, `copy`, `corner-down-right`, `expand`, `ellipsis`, `flag`, `folder-tree`, `funnel`, `git-branch`, `git-fork`, `info`, `hourglass`, `key-round`, `keyboard`, `laptop`, `log-out`, `smartphone`, `tablet`, `loader-circle`, `layout-grid`, `list`, `menu`, `mic`, `message-circle`, `more-vertical`, `notebook-pen`, `paperclip`, `pencil`, `pin`, `plus`, `rotate-ccw`, `route`, `scroll-text`, `search`, `send-horizontal`, `server`, `settings`, `shrink`, `square`, `square-pen`, `star`, `sticky-note`, `trash-2`, `triangle-alert`, `wifi-off`, `maximize-2`, `minimize-2`, `x`.

### What a click does

Give at most one of these. A status item may have none, and is then plain text. A button and a search box need one.

| Field | Click |
|---|---|
| `opens: "<panel key>"` | Opens that registered panel. |
| `invoke` | Runs your handler, which answers as any [bar action](#bar-actions-what-a-click-can-answer-with) does. The popover opens under the item. |
| `effect: { type: "open-command-palette" }` | Runs that effect straight from the click, in the browser, with no call to your extension. It is the same effect a handler can return. While a search box with this effect is in the centre, Ctrl/Cmd+K also opens the action search in the box's place instead of in the middle of the window, and the box shows those keys. |

### Where it goes

The row has three regions, with empty bar between them:

| `region` | Where | Good for |
|---|---|---|
| `"left"` | From the left edge, beside the macOS window buttons. | Where the user is: a workspace or a branch. |
| `"center"` | Midway between the window buttons. | The one main thing, usually a search box. |
| `"right"` (default) | From the right edge. | State and actions. |

A search box goes to the centre unless you say otherwise. These rules hold whatever extensions are installed:

- **The centre does not move.** Its position and width depend only on the window, never on what is in it or beside it. It holds one item: if several ask for it, the highest `priority` gets it and the others join the right region. An item wider than the centre joins the right region too; a search box always fits, because it fills the centre.
- **Regions never take space from each other.** Left and right share the remaining width equally. On Windows, where the window buttons are all on the right, the centre is midway between the left edge and those buttons.
- **Order is by `priority`.** Within a region the higher number comes first; the default is 0 and the key breaks ties. The order does not depend on when extensions registered or updated their items.
- **Nothing is squeezed or lost.** An item that does not fit moves, whole, into its region's overflow menu (⋯), lowest priority first. That holds even for an item alone in its region: its text is never shortened to make it fit. In the menu it keeps its click, a plain-text item can still be read, and a row's tooltip has its full text.
- **The keyboard reaches everything.** The row is one tab stop, and the arrow keys move along it. Tab goes from an item into the popover it opened, and closing a popover or picking from a menu puts the keyboard back on the item. Every clickable item is also listed in the action search under "Title bar", except an item whose click opens the action search itself.

To change an item, call `contribute` again with the same key. Pass `undefined` to remove it.

### Mistakes are caught when you register

`contribute` throws, with a message that says what to change, for an item that could not work: an unknown icon, tone or region, a button or a search box with nothing to do, more than one of `opens`, `invoke` and `effect`, or no text and no icon. Text that varies at run time is never an error; it is shortened.

Check that `ctx.ui.web.capabilities.slots` includes `title-bar`, and for the palette effect that `capabilities.effects` includes `open-command-palette`, before registering.

### Example: the command bar

The opt-in [command bar example](../examples/pi-web-extensions/command-bar.ts) is a complete extension in one contribution. It adds a search box to the centre of the title bar row that opens the command palette:

```ts
ctx.ui.web.contribute("command-bar.search", {
  slot: "title-bar",
  kind: "static",
  title: "Search actions and sessions",
  view: { type: "search", text: "Search actions and sessions" },
  effect: { type: "open-command-palette" },
});
```

Install it for every workspace with:

```bash
ln -s "$(pwd)/examples/pi-web-extensions/command-bar.ts" ~/.pi/web/extensions/command-bar.ts
```

## FAB and right-panel API

`ctx.ui.web.setPanel(key, panel)` registers an extension **panel surface**: trusted
extension-provided HTML rendered in pi-web's shared right panel. A panel has **no
implicit entry point** — registering one contributes nothing to the FAB. Entry points
are explicit and may be anything that references the panel:

- `ctx.ui.web.setFabAction(key, { title, icon, opens })` — a mascot-FAB launcher entry
- a header action returning an `open-panel` effect from `invoke()`
- a chat Markdown link using `#panel:<key>:<query>`

A panel can also declare a key that opens and closes it: `setPanel(key, { ..., shortcut: { key: "n" } })`. See [Keyboard shortcuts](#keyboard-shortcuts).

The panel can call back into the extension with `data-web-action`, optional JSON
in `data-web-payload`, and ordinary HTML forms. Successful form controls are sent
as `event.fields`.

```ts
ctx.ui.web.setPanel("notes", {
  title: "Notes",
  label: "Notepad",
  icon: "notebook-pen",
  render: async (event) => {
    if (event?.action === "save") {
      const content = event.fields?.content;
      // Persist content here.
    }
    return {
      html: `<form data-web-action="save">
        <textarea name="content"></textarea>
        <button type="submit" data-web-action="save">Save</button>
      </form>`,
    };
  },
});
```

Assistant and user messages can deep-link into a panel with Markdown such as
`[Open task](#panel:global-notepad:note=oncall%2Fw34&task=t-3f2a)`. Clicking it
opens the registered panel and calls `render()` with
`{ action: "deep-link", payload: { note: "oncall/w34", task: "t-3f2a" } }`.
Core treats the query as opaque strings; duplicate names use their final value.
Links are limited to an 80-character key, 8 KiB query, and 64 parameters.
The extension owns scrolling, highlighting, and fallback behavior; unknown or
malformed panel links are a quiet no-op.

Panel HTML is trusted and uses the same local extension trust model as custom
footer and Git-tab HTML. Scripts inserted through `innerHTML` do not execute;
use action attributes for interaction. Clear the contribution with:

```ts
ctx.ui.web.setPanel("notes", undefined);
ctx.ui.web.setFabAction("notes-launcher", undefined);
```

Register a FAB launcher for a panel, or open it from a header action — or both:

```ts
ctx.ui.web.setPanel("notes", { title: "Notes", render: ... });
ctx.ui.web.setFabAction("notes-launcher", {
  title: "Notes", icon: "notebook-pen", opens: "notes",
});
ctx.ui.web.setHeaderAction("open-notes", {
  icon: "scroll-text",
  title: "Open notes",
  invoke: () => ({ effects: [{ type: "open-panel", key: "notes" }] }),
});
```


## Artifact preview renderer API

`artifact-preview` contributions render otherwise-generic artifact formats inside a sandboxed, opaque-origin iframe. Built-in image, Markdown, HTML, media, and PDF previews retain precedence; extension renderers are selected in deterministic registration order for matching generic files.

```ts
ctx.ui.web.contribute("gcode.viewer", {
  slot: "artifact-preview",
  kind: "rendered",
  title: "G-code viewer",
  match: { kinds: ["file"], extensions: [".gcode"] },
  render: async (event) => {
    const artifact = event?.context;
    // Read and parse the artifact server-side, then return a complete document.
    return { html: `<!doctype html><title>${artifact?.name}</title>` };
  },
});
```

Artifact filters use the same normalization and matching on the server and in the browser. Extension suffixes are case-insensitive, may be compound (for example, `.assembly.json`), and must consist of dot-separated alphanumeric segments (up to 30 characters, at most 20 distinct suffixes). Omitted `kinds` or `extensions` means unrestricted for that dimension; an explicitly empty list or a restriction with no valid entries matches nothing. Invalid entries are discarded, not converted into a wildcard. Contributions that cannot match any artifact are not advertised to clients. These rules also apply to artifact actions.

The context is `{ name, path, kind }`. The path is either `/api/artifacts/...` or `/api/session-artifacts/<session>/...`; in the scoped form, the session segment always matches the invoking session. Extensions must parse both forms, as [`artifactRelativeFromUrl`](../examples/pi-web-extensions/3d-modeling/shared.ts) does. The `html` result field is capped at 1 MB. Previews may additionally opt into host-assisted loading with `artifactBytes: true`. The browser loads it through `iframe.srcdoc` with `sandbox="allow-scripts"` and without `allow-same-origin`, so scripts may power an interactive visualization but cannot access pi-web storage or DOM. For compact previews, extensions may parse source files server-side and embed visualization data. To preserve a large artifact exactly, return `{ html, artifactBytes: true }` without reading the source during rendering. The host probes one byte through the existing authenticated range route to determine size. The renderer owns its consent policy, progress display and resource-specific controls; core imposes no format-specific size threshold or presentation. The host does not start the full-file fetch until the renderer sends `ready`.

Opt-in previews receive a parent `message` with `{ type: "pi-artifact-stream", size, streamVersion: 2 }` and a private transferred `MessagePort`. Validate `event.source === parent` and accept the port once. A renderer that needs user consent sends `{ type: "connected" }` within the 15-second initialization deadline, then sends `ready` only after consent. `connected` suspends that deadline for an abortable user-decision wait; no full-file fetch begins while waiting. Renderers without a consent step may send `ready` immediately, preserving the legacy handshake.

The host aggregates reads into at most 1 MiB chunks. Legacy renderers reply `{ type: "ack" }` to one chunk at a time. When the host advertises `streamVersion: 2`, reply `{ type: "ready", streamVersion: 2 }` to opt into a bounded two-chunk (2 MiB) credit window. Chunks then carry a monotonic `id`; acknowledge `{ type: "ack", id, bytes: chunkByteLength }` in FIFO order only after consumption. Without the host advertisement, retain legacy ACK compatibility. After `{ type: "end", stats }`, validate completeness and reply `{ type: "complete" }`, or `{ type: "error", error: string }` on failure. Core interprets only transport counters: `receivedBytes`, `processedBytes`, `peakQueuedBytes`, `chunks`, `readerWaitMs` and `receiveElapsedMs`. Browser/network internal buffers are not part of the application queue. Decoding, geometry, GPU timing and other format-specific metrics belong entirely to the renderer.

Renderers may send `{ type: "release" }` to abort work and remove their iframe, or `{ type: "reopen" }` to request a fresh preview and selection. Core presents only neutral loading, failure and Open again states. Disconnect, unmount, replacement and session changes cancel owned streams. The iframe cannot select a URL or receive credentials: only the invoking session's selected artifact is fetched through the existing authenticated disk-streaming route. Installed extensions remain trusted server-side code; this is not a network-exfiltration sandbox for malicious extensions.

Renderers must bound their decoding memory and fail visibly on resource exhaustion. The full-detail STL example owns its 20 MiB consent threshold, model-specific warning, progress, GPU diagnostics and unload controls inside the iframe. It uploads fixed-size triangle batches without retaining a full CPU mesh or adjacency graph, preserving every triangle without welding, clustering, sampling or decimation. Optional outlines arrive through `derive`, described below; Smooth/CAD shading and transparency remain unavailable. Browser/GPU limits still apply despite consent.

### Optional preview command/event bridge

An **extension-rendered** HTML document can return `{ html, artifactBridge: true }`
and register an optional `connect(artifact, { source, signal, emit })` handler.
This does not change built-in HTML precedence or enable callbacks in fenced HTML.
`connect` returns `{ request({ command, payload }, { signal }) }`; requests return
JSON, and `emit(json)` sends asynchronous events for the lifetime of that exact
preview, including after a request has returned. These callbacks do not submit
agent prompts, create tool calls, apply composer effects, or enter chat history.
`source` is a server-only, core-selected input path; never independently resolve
`artifact.path`. Propagate the lifetime signal to background work and the request
signal to command work. Core checks selected-source identity on requests/events;
source changes require reopening.

The iframe receives `{ type: "pi-artifact-bridge", version: 1 }` from its parent
with a **separate private MessagePort** (not either byte-stream port). Validate
`event.source === parent` and accept it once. Send `{ type: "ready" }`, then
`{ type: "request", id, command, payload? }`, `{ type: "cancel", id }`, or
`{ type: "close" }` or `{ type: "reopen" }`. IDs are 1–80 ASCII letters, digits,
underscores or hyphens. Replies are `{ type: "response", id, result }`, sanitized
`{ type: "error", id, error: { code, message } }`, asynchronous
`{ type: "event", event }`, and `{ type: "connection-state", state }` with states
`connecting`, `ready`, `disconnected` or `reopen-required`. Acknowledge each delivered
response/error/event/connection-state with `{ type: "ack" }` after consuming it. Ready and delivery
acknowledgements have a ten-second deadline. Only one delivery awaits
acknowledgement; the host queue is bounded to 32 messages and 256 KiB. Permanent
disposal sends `{ type: "closed" }` and closes the port without waiting for an ACK.
No credentials, selection tokens, source paths or session/socket selectors cross
into the iframe. The iframe cannot select another artifact or callback handler.

JSON is capped at 64 KiB per command, result or event, with finite numbers and
maximum nesting depth 64. There are at most 16 outstanding commands per preview,
256 process-wide, 128 connections process-wide and 32 per owner. Events are capped
at 32 per second per preview; overflow or a slow socket closes the bridge rather
than growing queues. Connections expire after 30 minutes. Cancellation-ignoring
trusted handlers retain admission until they settle; their late results are
suppressed. A one-byte authenticated probe binds bridge-only previews to the same
selected-source authority as byte previews; it never fetches the full file or
requires bulk-load consent.

Delivery uses the existing authenticated invoke route and exact originating
WebSocket, but bypasses event logs, replay, broadcast observers and agent context.
Socket loss aborts the server connection and in-flight commands but retains the
iframe, private port and browser-local draft. Interrupted commands receive
`OUTCOME_UNKNOWN`: they may already have executed, so never retry mutations
without extension-owned reconciliation. A new WebSocket hello probes the existing
selection and opens a fresh connection ID automatically; commands and events are
never replayed. Previews opened before the first hello wait for it. Extensions can
resynchronize their state after a `ready` connection-state notification.

Source changes, expired selections or changed registrations do not silently bind
new authority. They produce `reopen-required` and a visible **Open again** action;
the iframe can also send `reopen`. This explicitly re-renders the preview, obtains
fresh selection authority and may discard browser-local state, unlike an ordinary
socket reconnect. Unmount/replacement, session changes/disposal and explicit close
terminate the preview lifetime. Preview-local JavaScript remains trusted extension
code inside an opaque-origin sandbox, not a network-exfiltration boundary.

### Optional derived artifact streams

A trusted preview can register `derive(artifact, { signal, source, destination }): Promise<void>` (on either `contribute()` or `setArtifactPreview()`) and return `{ html, artifactBytes: true, artifactDerived: true }`. This is additive: existing renderers are unchanged. Core advertises `artifactDerived: true` only when a derive handler exists. The handler runs as trusted, unsandboxed extension code; write the result to the **core-owned private destination**, never return a filesystem path or URL. The handler must consume the core-bound **`source` input path**, not independently resolve `artifact.path`: the original stream may have selected a legacy artifact location even if a different canonical file later appears. `source` is server-only trusted authority, never read from the browser or exposed to the iframe. Core validates that same source's identity before and after derivation. The handler must propagate `signal`, bound its own scratch/cache resources, and stop promptly on cancellation.

After original loading completes, an explicit renderer opt-in such as enabling outlines sends `{ type: "derive" }` on the original private port. Core invokes the handler only then, preserving the usable original mesh while generating. The iframe receives a separate parent window message `{ type: "pi-artifact-derived", size, streamVersion: 2 }` with one transferred port. Validate `event.source === parent` and use the same ready/chunk/ACK/end/complete protocol and 2 MiB credit bound as the original stream. Empty derived outputs are valid. Generation reports `{ type: "derive-status", status: "generating" }` or `{ type: "derive-error", error }` on the original port. `{ type: "derive-cancel" }` aborts generation/transfer without unloading the original model; preview replacement, Close model and session changes abort both streams.

The host calls the authenticated `POST /api/web-contributions/artifact-derived` with its opaque selection, renderer key and invoking session; no credentials, source URLs, selection tokens or private output paths cross into the iframe. Selection is bound to the renderer registration and the originally probed source's device, inode, size, nanosecond modification and change times, not merely its latest pathname. Core checks this identity on original reads and before/after derivation; source changes require reopening. This detects cooperating filesystem mutations, including same-size writes, but is not a filesystem snapshot or a sandbox against malicious trusted extensions. Tokens expire after 30 minutes or session disposal. The registry retains at most 128 selections with least-recently-used eviction of inactive selections; evicted authority is rejected rather than rebound. **Open again** re-renders the preview and obtains a fresh selection, so changed or expired sources require a new probe and consent decision. Shared physical caches remain extension-owned; every request still passes core's selected-source/session checks.

Core admits at most two generation handlers concurrently and at most one per renderer registration. Adapters enforce their own tighter resource constraints; throwing an error with `code: "ARTIFACT_BUSY"` maps to a fixed, sanitized HTTP 429 response. Other unknown errors remain sanitized rather than exposing private paths. Core imposes a three-minute timeout and 128 MiB derived-output limit, accepts only an actual nonsymlink regular output file, streams that private file with backpressure, and removes it after transfer, failure or cancellation. Trusted in-process handlers cannot be forcibly killed: a handler ignoring cancellation retains its concurrency slot until it settles, and core removes late output again. There is no public cache/file URL for derived bytes.

The typed convenience wrapper is `ctx.ui.web.setArtifactPreview(key, preview)`. Clear either form with `undefined` under the same key.

### Example: Wavy music projects

[`examples/pi-web-extensions/wavy/`](../examples/pi-web-extensions/wavy/) is an opt-in music-project extension. Its self-contained HTML preview embeds pinned ABCjs for notation and provides a piano roll, zoom/pan, passage selection, and explicitly labelled oscillator audition. Passage comments stay local and become selectable text with revision, hash, and source ranges for manual copying; the preview has no host callbacks, preview assets, authenticated audio fetching, or generated-recording playback. Its single public `music` tool preserves immutable revisions and takes, and returns ordinary audio artifact links when recordings exist. `generate` creates a retained project and renders directly with YuE2 without requiring a score; advanced actions retain create/inspect/revise/compose/render/source/transcribe/export/status workflows. No model is loaded by inspect, export, registration or preview. Engines remain explicit local, non-commercial-weight integrations and never download or load models during registration or preview.

### Example: Excalidraw diagrams

[`examples/pi-web-extensions/excalidraw/`](../examples/pi-web-extensions/excalidraw/) gives pi an `excalidraw` tool and previews every `.excalidraw` artifact as a view-only Excalidraw canvas. pi describes a diagram as Excalidraw element shorthand or as Mermaid, and the preview lays it out. Only the tool writes diagram files. The preview bridge carries large scenes in, and the picture the browser drew out, so `read` with `image: true` lets pi check its layout. Excalidraw is loaded from esm.sh at pinned versions. See the example README for installation, storage and limits.

### Example: 3D modeling workflow

[`examples/pi-web-extensions/3d-modeling/`](../examples/pi-web-extensions/3d-modeling/) provides a CLI-backed modeling interface with sandboxed interactive STL and G-code previews and a **Slice** action for STL artifacts. One `modeling` tool shares the CLI's discovery/execution implementation rather than registering separate Fusion, image-to-3D and slicing tools. The backend adapters retain their distinct permissions and lifecycle guarantees; the CLI is not a sandbox for runtime scripts. See the example README for command help, local configuration, migration from legacy tools and the supported execution contracts.

The companion [`3d-modeling` skill](../examples/pi-web-skills/3d-modeling/SKILL.md) teaches incremental modeling, representation selection, evidence-based validation and CAD reverse engineering without prescribing a backend or machine-specific installation path. Install it separately in a Pi skill location and reload resources to advertise it.

Install it globally from a checkout with a symlink so edits remain canonical in the example directory:

```sh
mkdir -p ~/.pi/web/extensions
ln -sfn "$PWD/examples/pi-web-extensions/3d-modeling" ~/.pi/web/extensions/3d-modeling
```

Run `/reload` or restart pi-web after installing it.

### Example: PR description skill

The opt-in [`pr-description` skill](../examples/pi-web-skills/pr-description/SKILL.md)
guides PR authors through before/after diagrams and reviewer-visible evidence.
See its [workflow](../examples/pi-web-skills/pr-description/references/workflow.md#install-this-example-in-user-space)
for safe installation and discovery; no extension or server restart is needed.

## Artifact preview action API

`ctx.ui.web.setArtifactAction(key, action)` adds an action to matching Markdown, HTML, or video artifact preview cards. Match by preview kind, filename extension, or both. The handler receives the artifact's name, kind, and either an `/api/artifacts/...` path or a session-scoped `/api/session-artifacts/<session>/...` path. The scoped session always matches the invoking session; parse both path forms as described above. The handler may return Markdown or a plain-text message shown in the card.

```ts
ctx.ui.web.setArtifactAction("publish", {
  title: "Publish HTML preview",
  label: "Publish",
  kinds: ["html"],
  extensions: [".html", ".htm"],
  invoke: async ({ name, path, kind }) => ({
    markdown: `Published **${name}** (${kind}) from \`${path}\`.`,
  }),
});
```

Downloading the current artifact is built into pi-web, so extensions do not need to add a generic download action. An action result may still request an authenticated browser download when an extension creates or transforms content and downloading that result is useful:

```ts
ctx.ui.web.setArtifactAction("export", {
  title: "Export transformed artifact",
  label: "Export",
  invoke: ({ name }) => ({ download: { filename: `exported-${name}` } }),
});
```

For a complete artifact-action example, see [`examples/pi-web-extensions/artifact-reference.ts`](../examples/pi-web-extensions/artifact-reference.ts). Its **Reference** action returns the artifact name and kind, API path, and a ready-to-copy Markdown link.

Omit `kinds` and `extensions` to show the action on every artifact preview. Clear it with:

```ts
ctx.ui.web.setArtifactAction("publish", undefined);
```

## Git tab API

`ctx.ui.web.setGitTab(key, tab)` contributes a provider-specific tab to the Changes view of pi-web's Files panel, beside Files and History. Core pi-web owns the panel; extensions own provider detection, data fetching, and trusted HTML rendering.

Elements inside the HTML can call back into the extension by using `data-web-action` and optional JSON in `data-web-payload` (the legacy Git-tab names remain accepted). An action can also return `composerContext` without `html`; pi-web keeps the current tab visible and adds the plain-text context as a removable composer pill. The context content is included with the next prompt.

```ts
ctx.ui.web.setGitTab("github", {
  title: "GitHub",
  label: "GitHub",
  render: async (event) => {
    if (event?.action === "attach-issue") {
      return {
        composerContext: {
          id: "github:owner/repo:issue:123",
          label: "GitHub issue #123",
          title: "Fix the mobile layout",
          content: "GitHub issue: owner/repo#123\n...full issue details...",
        },
      };
    }
    return {
      html: `<button data-web-action="attach-issue" data-web-payload='{"number":123}'>#123</button>`,
    };
  },
});
```

Clear a Git tab by passing `undefined`:

```ts
ctx.ui.web.setGitTab("github", undefined);
```

## Settings API

`ctx.ui.web.registerSettings(schema)` contributes a settings section to pi-web's
Preferences. Core pi-web owns storage, validation, and rendering; the
extension owns the schema and reacts to changes. Values are **global** (shared by
every session) while the schema registration is **per session**, and they persist
after the extension unloads.

```ts
pi.on("session_start", async (_event, ctx) => {
  await ctx.ui.web.registerSettings({
    id: "my-ext.prefs",          // namespaced: <extension>.<schema>
    title: "My extension",
    placement: { page: "composer" }, // optional: alongside the feature it changes
    schemaVersion: 1,
    fields: [
      { key: "enabled", type: "toggle", label: "Enabled", default: true },
      { key: "model", type: "select", label: "Model", optionsSource: "models" },
    ],
    onChange: (values, info) => applyPreferences(values, info.sessionId),
  });

  const { values } = await ctx.ui.web.getSettings("my-ext.prefs");
});
```

`placement.page` accepts `appearance`, `composer`, `notifications`, `new-sessions`,
and `buckets`. Sections appear after the page's core controls, ordered by title.
Without placement, each schema gets its own page in the **Extension settings**
category group. A missing, malformed, or unknown placement never rejects a
registration: it falls back to an independent page. Invalid hints produce a
server warning for the extension author. Normalized placement is part of the
canonical descriptor, so two valid but different placements for one id conflict.
Older extensions need no changes and stored values need no migration.

Each section names its extension (the schema id before the first dot). Its tag
opens **System status → Extensions**. A schema currently has no reliable source
identity linking it to per-file health errors, so tags do not infer a health
claim from its name. Preferences search finds built-in setting labels and
extension fields, shows their page and section, and jumps to the matching row.
For list item fields, search opens the first item and focuses the named field;
if the list is empty, it reveals the list without creating an item. Default-reference
stars have their own search destinations, even when their key matches an item field.
System status matches appear separately as **Not a setting**. The Extensions item
reports aggregate state and per-file load and runtime errors, offers Reload, and
lists loaded extensions independently of their settings. Each row has a short
path-derived name and the full path in its tooltip. Runtime errors are attributed
only by exact path; failed loads have their own rows. A separate **Settings** list
links each registered schema or retained id back to its exact Preferences section.
It does not claim health for an individual schema.

`GET /api/extensions/status` and `POST /api/extensions/reload` include an additive,
optional `status.loadedExtensions: Array<{ path: string }>` inventory. It contains
only loaded paths, not resolved paths or source metadata. It uses the same access
checks as the existing status error paths and session-context inventory. Clients
connected to older servers report that the loaded inventory is unavailable while
preserving counts, errors, reload, and settings links. No stored data changes.

Field types are `toggle`, `text`, `textarea`, `number`, `select`, and `list`
(a repeater with `itemFields`). Constraints include `required`, `min`/`max`,
`minLength`/`maxLength`/`pattern`, `minItems`/`maxItems`, and
`uniqueCaseInsensitive`. Validation errors render inline and are announced to
screen readers.

`select` options come from static `options`, from the live model registry with
`optionsSource: "models"`, or from another field with
`optionsFromField: "<listKey>.<itemKey>"`. When a top-level `select` references a
list column this way, pi-web renders it as a per-row "default" star on that list
instead of a separate dropdown. List rows carry a stable hidden `__id`, so
renaming a row keeps references intact.

Storage notes:

- Values are stored under `extensions[id]` in pi-web settings as
  `{ schemaVersion, revision, values, backup? }` and are carried through
  verbatim, so an unloaded extension never loses its configuration.
- Writes are validated against the live schema and use an optimistic `revision`
  guard, so concurrent edits from two browsers cannot silently drop fields.
- Bump `schemaVersion` and supply `migrate(oldValues, oldVersion)` to upgrade
  stored values. A failed migration falls back to defaults and keeps a one-slot
  `backup`.
- Owners with stored values but no live registration render under the single
  **Not loaded** entry at the end of **Extension settings**, as read-only
  "data retained" cards. Their stored values can still be reset (reset needs only
  stored data, not a live schema); editing requires the schema.
- Every live registrant of an id is notified on change, each with its own
  `onChange` and its own `info.sessionId`. The first registrant's descriptor is
  canonical; a divergent schema for the same id is rejected.
- If a migration fails, the stored values fall back to defaults, the previous
  values are kept in `backup`, and the schema is published with a
  `migrationError` so the UI can surface it.

## Helper model

`ctx.ui.web.helper.complete(request)` asks one model, chosen once by the user, for a quick answer. It is for side tasks an extension needs a little reasoning for: explaining a command, suggesting a reply, naming something. Text goes in and text comes out. The extension writes no provider code and holds no credentials.

```ts
async function explain(ctx: PiWebExtensionContext, command: string, signal: AbortSignal) {
  // A pi-web older than this API has no helper.
  if (!ctx.ui.web?.helper) throw new Error("This pi-web has no helper model.");
  const { text } = await ctx.ui.web.helper.complete({
    prompt: "Explain this command:\n" + command,
    system: "You explain shell commands in three lines.",
    maxTokens: 300,
    signal,
  });
  return text;
}
```

| Field | Meaning |
| --- | --- |
| `prompt` | Required. The text to answer, at most 200,000 characters. The model sees this and `system`, and nothing else: no session history, no files, no tools. |
| `system` | Optional instructions, at most 20,000 characters. |
| `maxTokens` | Optional upper bound on the answer. Default 1,000; a larger value is lowered to 4,000. One exception: when you leave `reasoning` off and the model cannot stop thinking, pi-web adds room for that thinking on top (2,000 tokens at the model's lowest level), because providers count thinking against the same limit. The answer can then run longer than `maxTokens`, so bound the text yourself if its length matters. |
| `reasoning` | Optional: `"off"`, `"low"`, `"medium"` or `"high"`. Default `"off"`, for a quick answer. A model that cannot stop thinking is asked for its lowest level instead of `"off"`. A level you name is passed on as it is, with your `maxTokens`; it costs time, and you may need a larger `maxTokens` for the model to think and still answer. |
| `signal` | Optional `AbortSignal`, for the caller's own cancel. |

It resolves to `{ text, model: { provider, id } }`. `text` is the answer with surrounding whitespace removed, and `model` names the model that wrote it.

What pi-web does for every call:

- **Chooses the model.** The user picks it under **Preferences → Helper model**, from the same list the model picker offers. With nothing chosen, or when the chosen model is no longer in that list (it was retired, or its provider was signed out), the call uses the model of the session the extension is running in. That fallback always works, but a large session model can take most of the 30 seconds for a small task; a small, fast model suits the helper best.
- **Holds the credentials.** The call goes through the same model runtime as the session itself.
- **Stops after 30 seconds**, and at once when `signal` aborts, even if the provider ignores the abort. A `signal` that has already aborted costs nothing: no model is called.
- **Leaves the session alone.** Nothing is written to the transcript, and the call does not count towards the session's context.
- **Reports every failure as a thrown `Error` with a sentence a user can read**, so an extension can show `error.message` as it is:

| Message | When |
| --- | --- |
| `No model is available. Choose a Helper model in Preferences.` | Nothing is chosen and the session has no model either. |
| `The helper model did not answer in 30 seconds.` | The time limit passed. |
| `The request was cancelled.` | `signal` aborted. |
| `The helper model reached its length limit before writing an answer.` | The model used the whole limit, thinking included, and wrote no answer. |
| `The helper model returned no text.` | The model answered with no text. |
| The provider's own message, or `The helper model did not answer.` | The provider reported an error. |

A request pi-web cannot run (no `prompt`, a `prompt` or `system` over its limit, a `maxTokens` that is not a positive whole number, an unknown `reasoning`) throws a `TypeError` before any model is called.

Each call is independent. pi-web does not cache answers or share a call between callers; an extension that may be asked the same thing twice should keep its own answer, as the [Explain example](../examples/pi-web-extensions/explain-command.ts) does.


## Scoped server-side HTTP client

`ctx.ui.web.createApiClient({ name, scopes, sessionIds? })` gives trusted server-side
extensions scoped access to pi-web's existing HTTP API. Core supplies and renews
short-lived credentials; do not copy browser cookies or environment credentials.
The client is not exposed in browser contribution descriptors. Its default targets
are the calling agent session and sessions created by the client; cross-session
access must be explicit. See [Scoped extension HTTP](extension-http.md) for the
route catalogue, lifecycle, trust model, and a complete example.

## Referencing sessions from extension output

Extension output can point at other sessions, and pi-web renders those as links.
This works the same way for custom messages and for tool results: put an explicit
reference LIST in `details`.

```ts
pi.sendMessage({
  customType: "my-ext",
  content: "Background job finished",
  details: { sessions: [{ sessionId, name: "job runner", status: "ok" }] },
});
```

- Supported keys are `sessions`, `sessionRefs`, and `workers`; each entry is
  `{ sessionId, name?, status? }`, where `status` may be `error` or `aborted` to
  change the chip's glyph.
- A **bare** `details.sessionId` is treated as incidental metadata and renders no
  link, so a tool that merely echoes the session it acted on stays quiet. Linking
  is opt-in.
- Core caps rendering at 8 references per card, truncates labels, and requires
  plausible session ids, because `details` is untrusted persisted input. No
  extension or tool name is special-cased.

### Optional compact custom-message presentation

In Minimal density, every displayed custom message has a generic compact,
expandable report view. An extension may supply a short label, preview, and
semantic tone through `details.presentation`; the full `content` remains the
expanded Markdown body unless a browser-only body is supplied. The renderer
validates and bounds this persisted input without interpreting extension types
or extension-authored prose.

```ts
pi.sendMessage({
  customType: "my-ext",
  content: "## Full report\n\nEverything needed for the complete record.",
  display: true,
  details: {
    sessionRefs: [{ sessionId, name: "related session", status: "ok" }],
    presentation: {
      kind: "expandable-report",
      label: "Background check · finished", // maximum 80 characters
      badge: "Finished",                    // optional, maximum 32 characters
      preview: "No issues found",            // maximum 320 characters
      tone: "accent",                        // neutral | accent | warning | danger
    },
  },
});
```

An optional `badge` opts into the subtle one-line row in every density: disclosure,
clickable session name (when exactly one reference exists), a faint badge and a
truncated preview. Names come from the reference or known session metadata, with
a short-ID fallback. Full content expands in place; session links and disclosure
are separate keyboard-accessible controls. No read/completion state is inferred.

An optional `body` supplies a browser-only expanded body (maximum 100,000
characters), without changing SDK/model content or the text reference tools read.
The authenticated agent-message transport uses this to keep its attribution/ID
envelope out of the UI while preserving it in the saved record. Labels remain
opaque; core does not map them to orchestration behavior.

The descriptor is optional. Existing custom messages without it use a readable
label derived mechanically from `customType`, a plain-text preview of `content`,
and neutral tone. Ordinary user messages are never reclassified from their text.

## Example: GitHub PRs and issues tab

The repo includes an opt-in GitHub extension example at [`examples/pi-web-extensions/github-repo-panel.ts`](../examples/pi-web-extensions/github-repo-panel.ts). It adds a **GitHub** tab to the built-in Git drawer for repositories with GitHub remotes. The extension uses the `gh` CLI to list and view pull requests and issues.

This example is shipped as source for discovery and sharing, but it is **not enabled by default**. Install it by copying or downloading the file into a pi-web extension directory.

Prerequisites: install the official [GitHub CLI](https://cli.github.com) on the
**machine running the pi-web server**, and authenticate it for your repository:

```sh
gh --version
gh auth login
gh auth status
```

The server process must have `gh` on its `PATH` (a CLI installed only on your
browser's machine is not enough). If you change the server's `PATH`, restart
pi-web with that environment. Installing into a directory already on the server's
`PATH` does not require a restart; refresh the GitHub tab. The tab reports setup
help if `gh` cannot start, preserves CLI authentication/access errors, and reports
request timeouts separately. It uses authenticated `gh` commands, not an
unauthenticated public API fallback.

Install for one project:

```sh
mkdir -p .pi/web/extensions
cp examples/pi-web-extensions/github-repo-panel.ts .pi/web/extensions/github-repo-panel.ts
```

Install globally from a checkout of this repo:

```sh
mkdir -p ~/.pi/web/extensions
cp examples/pi-web-extensions/github-repo-panel.ts ~/.pi/web/extensions/github-repo-panel.ts
```

Install globally from GitHub without cloning the repo:

```sh
mkdir -p ~/.pi/web/extensions
curl -fsSL https://raw.githubusercontent.com/ashwin-pc/pi-web/main/examples/pi-web-extensions/github-repo-panel.ts \
  -o ~/.pi/web/extensions/github-repo-panel.ts
```

Update by running the same `cp` or `curl` command again. Disable it by deleting the copied file and reloading/restarting pi-web:

```sh
rm ~/.pi/web/extensions/github-repo-panel.ts
```

## Example: live git footer

The repo includes a complete pi-web extension example at [`examples/pi-web-extensions/git-footer.ts`](../examples/pi-web-extensions/git-footer.ts). It renders the current branch, live dirty/clean state, and compact tracked-upstream indicators (`↑N` ahead / `↓N` behind, or `✓` when synchronized). The upstream name and full explanation live in accessible tooltips; clean/dirty state uses a colored dot with change counts. Comparisons use locally fetched refs and may be stale. **Automatic fetching is disabled by default**, including the default export and symlink installs below; no remote discovery or network work is scheduled in that mode. With `autoFetch: true`, when the current branch has an upstream, the footer checks its configured remote asynchronously about every 60 seconds; failures back off exponentially (up to 16 minutes). Fetch runs with disconnected stdin, no controlling terminal on POSIX, askpass disabled, credential helpers disabled, and no inherited SSH agent/display sockets. Default OpenSSH also disables agent and security-key providers, so authentication requiring confirmation, keychain access or hardware touch fails rather than prompting. Existing `GIT_SSH_COMMAND`, `GIT_SSH` and `core.sshCommand` transports are preserved; these are trusted executable code and must themselves honor noninteractive operation (the extension cannot constrain arbitrary wrappers that open dialogs explicitly). Interactive-only credentials must be refreshed manually outside the footer. Fetch has a 15-second subprocess timeout, and updates only the current upstream's remote-tracking branch ref (including custom tracking namespaces), ignoring other configured fetch mappings: it never pulls, merges, resets, changes working files, fetches tags/submodules, or runs automatic maintenance. Repositories without upstreams (including local `.` upstreams) do not fetch. Process-wide coordination survives extension reloads, deduplicates by shared Git directory, remote and upstream ref pair across sessions/worktrees, and admits at most two discovery/fetch jobs concurrently. Fetch completion invalidates status caches; ordinary refreshes display fresh counts without waiting on network work. One bounded Git status command provides footer data, with a one-second per-working-directory cache and shared in-flight requests across sessions. If comparison times out, subsequent refreshes skip ahead/behind counting for 30 seconds (`⇅?`) so branch and dirty state can still update without repeatedly walking history. It refreshes periodically and around turns, bash commands, and compaction events.

To opt in, use a small wrapper file **instead of** the symlink (replace the absolute path with your checkout):

```ts
import { createGitFooterExtension } from "/absolute/path/to/pi-web/examples/pi-web-extensions/git-footer.ts";
export default createGitFooterExtension({ autoFetch: true });
```

Set `autoFetch: false` to explicitly opt out; it overrides even an injected `fetchGit` runner. Supplying `fetchGit` alone is an explicit opt-in for custom/test runners. An opted-out instance never schedules network work, although another opted-in session sharing the repository can still update its local refs. The footer assumes cooperating local repository writers: it requires a `refs/remotes/` destination and rejects an existing symbolic ref before fetching. Standard Git fetch transaction semantics apply. It does not defend against concurrent destination symref substitution, filesystem indirection, or manual updates made before Git captures its destination snapshot; it does not preserve a separate pre-network snapshot. A fetch can briefly hold a remote-tracking ref lock and conflict with a simultaneous manual fetch/pull; retry the manual operation if necessary.

Install it for one project from a checkout of this repository. Use a symlink so the installed extension stays in sync with the example source:

```sh
mkdir -p .pi/web/extensions
ln -s "$(pwd)/examples/pi-web-extensions/git-footer.ts" .pi/web/extensions/git-footer.ts
```

Or install it for all pi-web projects:

```sh
mkdir -p ~/.pi/web/extensions
ln -s "$(pwd)/examples/pi-web-extensions/git-footer.ts" ~/.pi/web/extensions/git-footer.ts
```

These commands assume your current directory is the pi-web repository root. Reload pi-web resources with `/reload`, or restart pi-web if you are adding the extension while sessions are already live.

## Example: multi-agent session orchestration

The repo includes a session-orchestration extension at
[`examples/pi-web-extensions/session-orchestrator.ts`](../examples/pi-web-extensions/session-orchestrator.ts).
It lets one session spawn, monitor, steer, and interrupt other sessions, turning
pi-web into a multi-agent workspace where each worker is a **normal, fully
visible session** in the sidebar rather than a hidden subagent.

It registers one tool, `sessions`, whose `action` argument names the verb:

| `action` | Arguments | What it does |
| --- | --- | --- |
| `spawn` | `name`, `task`, `category?`, `cwd?` | Start a worker session with a task; its result comes back as a wakeup. |
| `status` | `ids?`, `messageIds?` | Show tracked workers and whether sent messages were delivered. |
| `read` | `id`, `tail?` | Read a compact, read-only tail of another session, or one exact entry from a message link. |
| `send` | `id`, `kind`, `message` | Send attributed text to a parent or peer. |
| `prompt` | `id`, `message`, `interrupt?` | Steer a worker with a follow-up, optionally interrupting it. |
| `abort` | `id` | Stop a worker's current turn and stop tracking it. |

Only `action` is required by the schema. The tool checks the arguments each
action needs and fails the call with a message when one is missing, before it
does anything.

A background poller observes workers without model turns and delivers completion
wakeups, so the parent need not poll. Reading a session is part of this extension:
pi-web itself declares no session tool, so an instance without the extension
cannot read a session link. Update pi-web alongside the extension; `read` needs
the `tail` selector of `GET /api/session/reference`.
Worker models are chosen from user-authored **categories** (name + "when to use"
prose + a model) configured through the Settings API above; the concrete model
mapping stays private to the config and the spawn tool resolves it fail-closed.

### Typed peer messages

Use `sessions({ action: "send", id, kind, message })` for attributed peer text. Only
`kind:"task"` creates a completion watch. Questions, answers and handoffs wake
idle recipients without reverse watches; notices never start a turn. The kind
vocabulary and watch/wake policy belong entirely to this extension. Core sees
only an opaque label, authenticated sender, literal text and wake flag.

The target is checked before journaling or creating a task watch. Unknown IDs
and nonpersistent targets fail the tool call without queued intent. For a valid
target, the initial receipt is **queued**, with an fsync-journaled message ID.
Saved-record verification advances it to **delivered**. A recipient disappearing
before submission produces **failed** only with definite non-submission evidence;
transient compaction and ambiguous submissions remain pending. Terminal receipts
are recorded as `orchestrator-message-receipt` entries in the sender's session,
then removed from the message queue. A failed unsent task uses the existing
saved completion-wakeup path before releasing its matching watch, never a newer assignment. The `status` action reads queued and
terminal receipts in the sender's current branch. None claims model reading. Incoming peer messages use the compact linked row.
Definite non-task failures also append a best-effort visible failure message with
`triggerTurn:false` and follow-up priority; the durable receipt remains available
through the `status` action even if that UI notification cannot be appended. Failed
tasks continue using their existing durable completion wakeup, without duplication.

Human steering precedes actionable SDK follow-ups. Notices received during a
busy turn are appended at its turn-end checkpoint without extra model turns.
Actionable follow-ups can wait until the current tool chain naturally stops;
use existing controller steering for urgent redirection. No read receipts,
queued replacement or automatic peer discovery are implemented. Use explicit
session IDs to inspect or message parents and peers.

Pending sends reuse the same process-global claims and restart-only ambiguity
recovery described below. Only an explicit host `submitted:false` rejection
before SDK invocation permits a retry; an arbitrary error cannot release a claim.

The `spawn` and `prompt` actions remain task/
steering operations, including interrupt-and-redirect. They are not silently
converted to informational sends. New typed tasks require their actual typed
entry, authenticated sender and task label in the active lineage; ordinary user text
cannot forge that boundary. There is no new question/wait protocol: a worker turn
can still end while asking for help, and a controller must explicitly resume or
reassign its work when appropriate.

### Upgrade and rollback

Upgrade pi-web, the extension entry, its three helpers and the companion skill together.
An older host rejects the new `sessions.message` scope during client creation,
which prevents the whole orchestrator from initializing, not only the `send` action.
Back up journals and saved sessions before updating. Existing v9 watches and
pending completion wakeups are read unchanged; the optional `messages` array is
added for new sends, and typed task watches carry an `agentMessage` flag.

Before rollback, drain new sends **and typed task watches**, stop the runtime and
back up the current drained journal. Roll back host and extension together. Do
not load v9 with pending `messages`: it ignores that array and can overwrite it,
silently discarding queued intent. It also cannot interpret typed task boundaries.
If obligations cannot be drained, keep the matching new version and follow its
ambiguity recovery procedure rather than downgrading over them. Do not blindly
restore/replay an old journal backup. New transcript entries remain generic SDK
custom entries; older tools do not interpret the new receipt metadata.

### Task text and attribution

For legacy spawn/prompt operations, the extension prefixes every tracked message with its own UUID watermark, visible
to the model and transcript UI. **All slash commands, prompt templates, and skills
in tracked task text are literal text, not executed commands**, including registered
commands and path-led tasks. Blank tasks are rejected before aborting a worker or
changing its watch. This is extension policy, not core command parsing.

Admission is not consumption: the watcher finds its actual **user-entry** watermark
in `GET /api/messages?scope=branch` before attributing later replies. That read is
uncompacted live current lineage; an absent marker stays pending, never selecting
an old reply or another worker branch's answer. An admission-unknown receipt is a
non-error warning: the dispatch intent and watch remain `admissionPending` until
explicit confirmation or the actual user-entry marker. **Do not resend** the task;
the SDK may have deferred it. Transport failures after dispatch have the same
uncertain outcome, unlike definite validation/preflight rejection.

For automated interrupt-and-replace, SDK idle alone is insufficient: the extension
requires `pendingMessageCount: 0` from the awaited abort before changing the watch
or sending a new task. Positive, missing, or unknown user queue counts retain the
previous watch and decline replacement. An ordinary user prompt can consume queued
input; this needs no server restart and adds no global core prompt restriction.

### Durable wakeups and recovery

The extension journals immutable delivery IDs, message payloads, and watch IDs
before sending through the existing trusted SDK
`pi.sendMessage(message, { triggerTurn: true, deliverAs: "steer" })`. It closes only
the matching watches after verifying the matching custom message and
`details.deliveryId` on disk. A renewed task's watch cannot be closed by an older
batch. Wakeups target the currently active parent branch; saved duplicate checks
cover **all saved branches**.

Saved verification uses the public SDK `getSessionFile()` and `getSessionId()`:
complete UTF-8, newline-terminated JSONL records, validated session identity, and
the immutable message must match. SDK memory and bounded reference reads are not
persistence proof. Read errors, partial/malformed files, or uncertain identity stay
pending, not absent. A known persistent path with no file yet permits a first send;
in-memory parents cannot support reliable wakeups and retain pending obligations.

A process-global submitted-ID claim is taken **before** every send invocation,
even one that throws or returns void. Claims survive extension reload and runtime
replacement in the same process; idle state and zero pending **user** messages do
not prove an invisible custom queue empty. Claims are not evicted to allow retries;
at 100,000 process claims, new submissions stay pending until full process restart.

**Normal queued wakeups settle automatically once saved; they need no restart.**
An uncertain failed submission instead stays pending without same-process resend.
Only a full pi-web process restart, after the old process is gone, permits retry
of the immutable journal payload after exhaustive saved absence is established.
Unknown reads still prevent retry. This sacrifices automatic same-process failure
recovery, not normal queuing, and guarantees neither exactly-once model execution
nor that the model read the wakeup. A failed batch does not stop worker observation.

Journal directory precedence is `PI_WEB_ORCHESTRATOR_STATE_DIR`, then
`PI_WEB_HOME/orchestrator-state`, then `PI_CODING_AGENT_DIR/orchestrator-state`,
defaulting to `~/.pi/agent/orchestrator-state`. Paths use SDK-compatible tilde
expansion and absolute resolution, with parent-instance isolation.
Completed empty journals clean themselves up. For orphan maintenance, stop the
owning process, back up the journal directory, inspect the parent identity, and
manually remove only a journal whose parent is explicitly confirmed deleted.
A 404, read failure, age, or bounded inventory is not proof of deletion; never
TTL-delete pending wakeups for an existing parent.

pi-web renders the orchestration state generically: spawned sessions are
indented under their parent in the session drawer, a waiting indicator shows
while a session's workers run, wakeups render as notification cards, and both the
spawn tool card and wakeup card link to the worker session.

The extension reports its durable worker obligations through
`ctx.ui.web.reportSettlementDependencies(...)`. Reports are atomic snapshots of
generic linked session IDs: core uses them both for settlement and for the linked
session pills above the composer, then combines them with ordinary session
runtime/name metadata. Core does not infer pill membership from spawn lineage;
lineage remains navigation provenance only. Extensions must re-report durable
obligations on session start and clear the snapshot only when no wakeup is owed.
The last atomic declaration remains authoritative across reload or idle disposal
until the replacement instance re-reports it, without rewriting prior history.

Automation can query `GET /api/sessions/:id/status`; `trackedWorkers` is also the
current direct dependency snapshot, while `settled` means the session is idle,
has no finished-worker wakeups pending, and every tracked worker is recursively
settled. A `settlement_dependencies_changed` event publishes snapshot changes to
browser clients, and a `session-settled` event is emitted on the existing
replayable WebSocket stream when `settled` transitions from false to true.

From the checkout root, install the extension entry and **both adjacent helpers**,
plus the companion skill:

```bash
mkdir -p .pi/web/extensions/session-orchestrator ~/.pi/agent/skills
cp examples/pi-web-extensions/session-orchestrator.ts .pi/web/extensions/session-orchestrator.ts
cp examples/pi-web-extensions/session-orchestrator/delivery.ts .pi/web/extensions/session-orchestrator/delivery.ts
cp examples/pi-web-extensions/session-orchestrator/messages.ts .pi/web/extensions/session-orchestrator/messages.ts
cp examples/pi-web-extensions/session-orchestrator/read.ts .pi/web/extensions/session-orchestrator/read.ts
cp -r examples/pi-web-skills/session-orchestration ~/.pi/agent/skills/session-orchestration
```

Keep all three extension files together when updating or installing globally. The helper
directory has no `index.ts`, so it is not separately auto-loaded as an extension;
its runtime imports are self-contained. Update core and installed extension files
together, then reload resources. Copies need manual updates; symlinks follow source
changes. Process claims survive same-protocol resource reloads.

To uninstall this project copy, remove all four installed files (the skill is separate):

```bash
rm .pi/web/extensions/session-orchestrator.ts .pi/web/extensions/session-orchestrator/delivery.ts .pi/web/extensions/session-orchestrator/messages.ts .pi/web/extensions/session-orchestrator/read.ts
rmdir .pi/web/extensions/session-orchestrator
```

Then reload resources. `rmdir` leaves a nonempty helper directory untouched.

The skill at
[`examples/pi-web-skills/session-orchestration/SKILL.md`](../examples/pi-web-skills/session-orchestration/SKILL.md)
teaches the delegation loop: what to delegate, how to write self-contained worker
tasks, how to pick a category, and why ending your turn while workers run is
correct.
