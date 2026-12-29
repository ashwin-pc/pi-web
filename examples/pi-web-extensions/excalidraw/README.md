# Excalidraw for pi-web

pi draws diagrams, and you see them in chat as Excalidraw canvases. The canvas is view-only: you can pan and zoom, and only pi changes a diagram. To change one, ask pi.

Editing in the canvas waits for proper app support in pi-web, so that a preview can save its own file (see ashwin-pc/pi-web#269).

```mermaid
sequenceDiagram
  participant pi as pi (excalidraw tool)
  participant file as .excalidraw file
  participant chat as View-only canvas in chat
  pi->>file: create or update
  pi-->>chat: reply links the file
  chat->>file: shows it (never writes it)
  chat-->>pi: a picture of what it drew, for read with image:true
```

## What you get

- **An `excalidraw` tool** with four actions:
  - `create` writes `.pi/web/artifacts/excalidraw/<name>.excalidraw` from Excalidraw element shorthand or from Mermaid source.
  - `update` replaces the diagram, or edits it with `remove`, `patch` and `add`.
  - `read` returns one line per element. `raw: true` adds the full JSON. `image: true` adds the picture a browser last drew, so pi can check its own layout.
  - `list` shows existing diagrams.
- **An artifact preview** for every `.excalidraw` artifact, including files made at excalidraw.com and dropped in the artifact folder:
  - It fits the diagram into the frame and starts dark to match pi-web.
  - The menu has **Fit diagram**, the theme toggle (remembered for all diagrams) and Help.
  - A quiet "View only · ask pi to change it" line shows that the canvas cannot be edited.

Arrows that name both ends (`{"type":"arrow","start":{"id":"a"},"end":{"id":"b"}}`) are drawn between the shapes automatically. Mermaid diagrams are laid out when the preview opens.

## Install

From a checkout of this repository:

```sh
mkdir -p ~/.pi/web/extensions
ln -sfn "$PWD/examples/pi-web-extensions/excalidraw" ~/.pi/web/extensions/excalidraw
```

New sessions load it. Run `/reload` in an existing session. Remove the symlink to uninstall.

## Where things are stored

| What | Where | Written by |
| --- | --- | --- |
| The diagram | `.pi/web/artifacts/excalidraw/<name>.excalidraw` in the workspace | pi's tool only |
| The last picture a browser drew of each diagram | `~/.pi/agent/excalidraw-state/` (or `$PI_CODING_AGENT_DIR/excalidraw-state`, or `$PI_WEB_EXCALIDRAW_STATE_DIR`) | the preview |
| The theme choice | `excalidraw-state/prefs.json` | the preview |

The state folder only holds a cache and a preference. Deleting it loses nothing that matters. The picture is tied to the file's contents, so after pi changes a diagram, `read` says the picture is out of date until the new preview has been shown.

## Network and privacy

The preview loads React 19.1.1, Excalidraw 0.18.1 and, for Mermaid diagrams, `@excalidraw/mermaid-to-excalidraw` 2.2.2 from `esm.sh`, with pinned versions. Fonts come from the same CDN. Your browser therefore needs internet access to show a diagram. The diagram itself is never sent anywhere: the preview runs in pi-web's sandboxed, opaque-origin frame and talks to pi-web only through its private preview bridge. As with any CDN script, you are trusting esm.sh to serve the published packages.

## Limits

- A scene travels inside the preview page while the page stays under 900,000 characters (core caps preview pages at 1,000,000). Larger scenes load in chunks over the bridge. Pictures are capped at 8 MB.
- When pi updates a diagram, its reply links it again and that new card shows the new version. Older cards in the chat keep showing what they first loaded until you reload or reopen them.
