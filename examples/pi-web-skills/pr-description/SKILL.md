---
name: pr-description
description: Write clear PR descriptions with before-and-after Mermaid diagrams and reviewer-visible evidence. Use when writing, updating, or reviewing PR descriptions.
---

# PR description

Make the result understandable without reading the implementation or running code.
Keep language simple, claims precise, and the core architectural change visible.

## Load the guidance

Resolve these paths relative to this skill directory, not the working directory.
Read [workflow](references/workflow.md) and [template](references/template.md) first.
Read [diagrams](references/diagrams.md) before drawing the before/after pair.
Read [evidence](references/evidence.md) before collecting or claiming validation.
Load repository `AGENTS.md` instructions and its PR template; preserve their requirements.

## Required order

1. One line or short paragraph saying what the PR does and why.
2. Before **and** after Mermaid diagrams showing the crux of the change.
   Use a scoped call/data/workflow view if there is no structural change; never invent one.
3. Main code changes, user behavior, and developer concerns.
4. **System impact**, required in every description: what changes for stored data, rollback,
   interfaces, how it runs, running clients, and limits and errors, or "None".
   Work it out from the diff, not from memory (see workflow). Add a small diagram when an
   impact happens in steps over time or involves several versions at once.
5. Matched before/after evidence: screenshots or a recording for UI experience changes;
   concrete observed outputs or test results otherwise. Include validation and limitations.

Fit this order within the repository's template headings rather than replacing them.
A diagram explains a change; it does not substitute for observed before/after evidence.

## Truth and safety

- Compare the actual pre-PR base with the final PR state, not an earlier PR revision.
- Record exact base/head and tested SHAs; distinguish observations from expectations.
- Separate application policy, core behavior, and SDK responsibilities when relevant.
- Never report queued, interrupted, stale-SHA, or unrun checks as passing on the final SHA.
- Do not commit review-only captures or reports. Use ignored local storage, then publish
  durable evidence accessible to reviewers; local paths and private chat links do not suffice.
- Keep maintained fixtures, regression baselines, and product/docs assets distinct from review-only evidence.
- Preserve unrelated changes. Do not edit or publish a PR without the requested authority.

## Use

Invoke `/skill:pr-description` after discovery; see workflow for safe installation.
New installations need `/reload` or a new session for automatic discovery (no server restart).
An existing session can read this file and the required references and use them immediately.
