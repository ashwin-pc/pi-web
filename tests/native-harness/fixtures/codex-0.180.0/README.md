# Exact Codex 0.180.0 consumed-schema contract

Source: official npm `@openai/codex@0.180.0-darwin-arm64`, identified by the tarball URL and SHA-512 integrity in `pin.json`. Verify the downloaded tarball against that integrity before extracting it.

To reproduce, use its executable **only for schema generation** in an isolated disposable environment without credentials, network, keychain or private-home access:

```sh
codex app-server generate-json-schema --out "$PUBLIC"
codex app-server generate-json-schema --experimental --out "$EXPERIMENTAL"
node extract.mjs "$PUBLIC" "$EXPERIMENTAL"
```

`extract.mjs` lists every selected source file and named definition. It emits top-level required/property **name lists**, method names, and selected definitions retaining only validation keywords. Documentation, titles, defaults and unrelated definitions are omitted. Each source file and complete upstream schema bundle is SHA-256 pinned; extracted contracts have separate SHA-256 pins. One line represents one source file or definition. These extracts are focused assertions, not complete executable JSON Schemas.

`Config.model` is explicitly a nullable string. `Config` permits additional properties, but `profiles`, `default_profile` and `projects` are not typed properties; no particular shape for those extension values is guaranteed. `ConfigLayer.config` is unrestricted JSON. Source-layer user `profile` is an optional nullable string; project `dotCodexFolder` and user/system `file` reference `AbsolutePathBuf` (a string on the wire). Paths are native metadata, not permission grants.

Schema evidence does not establish inference readiness. Public-profile settings writes and persistent approval grants remain disabled even where experimental schemas describe them.
