# Unreleased

## Upgrade actions

- If you open pi-web through a hostname, set `PI_WEB_AUTH_ORIGIN` to the exact public origin, including a nonstandard port; HTTPS is strongly recommended. Automatic matching-Host trust is limited to canonical `localhost` and IP-literal addresses. Rejected browser mutations and WebSocket upgrades return a remediation message and log the required setting once. pi-web supports one exact public origin because browser sessions and WebAuthn credentials share one relying-party origin.
- pi-web now bundles Pi 1.10.0 (previously 0.87.1). Saved sessions, settings and extensions keep working; check these if they apply to you:
  - **Azure OpenAI:** Pi renamed the `azure-openai-responses` provider to `azure`. Rename that key in Pi's `auth.json` (or sign in again), `models.json` and `settings.json`. Then pick the default model again in pi-web's settings.
  - **Custom models:** Pi validates `models.json` more strictly, for example `contextWindow` and `maxTokens` must be positive numbers, and ignores the whole file when it is invalid. pi-web prints the reason in the server log and counts it in the session's resource diagnostics.
  - **Extensions:** `before_agent_start` also fires for runs started by an extension's custom message; read `event.prompt` only when `event.messageType === "user"`. `StringEnum()` is now typed as a plain schema: wrap it as `Type.Unsafe<...>(StringEnum(...))` when a TypeScript build relies on its inferred type. Extensions that are only loaded, not compiled, need no change. Component `render()` returns a read-only array. See Pi's changelog for the removed `showCacheMissNotices` and install-telemetry settings.
  - **Removed models:** Pi's catalog dropped models their providers retired. A session saved with one of them opens with another model; the server log names the replacement.

## Changed behavior

- Stop pressed while a prompt is still being prepared (credential check, pre-run compaction, extension start hooks) now leaves that prompt in the transcript as a stopped turn. Pi 1.x treats the run as started from that point, so pi-web stops it through Pi before the first provider request instead of discarding the prompt with an error.
- The session counts as busy from the moment a run starts preparing. A message sent during that time is queued into the run instead of failing with "Agent is already processing".
- Pi's prompt-cache warming between runs (`"cacheWarming": "idle"`, Pi's new default) stays off in pi-web unless you set it in Pi's global `settings.json`. pi-web keeps many finished sessions open, such as every tab and every worker, and each of them would go on paying for refreshes. Warming during a run is unchanged.
- The tokens and cost shown for a session are now the figures Pi reports for it, and pi-web no longer adds them up itself. The total includes what Pi records outside assistant messages: compaction and branch summaries, cache refreshes, and usage reported by tools and extensions. A session that was compacted can show a slightly higher cost than before; it never shows a lower one.
- The model sees Pi 1.10.0's built-in system prompt, which is shorter and names the model it is sent to, and `find` path patterns are now relative to the search directory: `src/*.ts` no longer matches `pkg/src/a.ts`; use `**/src/*.ts`.

## New

- pi-web sessions load Pi's own MCP, tool search and codemode extensions, configured exactly as for the `pi` command:
  - **MCP servers:** list them in `mcp.json` in Pi's agent directory (`~/.pi/agent/mcp.json`). A server with `"exposure": "direct"` adds its tools to the model's tool list; the default exposure reaches them from codemode scripts; `"deferred"` loads them on demand through tool search. A project's `.pi/mcp.json` is read only for a trusted project.
  - **Codemode and tool search:** turn them on with `"defaultTools": ["+codemode", "+tool_search"]` in Pi's `settings.json`. An MCP server that needs one turns it on by itself.
  - **Turning one off:** add `-builtin:mcp`, `-builtin:codemode` or `-builtin:tool-search` to the `extensions` setting.
  - A session without any of this configuration is unchanged: same tools, same system prompt. It only gains the `/mcp` command.
  - A codemode run is one card: the script as highlighted code with a Copy button, the calls it made to other tools as a list (status, arguments, duration, and the error of a failed call), and what it printed with JSON indented. A script written on one line is broken after each statement for reading; Copy gives it as written. The card is the same while the script runs and after a reload. A call's own result is not shown, because Pi does not save it.
  - Pi's llama.cpp provider is still exclusive to the `pi` command.
  - Not yet supported: signing in to an MCP server that uses OAuth (`/mcp login`) from a browser on another machine. The sign-in link is shown, but Pi then asks for a pasted address through the browser's own dialog, which covers the link. Servers that need no sign-in, and stdio servers, are unaffected.
- What an extension says outside the conversation now stays on screen. The answer to an extension command (for example `/mcp`), a warning, an error or a sign-in link used to vanish as soon as the transcript refreshed. The server now keeps these notices with the loaded session and every browser draws them where they were said, under the command that produced them. A web address in a notice is a link. Each notice can be dismissed, which removes it in every open browser. Notices are not saved in the session file: they last until the session is unloaded or the server restarts. `ctx.ui.notify()` is what produces them, so an extension that notifies often now leaves a row each time: the same text repeated in the same place is kept once, and [the extension guide](../pi-web-extensions.md#what-ctxuinotify-does-in-pi-web) describes the rules.
