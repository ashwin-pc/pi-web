# Before and after diagrams

Use two labelled Mermaid blocks, one for the actual pre-PR baseline and one for the final PR head. Include their SHAs in adjacent captions. Show the smallest call path, data flow, component relationship, or authoring workflow that explains the change. Keep node names and layout comparable so the difference is easy to spot.

## Architectural truth

- Verify nodes and arrows from both versions. Do not add the new feature to the before diagram to make the pair look symmetrical.
- Before can show a missing route, rejected input, manual step, or existing fallback only if that was true. “Not implemented” is not evidence of a particular failure response.
- Distinguish who decides from who executes: application policy, core state/processing, SDK interfaces, and external services are different responsibilities. Draw only boundaries relevant to this PR.
- Do not portray a helper extraction as a new service, an SDK wrapper as a new core capability, or a configuration default as a protocol change.
- Prefer concrete labels such as “app checks permission” over “smart orchestration layer.” Note unchanged boundaries when that prevents a misleading interpretation.
- If discussing an intermediate revision, label it separately. It cannot replace the pre-PR baseline.

## When architecture is unchanged

The requested description still needs the before/after diagram pair. Use an accurately scoped flow rather than fabricating a structural redesign:

- UI copy/style: the same user action and rendering path, with the changed visible result labelled.
- Bug fix: the relevant input, branch/condition, and result in each version.
- Tests: the same production path, but show the old and new coverage/validation workflow; explicitly say production architecture is unchanged.
- Documentation/skill: the prior authoring/discovery workflow versus the documented workflow; do not claim readers previously had no guidance unless verified.

If no meaningful difference can be diagrammed, keep the pair identical at the relevant scope and state what changed outside it. Do not invent arrows merely to make the diagrams different. Diagrams explain scope; actual captures or observed outputs prove behavior.

## Rendering

Prefer a short `flowchart LR` with quoted labels and stable node identifiers. Use a sequence diagram when ordering or ownership is the crux. Avoid implementation inventories, giant graphs, decorative nodes, and unsupported Mermaid syntax. Check the rendered preview when available; otherwise disclose that rendering was not verified rather than claiming it was.
