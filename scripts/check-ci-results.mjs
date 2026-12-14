#!/usr/bin/env node
// Keep the required `test` check fail-closed even when a dependency is skipped,
// cancelled, absent, or a future workflow edit forgets to supply its result.
const expected = ["checks", "e2e-mobile", "e2e-tablet", "e2e-desktop"];
const results = process.argv.slice(2);
const passed = results.length === expected.length && expected.every(name =>
  results.filter(result => result.startsWith(`${name}=`)).length === 1 &&
  results.includes(`${name}=success`),
);
for (const result of results) console.log(result);
if (!passed) console.error("Required checks and all three E2E groups must succeed.");
process.exitCode = passed ? 0 : 1;
