# Historical notes for v4.4.0

These experiments and commands use v4 policies. In v5 fixed rounds also require receiver timing by default. See the [current guide](../README.md).

## Try the CI gate

Run `npm run gates` from the project root with Node 24. In the offline preview, open **Verify → CLI walkthrough** for a recorded comparison. The command runs the actual CLI against disposable SQLite databases.

1. Compare **Default timing policy** with **Allow relay only**. Both use the same count-only receiver in auto mode. The default stops at the first race trial without usable timing. The optional `--allow-relay-only` override can return exit 0 with a warning. Reserve it for exploration. A duplicate or confirmed loss takes precedence.
2. Inspect **1 ms receiver**. The CLI uses `--rounds auto` by default. It runs one sequential and one lost-response control, then collects qualifying rounds independently in each race scenario. Each race stops at the required number or 60 trials. A confirmed failure stops the entire adaptive run. The report retains other unresolved evidence even if later trials qualify. The stopReason field records early failure or missing receiver timing. JSON lists `roundsUsed` in scenario order. Unreached scenarios are omitted.
3. Compare **One process** and **Two processes**. The synchronous handler uses separate SQL statements to count and insert. A single event loop serializes the requests. Independent processes can both observe zero and insert into a shared SQLite table. Detection is probabilistic. No barrier or artificial delay is used in this fixture. Requests that found an existing order have a zero-length window because they skipped the insert.

[Recorded command output](gates.txt) · [Measured results](adaptive.tsv)

### Results from the included study

Run `node checks/cli-study.js` to start the CLI with no policy flags and `node checks/measure.js` to compare policies through the Verify engine. Both use a zero-gap stale receiver with windows omitted. Hardware and scheduling affect the results.

| Policy | Single session | Four in parallel |
| --- | --- | --- |
| Default auto, exit 2 | 100/100 | 100/100 |
| Auto with relay override, exit 0 | 100/100 | 100/100 |
| Fixed six rounds, exit 0 | 28/100 | 90/100 |

[Direct CLI runs](cli-study.tsv) include both control trials in the maximum round count. The engine study reports mean rounds per race scenario. In this experiment, a relay-only success on a latent race demonstrates the limit of measuring requests in flight.

| Case | Observed results |
| --- | --- |
| Correct 1 ms handler | Exit 0 in 12/30 fixed six-round sessions and 100/100 adaptive sessions |
| Synchronous paired requests | 0/400 duplicate trials on one process and 22/400 on two processes |
| Synchronous adaptive runs | One process returned exit 2 in 1/1 sessions. Two processes produced 100/100 failures and 0/100 inconclusive sessions. |

A paired trial is one event. An adaptive session can test many events before finding a duplicate. The session detection fraction is not an estimate of how often a production order would duplicate.

### Run against multiple instances

Start `node examples/receiver.js sync-two-instance` in one terminal. Copy the two printed base URLs into shell variables A and B in a second terminal. Then run the following from the repository root.

```sh
node cli.js --target "$A/orders" --target "$B/orders" --probe "$A/count" \
  --rounds auto --require-receiver-timing --annotations
```

Use a single probe that counts committed effects across **all** targets for the event. For multiple targets it must return a common clock declaration, for example `{"count":1,"clock":"epoch-ms","windows":[[1700000000000,1700000000001],[1700000000002,1700000000003]]}`. Use a shared epoch timebase such as `performance.timeOrigin + performance.now()` on one host. Raw `performance.now()` values from different processes are incomparable. Omit windows when clocks cannot be reconciled. The probe is responsible for combining compatible intervals. Latchrook rejects missing or inconsistent clock declarations on multi-target windows but cannot independently detect skew or dishonest data.

Requests rotate through the targets within each trial, starting at the first. Attempt records use one-based instance numbers. Auto parallel batches default to one request per target for multiple targets. Single-target and fixed batches cycle through 6, 2 and 20. Auto retry offsets start at 25 ms as a spaced control, then use 0, 1, 2, 5 and 10 ms followed by zero-delay attempts. Explicit offset and concurrency overrides take precedence. Use fixed rounds without strict timing to run the full schedule. Strict mode stops on a confirmed failure or the first race trial missing timing, including when the budget is fixed. The dashboard continues to use fixed rounds.

## Can two requests overlap without exercising a race?

Yes. Run `npm run evidence` on Node 24. The first two cases send the same workload to a receiver that yields only to a microtask. The network requests can overlap while every database operation runs sequentially. The next two cases hold the writes until no new request for that ID has arrived for 12 ms. This gives multiple handlers time to read the same state before writing.

| Case | What to inspect |
| --- | --- |
| stale-latent --relay-only | The count probe omits timings. Exit 0 or 2 depends on scheduling. |
| stale-latent | Receiver intervals are disjoint. The race rounds cannot support exit 0. |
| stale-barrier | Multiple handlers can act on the same stale read. Look for extra orders and exit 1. |
| correct-barrier | The SQLite unique index guards the write. Expect exit 0 when the overlap threshold is met. |

[Example output](evidence.txt) · [Separate-process study](overlap-study.tsv) · [Calibration](calibration.tsv)

## Three SQLite receivers, one test

```sh
npm run --silent examples
```

```text
naive | exit 1 | No duplicate observed in 6 rounds | No duplicate observed in 6 rounds | Duplicate found · receiver timing | Duplicate found · receiver timing
unique | exit 0 | No duplicate observed in 6 rounds | No duplicate observed in 6 rounds | No duplicate observed in 6 overlapped rounds · receiver timing · Fixed independent trials only · 95% upper reference 39.3% | No duplicate observed in 5 overlapped rounds · receiver timing · Fixed independent trials only · 95% upper reference 45.1%
claim-first | exit 1 | Lost work confirmed | No duplicate observed in 6 rounds | No duplicate observed in 6 overlapped rounds · relay overlap only · No receiver risk bound | No duplicate observed in 3 overlapped rounds · relay overlap only · No receiver risk bound
```

These are sample results. Timing and overlap counts vary by machine. The example runner checks expected failures and exits successfully when all three receivers behave as expected.
