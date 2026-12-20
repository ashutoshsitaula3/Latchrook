# Replay v4.0.0

This release adds repeated webhook verification, controlled retry offsets and an interactive local receiver comparison.

- The CLI requires three informative relay overlaps per race scenario by default. Non-overlapping successful rounds are reported separately. Missing evidence can still produce exit 2.
- Three SQLite examples reproduce a stale read, enforce a unique order and demonstrate work lost after a claim commits.
- Calibration groups six-round runs by latency and reports detection, false assurance and unresolved runs. Additional controls model lagging probes and unrelated audit records.
- CLI setup, JUnit output, GitHub annotations and a data-directory lock support local and CI workflows.
- The Pages workflow publishes only a fresh static recording. The backend remains local.

## Upgrade notes

Stop Replay and back up the data directory before starting this version. Historical reports retain their original verdicts. A CLI run with fewer than three rounds needs an explicit lower threshold to earn exit 0. Review the README before interpreting the results. The browser's short 1-round mode uses one required overlap.

## Release checks

Run the commands in the README evidence table. For Pages, set the deployment source to GitHub Actions. Check both the integration job and the deployment job before announcing a live URL. The Docker smoke test uses the container's own loopback interface. Compose has been removed.
