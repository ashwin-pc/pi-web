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
- **Single keys** (`.`, `G`, `1`) act only while no text field has focus and no menu, popover or dialog is open. Shortcut help has a switch to turn them off.

A digit or a symbol key (`.`, `/`, `?`, `1`) works whether or not your keyboard layout needs Shift to type it.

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
| Keep the session in the window in front, or remove it | `Ctrl/Cmd+Shift+P` |
| Rename the session | `F2` |
| Changes in git, Files, conversation tree, session details | `G`, `F`, `T`, `I` |
| Leave zen mode | `Esc` (it is turned on with the header button or from action search, never by a key) |
| Action search | `Ctrl/Cmd+K` |
| Shortcut help | `Ctrl/Cmd+/` or `?` |

## Keys for extensions

An extension declares the keys for its own contribution, so adding or moving a key never needs a change to pi-web. A panel's key opens and closes it; a dictation capture's key starts and finishes a recording. pi-web's own keys win over a declared key.

Keys in effect are listed in shortcut help and the action search with everything else. The contract for extension authors (the `shortcut` field, its validation and what a key does for each kind of contribution) is in [pi-web-extensions.md](pi-web-extensions.md#keyboard-shortcuts).
