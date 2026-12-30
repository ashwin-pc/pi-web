# Frontend architecture

The frontend is intentionally plain TypeScript on top of Vite. It is organized as small feature controllers instead of a framework component tree.

## Entry point

`src/main.ts` should stay a composition/bootstrap file. It is responsible for:

1. importing global CSS;
2. creating shared objects (`elements`, `state`, `api`);
3. constructing feature controllers;
4. wiring cross-controller callbacks; and
5. starting the initial state refresh and WebSocket connection.

Avoid adding feature logic directly to `main.ts`. If a change needs more than a small wiring callback, put it in the feature module that owns the behavior.

## Shared app objects

- `src/app/elements.ts` - all required DOM lookups and viewport-height syncing.
- `src/app/types.ts` - shared frontend state and API/event types.
- `src/app/api.ts` - auth headers and WebSocket URL construction.
- `src/app/icons.ts` - shared Lucide icon helpers.

Feature modules receive the pieces they need explicitly. Prefer passing `state`, `elements`, `api`, and callbacks over importing another feature module's internals.

## Feature modules

- `src/composer/composer.ts` - prompt form, slash commands, image attachments, queue mode, stop/send buttons, token form, editor expansion.
- `src/messages/messageList.ts` - chat message rendering, streaming assistant deltas, message history refresh.
- `src/messages/content.ts` - raw Pi message content parsing helpers.
- `src/markdown/render.ts` - Markdown sanitizing, syntax highlighting, lazy rendering, copy buttons.
- `src/components/imageActions.ts` - image fullscreen/download/open controls used by messages and Markdown.
- `src/tools/toolCards.ts` - running and historical tool cards.
- `src/models/modelSettings.ts` - model/reasoning popover and model selection API calls.
- `src/status/statusBar.ts` - session title/path display, title rename flow, WebSocket connection status UI.
- `src/sessions/sessionDrawer.ts` - sessions drawer, cwd grouping, new/open session flows, folder picker, empty-cwd chooser.
- `src/realtime/realtime.ts` - WebSocket lifecycle and Pi event dispatch.
- `src/files/panel.ts` - the Files panel: wires the views, the viewer and the history together. `filesHistory.ts` is what an entry of the browser's history holds, `filesLayout.ts` divides the room between list and file, `filesNavigation.ts` finds the next and previous file, `searchBar.ts` and `placesBar.ts` are the search field and the path above the list, and `conversationFiles.ts` finds the files that the conversation shows.
- `server/files/routes.ts` - the `/api/files/*` routes.
- `src/files/sessionView.ts`, `src/files/browseView.ts` - the lists of the Session and Browse views.
- `src/files/viewer.ts`, `src/files/editor.ts` - the one viewer that every view opens files in, and its source editor.
- `src/git/changesView.ts` - the list of the Changes view and the tabs extensions add to it. The other files in `src/git/` draw status, history, diffs and commits.

## The top offset

pi-web can put something above the app. Today that is the installed desktop app's title bar row (`src/styles/windowControlsOverlay.css`). Its height is the CSS variable `--app-top`, defined in `src/styles/base.css`; it is `0px` everywhere else.

A surface that is pinned to the top of the window, or sized by the window's height, starts from that variable, so it never ends up under the row:

- `top: var(--app-top)`, or `inset: var(--app-top) 0 0`, in place of `top: 0` and `inset: 0`;
- `calc(100dvh - var(--app-top))` in place of `100dvh`;
- `var(--app-height)` is already the height that is left.

Modal dialogs get this from one rule in `base.css` and need nothing of their own unless they place themselves.

A script that places something in window coordinates, such as a menu beside a button, reads the same value from `appTop()` in `src/app/elements.ts`. Wherever it keeps the thing on screen by clamping to the window's top edge, or budgets its height from `window.innerHeight`, it clamps to `appTop()` and subtracts it.

`tests/app-top-offset.test.ts` reads the stylesheets and fails when a rule pins a fixed surface to the top or uses `100dvh` without the variable. It cannot see a surface whose position and inset are in different rules, or one placed from script; the end-to-end tests in `tests/e2e/window-controls-overlay.spec.ts` open each surface under the title bar row for that.

## State and data flow

`AppState` in `src/app/types.ts` contains the shared mutable UI state. Controllers update it directly when they own the relevant interaction, then call the smallest UI update function needed.

Common shared callbacks are defined in `main.ts`:

- `updateMeta(data)` updates model/session/cwd metadata and delegates summary/status rendering.
- `refreshMessages()` reloads history and asks the tool-card controller to clear active cards.
- `refreshState()` reloads server state, model metadata, messages, and the session title.

When adding a new feature, keep ownership clear:

- rendering for a UI area should live with that area's controller;
- server calls should live in the controller that owns the user interaction;
- cross-feature updates should go through narrow callbacks passed from `main.ts`.

## Testing expectations

After TypeScript or frontend behavior changes, run:

```bash
npm run typecheck
npm run build
```

For behavior changes, also run the relevant tests or the full suite:

```bash
npm run test:unit
# After a completed build, verify the actual npm tarball boots and serves assets.
npm run test:package
npm run test:e2e
# or
npm test
# Concurrent worktrees: offset all E2E matrix ports to avoid collisions.
PI_WEB_E2E_PORT_OFFSET=12000 npm test
```
