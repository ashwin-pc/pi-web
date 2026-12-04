# Workflow

## Inspect before drafting

1. Read repository instructions and `.github/PULL_REQUEST_TEMPLATE.md` (or the active PR template). Preserve required headings and evidence rules; add subsections to satisfy the requested order.
2. Inspect the target PR, current body, commits, and full diff. Record repository, PR number, target base, exact base/head SHAs, and the merge-base used for comparison. A branch name alone is not a version.
3. Choose the real pre-PR state: normally the merge-base of the PR head and target base. Explain a different baseline if needed. Do not silently use the original PR head or an intermediate fix as “before.”
4. Trace changed behavior in both versions. Check the actual call path and ownership boundaries. List what stays the same as well as what changes; do not infer a new capability from a renamed function.
5. Work out the system impact from the diff, not from memory. Check each area in turn: stored data and its format or version, interfaces other code relies on, how pi-web runs, compatibility with tabs, extensions and scripts already running, and limits or error handling. For each change, find the code and say in plain language what changes, what happens to existing data and to running clients, and whether it can be rolled back. Write "None" only after checking every area.
6. Read `diagrams.md` and `evidence.md` in this directory, then gather matched evidence. Use isolated worktrees or existing CI artifacts for old versions; do not reset a user's working tree.
7. Draft with `template.md`. Put the short summary first, diagrams second, code/behavior/developer notes third, the System impact section fourth, and observed evidence fifth, retaining repository headings.

## Review and publish

- Check every diagram edge and claim against the diff and observed behavior. Distinguish app-level policy from core mechanisms and SDK API guarantees.
- Match evidence to each changed behavior. Name the scenario, inputs/mocks, versions, results, and relevant limits. Include unexpected failures instead of hiding them.
- A description-only edit does not invalidate a code check, but any code change does: identify the SHA actually tested. Never transfer an earlier pass to newer code by implication.
- Save a draft before updating a remote PR. If asked only to review, give corrections without publishing. If authorized to update, preserve useful existing context, publish, then read back the rendered body and check links/diagrams.
- Report unresolved evidence gaps plainly; do not claim the description is complete while required before/after evidence is missing.

## Install this example in user space

Keep the source in a persistent checkout so the symlink survives the session. Review the skill first. From the checkout root, use an absolute target and refuse collisions in both discovery locations:

```bash
(
source_dir="$(pwd -P)/examples/pi-web-skills/pr-description"
test -f "$source_dir/SKILL.md" || exit 1
for destination in "$HOME/.pi/agent/skills/pr-description" "$HOME/.agents/skills/pr-description"; do
  if [ -e "$destination" ] || [ -L "$destination" ]; then
    printf 'Already exists; inspect without overwriting: %s\n' "$destination"
    exit 1
  fi
done
mkdir -p "$HOME/.pi/agent/skills"
ln -s "$source_dir" "$HOME/.pi/agent/skills/pr-description"
)
```

Never delete an unknown file or symlink to make installation succeed. Keep the checkout available while the skill is installed. No SDK extension or runtime code is needed.

Run `/reload` or start a new session for automatic skill discovery, then use `/skill:pr-description write the description for PR <number>`. No server restart is needed. An active agent can use it immediately by manually reading `SKILL.md` and all required references; merely installing or mentioning the skill is not using it.
