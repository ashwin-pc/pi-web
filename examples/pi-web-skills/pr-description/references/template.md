# Description scaffold

Adapt placeholders to verified facts; never publish this scaffold unfilled. Preserve the repository's headings. For this repository, the following keeps `What changes`, `Before and after evidence`, and `Validation` while placing the required content in order.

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
- <Developer concerns: compatibility, policy vs core/SDK, failure paths, migration, or known limits. Omit irrelevant categories.>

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
