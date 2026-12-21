# Contributing to Latchrook

## Local setup

Use Node.js 24. There are no runtime packages to install. Start a disposable workspace with `DATA_DIR=$(mktemp -d) npm start` in a POSIX shell. Never aim tests at a handler that can charge a card, send a real notification or change a production database.

## Before a pull request

1. Describe the failure with a short synthetic example. Include expected effects, observed effects and any missing evidence.
2. Write a regression test. Keep clock and scheduler tests deterministic where possible. Timing experiments should record both sample size and inconclusive outcomes.
3. Run `npm test` and `npm run examples`. For interface changes, run `npm run capture`, then `python checks/browser.py` and `python checks/preview.py` with the Playwright and Chromium setup from the integration workflow.
4. For relay or verdict changes, run `npm run --silent calibrate > new-results.tsv`. Compare both the per-run outcomes and the non-applicable round counts. Include hardware and Node version. Explain any change in sample size or concurrent load.
5. Share the exact commands and limitations in your pull request. Check staged files for credentials, private configurations, database files and custom traces.

## Design constraints

Keep runtime dependencies at zero, use native ES modules, and keep targets restricted to loopback. Use bound SQL parameters. Never hold a queue write transaction across a network request. Preserve the distinction between an observed duplicate, confirmed lost work, insufficient evidence and an untested timing window. Make migrations additive and test older database fixtures. Use synthetic inputs for all recorded reports.

See SECURITY.md before reporting a security issue.
