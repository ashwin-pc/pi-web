# Evidence reviewers can inspect

Every PR needs matched before **and** after evidence, including documentation and infrastructure changes. Diagrams and a list of test commands are not evidence of observed outcomes. Evidence should let a reviewer understand the result without running code.

## Capture the same scenario twice

Record the exact base/head SHAs and comparison merge-base, plus the actual tested SHAs. Capture the same input/action in comparable environments and note any difference in fixtures, mocks, dependency versions, viewport, or configuration. Mark mock-backed evidence as such; it is not proof of a live integration.

- **UI experience changes:** embed paired screenshots or a short before/after recording. Use the same scenario, viewport, and relevant state. A screenshot of test output is not a substitute for showing the changed UI.
- **Non-UI changes:** include concrete before/after CLI output, request/response pairs, generated content, or test output. Quote the meaningful output inline with the command, status/exit code, scenario, and tested SHA. Keep enough context to prove the stated behavior.
- **Docs/skills:** show an observed difference such as an absent/present maintained file, discovered skill metadata, or the actual authoring output for the same request. A file-presence check proves availability only, not model compliance or output quality. State that limit.
- A new regression test may be run against both versions to demonstrate failing-before/passing-after, but disclose that the harness/test was added for the comparison. Distinguish an expected baseline failure from unrelated environment failures.

Never write an expected output as though it was observed. If the old version cannot be run, use trustworthy existing artifacts tied to its SHA or identify the missing baseline evidence explicitly. Do not manufacture a before result.

## Validation status is version-specific

List exact commands and observed results, including relevant pass/fail counts. Link to CI runs where useful and verify their commit SHA and conclusion. A queued run is pending, an interrupted run is incomplete, and an old-SHA pass is historical—not a pass on the current head. Report failed and unrun checks and their reasons honestly. If the final change is only a PR body edit, say so rather than inventing a new code SHA.

## Storage, access, and privacy

- Keep review-only screenshots, recordings, metrics, and scratch reports out of commits. Use ignored locations such as `.pi/web/artifacts/`, `docs/evidence/`, or `.github/evidence/`, verifying ignore rules first.
- Maintained fixtures, visual regression baselines, and product/documentation assets are different: they can remain tracked when intentionally maintained.
- Publish review evidence as PR attachments or durable links that intended reviewers can access. Verify permissions and embed the media in the PR body where supported. Do not treat a local filesystem path, a session-private artifact URL, localhost, or a private chat link as a reviewer-accessible attachment.
- Local pi-web `/api/artifacts/...` links can help the current user inspect captures; they are staging links, not automatically portable PR evidence. Upload or publish appropriately before claiming the PR evidence is ready.
- Remove credentials, tokens, personal data, and sensitive mock content before capturing or publishing. Do not read ambient browser credentials to automate evidence gathering; follow repository-approved sign-in and API token flows.

Before publishing, open the links with reviewer-equivalent access when possible. If that cannot be checked, state the limitation. Keep the evidence small, legible, and directly tied to each claim.
