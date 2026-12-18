# Keyboard shortcuts

Two ideas, kept separate: **most daily actions have a key**, and **every key is easy to find**.

## Finding a key

| Surface | How to open it | What it shows |
| --- | --- | --- |
| Action search | `Ctrl/Cmd+K`, the launcher's "Search actions", or press and hold the launcher | Every action, and sessions by name once you type. Enter runs. Each action shows its key. |
| Shortcut help | `?` or `Ctrl/Cmd+/`, or the keyboard button in the sessions drawer footer | Every shortcut in effect, grouped and filterable. |
| Tooltips | Hover a button | The title ends with the key, for example "Sessions (Ctrl+B)". |

## Two kinds of key

- **Chords** (`Ctrl/Cmd+…`, `F2`) work while you type.
- **Single keys** (`.`, `G`, `1`) act only while no text field has focus and no menu or dialog is open. Shortcut help has a switch to turn them off.

No shortcut acts while a dialog, the folder picker or a fullscreen view owns the screen, except the two that open shortcut help and the action search.

## pi-web's own keys

| Action | Key |
| --- | --- |
| Send the prompt, from anywhere, when it can be sent | `Ctrl/Cmd+Enter` |
| Stop the response | `Ctrl/Cmd+.` (and `Esc` in the composer) |
| Focus the composer, or comment on selected text | `.` |
| Start a slash command | `/` |
| Attach files | `Ctrl/Cmd+U` |
| Expand or collapse the editor | `Ctrl/Cmd+Shift+E` |
| Choose a model | `Ctrl/Cmd+Shift+M` |
| Cycle the reasoning level | `Ctrl/Cmd+Shift+L` |
| New session | `Ctrl/Cmd+Shift+O` |
| Change the folder of a new session | `Ctrl/Cmd+D` (only on a new session; type to filter, Enter takes the first match) |
| Toggle the sessions drawer | `Ctrl/Cmd+B` |
| Session overview | `O` |
| Previous or next session in the lane | `Ctrl/Cmd+Shift+←/→`, or `[` and `]` |
| Go to session 1–9 in the lane | `1`…`9` |
| Pin, park, bookmark the session | `Ctrl/Cmd+Shift+P`, `K`, `B` |
| Rename the session | `F2` |
| Git, Files, conversation tree, session details | `G`, `F`, `T`, `I` |
| Action search | `Ctrl/Cmd+K` |
| Shortcut help | `Ctrl/Cmd+/` or `?` |

## Keys for extensions

**An extension declares the keys for its own contribution.** Adding or moving a key is a change to the extension, never to pi-web. pi-web decides what a key *does* for each kind of contribution and where it may fire; the extension decides *which* key.

```ts
// A panel: the key opens it, and closes it when it is showing.
ctx.ui.web.setPanel("notes", {
  title: "Global notepad", label: "Notepad", icon: "notebook-pen",
  shortcut: { key: "n" },
  render,
});

// An audio capture (dictation): the key starts it, and finishes a recording.
ctx.ui.web.contribute("dictation", {
  slot: "composer-input", kind: "capture", title: "Dictate",
  capture: { media: "audio" },
  shortcut: [{ key: "," }, { key: ",", mod: true }],
  invoke,
});
```

| Contribution | What its key does |
| --- | --- |
| `panel` | Opens the panel, or closes it when it is the one showing. |
| `composer-input` capture | Starts the capture: on the selected assistant text (a new comment), in the comment being edited (chords only), or else in the composer. The same key finishes a recording. `Esc` cancels; that key is pi-web's and is shared by every capture. |

The rules for `shortcut`:

- One shortcut or a list of up to four: `{ key, mod?, shift? }`.
- `key` is one visible character (`"n"`, `","`) or `"F1"` to `"F12"`. Named keys such as Enter and Escape are not accepted.
- `{ key: "n" }` is a single key: it acts only while no text field has focus, and stops when the user turns single keys off. Declare a chord as well if the action should be reachable while typing.
- `{ key: "n", mod: true }` is `Ctrl+N`, or `Cmd+N` on macOS. `shift: true` adds Shift and needs `mod`.
- For a single key that is not a letter, declare the character itself, such as `"!"` or `"?"`. It matches whether or not the user's keyboard layout needs Shift to type it.
- An unusable value throws a `TypeError` when the contribution is registered.
- **pi-web's own keys win.** A declared key that pi-web uses, or that an earlier contribution already took, is ignored, and the browser console says so. The contribution still works and is still listed in the action search.
- The browser keeps a few chords for itself (for example `Ctrl/Cmd+N`, `T` and `W`); a page cannot take those.

Whatever is in effect appears in shortcut help, in the action search, in the launcher tooltip for a panel, and in the tooltip of a capture's button. A contribution with no declared key has no key; it is still in the action search.

An older pi-web ignores `shortcut`, so an extension can declare it unconditionally.
