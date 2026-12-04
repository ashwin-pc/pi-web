# Description scaffold

Adapt placeholders to verified facts; never publish this scaffold unfilled. Preserve the repository's headings. For this repository, the following keeps `What changes`, `System impact`, `Before and after evidence`, and `Validation` while placing the required content in order. If the repository's template has no System impact heading yet, keep the section anyway, directly after `What changes`.

````markdown
## What changes

<One sentence or short paragraph: what this PR changes and why. Link the issue if relevant.>

### Before — <baseline short SHA>

```mermaid
flowchart LR
  A["Actual input"] --> B["Actual prior handling"]
  B --> C["Observed prior result"]
```

### After — <head short SHA>

```mermaid
flowchart LR
  A["Same input"] --> B["Verified final handling"]
  B --> C["Observed final result"]
```

<Optional short explanation of the crux; diagrams are schematic and must be replaced with the actual flow.>

### Code and behavior

- <Main implementation change and its ownership boundary.>
- <What users experience differently; what stays unchanged.>
- <Developer concerns: policy vs core/SDK, failure paths, or known limits. Omit irrelevant categories. Stored data, compatibility and rollback go in System impact below.>

## System impact

<Required. Write "None" only after checking every area below against the diff. Otherwise fill each row that applies in plain language, so a reader understands it without reading code, and delete the rest.>

| Area | What changes |
| --- | --- |
| Stored data | <What is stored differently (file, browser storage, format or version), and what happens to existing data on upgrade> |
| Rollback | <Whether the previous version still works afterwards, and how to recover if not> |
| Interfaces | <Routes or payloads, events, the extension API, CLI commands or flags, settings or environment variables> |
| How it runs | <Processes, ports, background jobs, permissions, security boundaries, dependencies> |
| Running clients | <What open tabs, extensions or scripts still on the previous version can and cannot do> |
| Limits and errors | <New limits, or errors handled differently> |

<When an impact happens in steps over time (upgrade, migration, rollback) or involves several parties on different versions (open tabs, extensions, the server), add a small Mermaid diagram here. Show what exists before, what changes it, and any step that cannot be undone. A diagram is not needed for "None" or for simple one-line rows.>

## Before and after evidence

Scenario: <same action/input and environment; relevant mocks or fixtures>.
Versions: base `<full SHA>`, head `<full SHA>`, comparison merge-base `<full SHA>`.
Tested versions: <exact SHAs if different, with the gap explicitly stated>.

| Before | After |
| --- | --- |
| <Embedded screenshot/recording or concrete observed output, with reviewer-accessible source link> | <Matching capture or observed output, with source link> |

<Repeat for distinct changed behaviors. Explain what each pair proves and its limitations.>

## Validation

- `<command or check>` at `<tested SHA>`: <observed result, counts, and source link where useful>.
- Not run / pending / interrupted / failed: <accurate status and reason>.
````

For UI changes embed actual paired screenshots or a short recording of the same scenario, not just links to a test command. For non-UI changes include concrete output inline so reviewers need not run anything. Render Mermaid as fenced `mermaid` blocks, not screenshots or ASCII art. Diagrams remain required even for non-architectural changes: label their narrow scope and keep unchanged architecture honest.
