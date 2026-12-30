## What changes

<!-- Describe the user-visible problem and the resulting behavior. Link the issue. -->

## System impact

<!-- Required for every PR. Write "None" if this PR changes none of the areas below.
Otherwise explain each change in plain language, so a reader understands it without reading the code.
- Stored data: which file, database, browser storage or format version changes, and what happens to existing data on upgrade.
- Rollback: can the previous version still read the data afterwards? If not, what breaks and how to recover.
- Interfaces: HTTP routes or payloads, events, the extension API, CLI commands or flags, settings keys or environment variables.
- How it runs: processes, ports, background jobs, permissions, security boundaries, new dependencies.
- Running clients: what happens to open tabs, extensions and scripts still on the previous version.
- Limits and errors: new limits, or errors handled differently.
Delete the rows that do not apply.
When an impact happens in steps over time (upgrade, migration, rollback) or involves several parties on different versions (open tabs, extensions, the server), add a small Mermaid diagram below the table. Show what exists before the upgrade, what changes it, and any step that cannot be undone. A diagram is not needed for "None" or for simple one-line rows.
-->

| Area | What changes |
| --- | --- |
| Stored data | <!-- What is stored differently, and what happens to existing data on upgrade --> |
| Rollback | <!-- Whether the previous version still works afterwards, and how to recover if not --> |
| Interfaces | <!-- Routes, events, extension API, CLI, settings or environment variables --> |
| How it runs | <!-- Processes, permissions, security boundaries, dependencies --> |
| Running clients | <!-- Open tabs, extensions or scripts on the previous version --> |
| Limits and errors | <!-- New limits, or errors handled differently --> |

## Before and after evidence

<!-- Required for every PR. Show each behavior changed by this PR.
UI changes: embed matching screenshots of the same scenario before and after, inline in this description (an animated GIF if motion matters). A link to evidence elsewhere is not enough; open the PR page and check that every image renders.
Non-UI changes: include concrete observed outputs, request/response examples, or failing-before/passing-after test results.
Do not commit review-only screenshots, recordings, metrics, or reports. Host them outside the repository, for example in a gist (see AGENTS.md), and embed them here; only material that cannot render inline, such as a long report, may be a link.
This restriction does not apply to maintained test fixtures, visual regression baselines, or product/documentation assets.
Use durable links accessible to reviewers. State the scenario, versions tested, and any relevant mock data. Do not include credentials or personal data.
-->

| Before | After |
| --- | --- |
| <!-- Screenshot, recording, or observed output --> | <!-- Matching screenshot, recording, or observed output --> |

## Validation

<!-- List the checks performed and their results. State any checks not run or limitations. -->
