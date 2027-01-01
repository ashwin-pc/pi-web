# Visual baselines

Playwright screenshots use platform system fonts. The root snapshot files are
macOS baselines, which the README and website also publish. `linux/` contains
separate Linux baselines; `playwright.config.ts` chooses the platform directory
without changing comparator tolerances or skipping tests.

- **Linux** baselines are checked on every pull request by the `e2e` jobs in
  `.github/workflows/pr.yml`.
- **macOS** baselines are checked by `.github/workflows/macos-screenshots.yml`
  after a change lands on `main`. A pull request that changes the UI should
  update both sets. Run that workflow by hand on the branch to check the macOS
  set before merging; its artifact contains the actual images.

Windows has no maintained baseline yet (missing snapshots fail normally).

The initial Linux baselines were captured from **unmodified upstream
`f3cbddc7395923cb799e3732290fdcb61e7ee05f`**, not from the issue-170 UI, using:

- Playwright 1.59.1, Chromium/headless-shell revision 1217 (147.0.7727.15).
- Linux x86_64 with DejaVu, Liberation, FreeFont and URW Base35 fonts installed.
- The production build and the configured mobile, tablet and desktop projects.

The overview preview baselines were added on Linux ARM64 with the same
Playwright/Chromium revision and font families, from otherwise unchanged
upstream UI. Their ordinary comparison runs also pass with the initial Linux
font setup; architecture is not a reason to recapture different font metrics.

Check the installed fonts before comparing or capturing Linux baselines. In
particular, `fc-match Arial` should resolve to **Liberation Sans**, not Nimbus
Sans. A minimal Amazon Linux installation may have only DejaVu and URW Base35;
it also needs Liberation and FreeFont to match the baseline environment. Missing
fonts change Mermaid node dimensions, not just antialiasing. Install the missing
font families (or provision them through a scoped Fontconfig configuration) rather
than recapturing the existing baselines or changing the comparator tolerance.

The macOS files were not regenerated. New platform fixtures must be inspected,
then verified with an ordinary comparison run (no `--update-snapshots`).
Do not copy baselines between platforms or raise diff tolerances to hide font
metric differences. Browser upgrades and intentional UI changes require review
of the affected platform baselines.

To validate:

```sh
npm run build
npx playwright test tests/e2e/visual.spec.ts tests/e2e/minimal-visual.spec.ts --retries=0
```

To intentionally capture a new baseline, add `--update-snapshots=missing` to that
command, inspect the generated images, then run again without that option.
Playwright reports new missing baselines as failures during their first capture;
only the subsequent comparison is validation.
