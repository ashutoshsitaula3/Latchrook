# Changelog

## 5.2.0

- Select individual rounds in the workbench and read a diagnosis alongside each count.
- Distinguish HTTP failures, timeouts, malformed samples, SQLite errors and helper failures.
- Inspect the reason each smaller schedule was accepted or rejected in JSON and terminal summaries.
- Run an independent Python receiver against the CLI using only standard libraries.
- Exercise worker termination before and after commit, retry policy validation and simultaneous verification requests.

## 5.1.0

- Run `npm run demo` to reproduce and reduce an actual SQLite duplicate in a temporary directory.
- Inspect how many requests each reduction sent, including rejected candidates.
- Use `--summary` for terminal output. JSON remains the default.
- Generate the offline preview with `npm run capture`. Earlier reports remain available on their release tags.

## 5.0.0

**Breaking change** Fixed rounds now require receiver timing, just like auto. A count-only race without a duplicate returns 2. Use `--allow-relay-only` only for explicit diagnostics. Fixed rounds normally collect the entire report. Explicit strict mode and auto stop on the first missing timing or failure.

- Search local receivers with a seeded plan, reduce a failing batch and rerun it with fresh event IDs.
- Query SQLite read-only, read a local helper's count or resample HTTP probes.
- Start in Verify, compare the first concurrent batch and inspect real request intervals.
- Queue schema 5 adds report metadata. Stop the app and back up the data directory before opening it. Use the backup for a downgrade. Receiver schema remains 4.
- Retains earlier signing, route and CLI compatibility aliases. See the README for limitations.

## 4.4.0

Use **Resend event** in the dashboard or POST to `/api/resend`. Both the new endpoint and its legacy alias share the same stored idempotency keys. Internal deliveries use `x-latchrook-time` and `x-latchrook-signature`. Older signed requests remain supported. Use `LATCHROOK_SIGNING_SECRET` for CLI signing.

## 4.3.1

The dashboard, CLI, report downloads and offline preview use the new name. Existing database files, signing headers, environment variables and API routes remain compatible.

## 4.3.0

Auto mode now requires receiver windows. A count-only probe returns exit 2 at the first race trial without timing unless an actual failure was observed. For a diagnostic run with the old behavior, use `--allow-relay-only`. Fixed rounds keep their previous evidence policy unless strict timing is requested.

- Reports include the stop reason. Strict runs stop early. Empty and disjoint timing arrays remain non-qualifying.
- Clean instrumented scenarios show a fixed-sample reference to illustrate uncertainty. Adaptive runs do not establish a production risk bound.
- Run `npm run gates` to compare policies and `node checks/cli-study.js` to verify the default through fresh CLI processes. GitHub Actions now runs the gates walkthrough.

## 4.2.0

- The CLI now defaults to adaptive rounds. Pin `--rounds 6` for the previous fixed schedule. Auto stops at the first confirmed failure and reports the scenarios reached.
- Use `--require-receiver-timing` for a strict CI gate. Without it a relay-only success still exits 0 and emits a warning.
- Repeat `--target` to test multiple instances with an aggregate probe. Timing windows across processes require a shared epoch clock.
- Run `npm run gates` for the terminal demo and `node checks/measure.js` to reproduce the study. The public preview uses synthetic recordings only.

## 4.1.0

Run `npm run evidence` for a side-by-side demonstration of network overlap, receiver overlap, duplicate orders and a database-enforced unique write.

- Verify accepts optional receiver intervals and identifies relay-only evidence. Valid disjoint windows disqualify a successful race round. Existing exit codes and minimum thresholds are preserved.
- The dashboard displays both measurements and expandable receiver intervals. Reports, CLI annotations and JUnit include evidence labels.
- SQLite fixtures include a zero-delay stale read and two receivers with a 12 ms quiet period. Separate-process experiments record both concurrency levels and timing disagreements.
- The extended probe is optional. Historical reports are unchanged. Receiver timing and loss confirmation are self-reported. Treat the results as evidence about the observed workload only.

## 4.0.0

This release adds repeated webhook verification, controlled retry offsets and an interactive local receiver comparison.

- The CLI requires three informative relay overlaps per race scenario by default. Non-overlapping successful rounds are reported separately. Missing evidence can still produce exit 2.
- Three SQLite examples reproduce a stale read, enforce a unique order and demonstrate work lost after a claim commits.
- Calibration groups six-round runs by latency and reports detection, false assurance and unresolved runs. Additional controls model lagging probes and unrelated audit records.
- CLI setup, JUnit output, GitHub annotations and a data-directory lock support local and CI workflows.
- The Pages workflow publishes only a fresh static recording. The backend remains local.

## Upgrade notes

Stop the server and back up the data directory before starting this version. Historical reports retain their original verdicts. A CLI run with fewer than three rounds needs an explicit lower threshold to earn exit 0. Review the README before interpreting the results. The browser's short 1-round mode uses one required overlap.

## Release checks

Run the commands in the README evidence table. For Pages, set the deployment source to GitHub Actions. Check both the integration job and the deployment job before announcing a live URL. The Docker smoke test uses the container's own loopback interface. Compose has been removed.
