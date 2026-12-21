# ![Rook](docs/rook.svg) Latchrook · Webhook race testing

[![Integration tests](https://github.com/ashutoshsitaula3/Latchrook/actions/workflows/test.yml/badge.svg)](https://github.com/ashutoshsitaula3/Latchrook/actions/workflows/test.yml)

Latchrook tests whether a webhook receiver creates extra orders or loses work when deliveries repeat.
It records HTTP attempts, compares relay timing with receiver read-to-write intervals and checks committed effects through a count endpoint.
Run it locally with Node.js 24 or explore the bundled offline demo. No runtime packages are required.

[Recorded demo on GitHub Pages](https://ashutoshsitaula3.github.io/Latchrook/?v=4.4.0#verify) · [Local test output](docs/test-output.txt)

Use **Resend event** to retry a delivery manually. The previous endpoint still accepts requests and shares the same idempotency keys with `/api/resend`.

## Try the CI gate

Run `npm run gates` from the project root with Node 24. In the offline preview, open **Verify → CLI walkthrough** for a recorded comparison. The command runs the actual CLI against disposable SQLite databases.

1. Compare **Default timing policy** with **Allow relay only**. Both use the same count-only receiver in auto mode. The default stops at the first race trial without usable timing. The optional `--allow-relay-only` override can return exit 0 with a warning. Reserve it for exploration. A duplicate or confirmed loss takes precedence.
2. Inspect **1 ms receiver**. The CLI uses `--rounds auto` by default. It runs one sequential and one lost-response control, then collects qualifying rounds independently in each race scenario. Each race stops at the required number or 60 trials. A confirmed failure stops the entire adaptive run. The report retains other unresolved evidence even if later trials qualify. The stopReason field records early failure or missing receiver timing. JSON lists `roundsUsed` in scenario order. Unreached scenarios are omitted.
3. Compare **One process** and **Two processes**. The synchronous handler uses separate SQL statements to count and insert. A single event loop serializes the requests. Independent processes can both observe zero and insert into a shared SQLite table. Detection is probabilistic. No barrier or artificial delay is used in this fixture. Requests that found an existing order have a zero-length window because they skipped the insert.

[Recorded command output](docs/gates.txt) · [Measured results](docs/adaptive.tsv)

### Results from the included study

Run `node checks/cli-study.js` to start the CLI with no policy flags and `node checks/measure.js` to compare policies through the Verify engine. Both use a zero-gap stale receiver with windows omitted. Hardware and scheduling affect the results.

| Policy | Single session | Four in parallel |
| --- | --- | --- |
| Default auto, exit 2 | 100/100 | 100/100 |
| Auto with relay override, exit 0 | 100/100 | 100/100 |
| Fixed six rounds, exit 0 | 28/100 | 90/100 |

[Direct CLI runs](docs/cli-study.tsv) include both control trials in the maximum round count. The engine study reports mean rounds per race scenario. In this experiment, a relay-only success on a latent race demonstrates the limit of measuring requests in flight.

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

[Example output](docs/evidence.txt) · [Separate-process study](docs/overlap-study.tsv) · [Calibration](calibration.tsv)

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

## Start here

Open **Latchrook-Preview.html** in your browser for a recorded session. It contains synthetic data and works offline. For new experiments, use Node.js 24 and run `npm start` in the extracted folder. Visit [127.0.0.1:3000](http://127.0.0.1:3000). Depending on your Node release, node:sqlite may print an experimental warning.

1. Open **Verify**. In the live app choose six rounds with no delay and click **Compare receivers**. The offline recording opens the results directly.
2. Select **Concurrent duplicates → Stale read**. Compare the six HTTP responses in round one with the number of recorded effects.
3. Select **Two processes** for the same scenario. Two receiver processes share a SQLite table whose primary key is the event ID. The database enforces uniqueness. **Check at write** uses one conditional insert in one process. **Stale read** intentionally reads before waiting and inserts later using outdated information. The fixtures wait 80 ms to make races easier to see.
4. Change the round to compare concurrency levels. In **Overlapping retry**, inspect the retry offset and measured overlap. Use the two menus above the results to compare saved runs. A and B display failed rounds over total rounds for the selected scenario. Select a row for the detailed breakdown. Export the current reports as JSON.
5. For a separate durable queue demonstration, open **Deliveries → Run demo**. A relay drops a response after the shop commits. The scheduled retry logs a duplicate. Search **Orders** for the ID. The stress test queues many jobs with one event ID. A 100-job test expects 101 attempts including the forced retry, one creation and 100 ignored duplicates. That is a correctness check with six worker slots.

## Reading the evidence

| Scenario | Requests per fresh event |
| --- | --- |
| Sequential duplicate | Two completed sends in sequence |
| Lost response | Relay receives the first reply, drops it and then the client retries |
| Concurrent duplicates | Parallel batches of 6, 2 and 20, repeating in that order |
| Overlapping retry | Drop the first response and schedule a second send at 0, 1, 2, 5, 10 or 25 ms from dispatch |

Six rounds send 92 synthetic POSTs per receiver. The overlapping retry is scheduled proactively. It can go out before the first response arrives. The actual times are measured, including local scheduling overhead. A seeded delay is added before forwarding when selected. The seed controls delays, not OS scheduling or event IDs.

- **Duplicate found** means the probe saw more than one effect for a fresh ID. This takes precedence even if the HTTP requests failed.
- **No duplicate observed** requires one measured effect, expected sender outcomes and successful upstream responses. Race scenarios require relay overlap. When the probe reports valid windows, at least two receiver windows must also overlap. Neither observation establishes correctness for future requests.
- **Not applicable** means the race round had one measured effect and the expected responses, but the intervals did not overlap. Such rounds do not count toward the threshold.
- **Inconclusive** includes missing counts, an unconfirmed zero, missing responses and insufficient measured overlap. A missing observation is not excused by non-overlap.
- **Lost work confirmed** requires an explicit trusted probe result with `{"count":0,"confirmedLost":true}`. Only use this optional flag with independent evidence of a terminal loss. A lagging count alone is insufficient.
- The timeline shows elapsed milliseconds for the sender, time inside the relay before forwarding, and the upstream round trip until response headers arrive. Relay overlap is the common intersection of all upstream intervals. Connection setup and upstream queueing can overlap even when handler execution does not. A count is sampled once after the relay settles. Delayed writes can escape detection.

### How much can a clean run tell you?

A clean run describes the events tested. Latchrook selects overlapping rounds and varies timing and concurrency. A small number of clean rounds cannot exclude a rare race.

When all race trials have receiver timing and the scenario passes, the label gives a **hypothetical fixed-sample reference**. With zero events in N independent trials, each with the same failure probability, the exact one-sided 95% upper limit is `1 - 0.05 ** (1/N)`. The [rule of three](https://www.statslab.cam.ac.uk/Dept/People/djsteaching/S1B-15-all-lectures.pdf#page=212) approximates this as `3/N` for large N. At N = 3 the exact reference is 63.2%. This is neither a confidence guarantee for an adaptive run nor an estimate of production risk. Relay-only and mixed scenarios get no numeric reference.

Reproduce the reference values using `node --input-type=module -e "import {zeroEventReference as upper} from './verify.js'; for (const n of [3,30,60]) console.log(n,(100*upper(n)).toFixed(1))"`.

### Adding timing to a probe

A probe can return `{"count":1,"windows":[[10,25],[12,27]]}` for one event. Record each interval from immediately before reading state to immediately after the write decision. Use one monotonic clock in milliseconds. The array accepts at most 64 pairs of finite numbers with start ≤ end. Reporting order is irrelevant. At least two intervals must intersect for a positive duration. Empty and singleton arrays provide no overlap. Never merge timestamps across unsynchronized processes.

For one disposable receiver process, keep one array per event. This example assumes a local handler with a read-and-write function and an independent count query. Clear the map when the experiment ends.

```js
const intervals = new Map()
async function handle(id) {
  const start = performance.now()
  await readAndWriteOrder(id)
  const end = performance.now()
  if (!intervals.has(id)) intervals.set(id, [])
  intervals.get(id).push([start, end])
}
function probe(id) {
  return { count: countCommittedOrders(id), windows: intervals.get(id) }
}
```

A trial reports `relayOverlap`, `receiverOverlap` (true, false or null), `evidence` (receiver or relay), and `windowStatus`. Auto rejects missing, invalid or incompatible race windows. With the override, or with non-strict fixed rounds, Latchrook falls back to **relay overlap only**. Valid disjoint windows never qualify, even with the override. Malformed values are discarded and flagged. A summary with both sources is marked mixed. In the dashboard, open **Verify → Concurrent duplicates → Stale read → Read-to-write intervals**, then compare **Two processes**, which intentionally uses relay evidence alone.

A relay can see simultaneous requests while the receiver serializes them. Probe counts, intervals and loss confirmations are supplied by the receiver and depend on accurate instrumentation. Even intersecting windows do not prove both requests observed the same state. Missing counts and bad responses remain inconclusive unless a failure was directly reported. Old saved reports keep their original labels.

## SQLite examples

Run `node examples/receiver.js naive`, `node examples/receiver.js unique` or `node examples/receiver.js claim-first` in a separate terminal instead of the in-memory example below. Each starts a fresh disposable SQLite database. Stop the previous example first.

| Receiver | Behavior | Expected CLI exit |
| --- | --- | --- |
| naive | Reads before a 5 ms async gap, then inserts without a unique constraint | 1 for duplicates |
| unique | Waits 16 ms and lets SQLite enforce one row per event with a unique index | 0 with sufficient measured overlap |
| claim-first | A child process persists the first claim and exits with code 17 before writing an order. The surviving receiver suppresses the retry and its probe confirms that specific loss | 1 for lost work |

The last example induces one crash per server start. Restart it to repeat that scenario. All three use real SQLite writes and synthetic data. The 16 ms unique fixture targets the first five retry offsets. The default minimum remains three informative race rounds.

## Try the CLI

Run `node checks/example.js` in one terminal. In another terminal, run the following from this folder.

```sh
npm run --silent verify -- http://127.0.0.1:4000/orders http://127.0.0.1:4000/count --rounds 6
```

The example is a disposable in-memory handler. Stop it with Ctrl+C. To test your own local application, supply the address of an isolated handler you control. The POST includes an Idempotency-Key equal to the synthetic event ID. A minimal probe inside your local server can look like this.

```js
const url = new URL(req.url, 'http://127.0.0.1')
if (req.method === 'GET' && url.pathname === '/count') {
  const id = url.searchParams.get('event_id')
  const row = db.prepare('SELECT count(*) AS count FROM orders WHERE event_id=?').get(id)
  res.setHeader('content-type', 'application/json')
  return res.end(JSON.stringify(row))
}
```

Adapt the query to count actual committed effects. Counting incoming attempts or unique IDs in a deduplication table can produce a misleading result. Omit the probe to inspect response consistency without a conclusive verdict.

| CLI option | Meaning |
| --- | --- |
| --init | Write a starter lab.private.json or specify an unused --config path |
| --target and --probe | Repeat --target for up to 20 loopback URLs. One aggregate probe. Config keys targets and probe |
| --require-receiver-timing | Require timings even in fixed mode. Config key requireReceiverTiming (boolean). A false config value does not override the auto default. |
| --allow-relay-only | Explicitly permit fallback in auto mode. Conflicts with required timing. Success emits a warning. |
| --min-overlapped | Minimum qualifying race rounds, default min(3, round limit). Config key minOverlapped |
| --junit | Write a JUnit XML report to an unused file |
| --annotations | Emit GitHub Actions annotations on stderr and keep JSON on stdout |
| --rounds | auto (default) or 1–60 per scenario |
| --concurrency and --offset | Override the parallel count (2–20) and retry offset (0–1000 ms) |
| --delay and --seed | Maximum seeded forwarding delay (0–50 ms) and unsigned 32-bit seed |
| --header | Repeatable custom header, for example `--header 'X-Test: checkout'` |
| --body-file | UTF-8 template containing `{{event_id}}`. The exact substituted text is signed. |
| --preset | none, stripe or standard |
| --secret | Disposable signing key. Prefer LATCHROOK_SIGNING_SECRET to keep it out of shell history. |
| --config | JSON configuration file. CLI options take precedence. |

Example configuration for a local test receiver:

```json
{
  "target": "http://127.0.0.1:4000/orders",
  "probe": "http://127.0.0.1:4000/count",
  "rounds": 6,
  "seed": 7,
  "delay": 2,
  "headers": {"X-Test": "checkout"},
  "template": "{\"id\":\"{{event_id}}\",\"type\":\"order.created\"}",
  "preset": "none"
}
```

Save it as `lab.private.json` and run `npm run --silent verify -- --config lab.private.json`. A configuration may also specify bodyFile, secret, concurrency and offset. JSON reports omit configured headers, raw request bodies and secrets. Exit 1 means an observed duplicate or confirmed loss. Exit 2 means missing evidence, insufficient overlaps or a configuration error. Exit 0 requires no failures, no unresolved evidence and at least three informative overlaps per race scenario by default. A failure takes priority over missing evidence. Fixed runs shorter than three rounds use the round count as their default threshold. The dashboard and HTTP API scale the default down to one for a one-round diagnostic.

```sh
node cli.js --init
node cli.js --config lab.private.json --min-overlapped 3 --annotations --junit report.xml
```

The CLI supports the [Standard Webhooks symmetric format](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md) with a whsec_ prefixed base64 test key and [Stripe-style timestamped v1 signatures](https://docs.stripe.com/webhooks) with a literal test key. These presets sign synthetic bodies only. They do not implement provider event schemas, account behavior or live payment processing. The dashboard custom mode uses the unsigned default envelope. Set WEBHOOK_URL and optionally PROBE_URL when starting the server. Signing settings apply to CLI requests only.

## Architecture

```mermaid
flowchart TD
 A[Dashboard] --> B[API and supervisor]
 B --> Q[(SQLite queue and reports)]
 Q --> W[Two workers]
 W --> R[Loopback relay]
 B --> V[Verify runner]
 V --> R
 R --> S[Local receivers]
 S --> D[(Shop and test effects)]
 V --> P[Count probe]
 P --> D
```

The supervisor starts two worker processes with three active slots apiece and two local receiver processes. Background workers claim jobs under short SQLite write transactions. Each claim has a 10-second lease token. After expiration a different worker can reschedule that job. An old token cannot overwrite the new result. The supervisor backs off worker restarts up to 30 seconds. Restart the app if a receiver exits.

Network errors, 408, 429 and 5xx responses use exponential backoff. Defaults are RETRY_MS=3000, MAX_ATTEMPTS=4 and JITTER=0.15. Set JITTER=0 for repeatable scheduling. After the final failure the job is marked dead. The offline scenario supports a one-job recovery with the shop restored. The original dead job stays visible. The internal shop authenticates requests with a private HMAC protocol and a 60-second timestamp tolerance. Regular shop orders and receipts are committed together. Both the queue and Verify use relay.js to drop actual replies. The queue's shop-specific first-reply rule is independent of Verify's scripted drop.

## API and storage

| Method | Route | Purpose |
| --- | --- | --- |
| POST | /api/events | Create a job with mode and data containing order_id, item and quantity |
| POST | /api/resend or /api/recover | Supply an existing event id |
| POST | /api/burst or /api/demo | Supply copies (10, 25, 50, 100) or an empty object for the demo |
| POST | /api/verify | kind atomic, racy, shared or configured custom. rounds 1, 3 or 6, delay 0–50 ms and seed |
| GET | /api/runs or /api/run?id=… | Latest 50 run summaries or one full report |
| GET | /api/overview or /api/event?id=… | Recent events, saved orders or one trace |
| GET | /api/stream | Server-sent notifications trigger dashboard refreshes |

POST requests require application/json. Optional Idempotency-Key values are scoped to the route for 24 hours. Reusing a key with changed normalized input returns 409. Verify caches completed results. Overlapping runs can receive 409 while another run is active. An interruption before a report commits can lead to a new run on retry. The raw API retains the legacy verdict field for v3 clients. For compatibility, verdict=pass and clear remain machine fields. Read label, noDuplicate, na, unknown, lost and failed together. New CLI reports use descriptive verdicts. Earlier saved runs keep the original measurement rules.

Run one application per DATA_DIR, default data/. Stop before upgrading and back up both databases. The versioned SQLite migrations accept older schemas and refuse versions above 4. Use `npm run prune -- --days 30` for a dry run. A separate SQLite exclusive lock blocks simultaneous apply and server operation, and the operating system releases it on process exit. With the server stopped, append `--apply` to remove matching completed history, receipts, old reports, expired keys and old shared fixture records. Active jobs and the order ledger are retained. Expired keys also clear lazily on keyed operations. Pruning the two databases is not globally atomic. There is no automatic purge of the order ledger.

## Reproduce the results

| Claim | Evidence or command |
| --- | --- |
| SQLite receivers and their expected exit codes | `npm run --silent examples` and docs/examples.txt |
| Overlap thresholds, live pruning refusal, JUnit and CLI initialization | `node --test release.test.js` |
| Delivery retries, one saved order, lease recovery, shared relay | `node --test latchrook.test.js` |
| Four processes claim 2,000 jobs once, schema upgrade, pruning, signatures and CLI exits | `npm test` |
| Duplicate detection by latency, false positives and inconclusive rounds | `CELL_WORKERS=7 npm run --silent calibrate` and calibration.tsv |
| Child process study and forced overlap | `node checks/overlap-study.js` and docs/overlap-study.tsv |
| Receiver timing validation and fallback labels | `node --test timing.test.js` |
| Strict timing, early stop and multiple targets | `node --test adaptive.test.js` and `npm run gates` |
| Direct CLI with default flags | `node checks/cli-study.js` and docs/cli-study.tsv |
| Policy regression tests and reference calculation | `node --test policy.test.js` |
| Paired trials and adaptive CLI policy | `node checks/measure.js` and docs/adaptive.tsv |
| Four-case terminal walkthrough | `npm run --silent evidence` and docs/evidence.txt |
| Dashboard API response times for 500 events and 500 orders | `node overview-bench.js` and overview-results.json |
| Live and offline scenarios, history, filters and exports | `python checks/browser.py` and `python checks/preview.py` |
| Regenerate the offline demo from fresh synthetic fixtures | `npm run capture` |
| Container start and overview endpoint | See the container smoke step in .github/workflows/test.yml |
| Static demo | `npm run capture` then `python checks/preview.py`. The deploy job uploads only site/index.html |

The adaptive study runs the synchronous, timing and policy groups concurrently. It uses the same Verify engine as the CLI. Lines beginning with # count individual paired trials. Exit columns count entire sessions. The 1 ms case is a configured timer, not a guaranteed runtime. The worker uses a fresh event for each trial. Compare results on your hardware before setting a CI policy.

Each calibration cell runs 100 six-round Verify sessions. Each measurement worker talks to its own child process running a SQLite receiver. The parallelRuns column records simultaneous sessions within that worker. CELL_WORKERS sets independent concurrent cells (default 4). Use CELL_WORKERS=1 to reduce contention. Rows appear in completion order. The included runs shared the host with other checks. Timing outcomes can change between runs.

The JSON first line records machine and run metadata. Read the remaining lines as TSV. The ms column is the configured gap before writing, excluding the quiet period. The lagging probe returns zero. The audit receiver counts business effects separately from audit rows. These synthetic cases cannot predict production failure rates.

- `detected`, `noDuplicate` and `inconclusive` count exit 1, 0 and 2 sessions. Detection rate uses all sessions. `falseAssurance` counts exit 0 sessions for deliberately stale receivers. `falsePositives` counts exit 1 for controls.
- `relayOverlapRounds` counts common relay intersections. `receiverOverlapRounds` counts any overlapping pair among `receiverTimedRounds`. `overstatedRounds` counts only relay-positive rounds with a known negative receiver observation. Missing windows are excluded.
- `naRounds`, `unknownRounds` and `staleNoDuplicateRounds` count race rounds. `concurrentHits` and `retryHits` count sessions with a failure in that scenario. `retryExactlyThree` counts sessions with exactly three qualifying timing overlaps in the retry scenario.

The overview measurement times sequential HTTP fetches through JSON decoding after ten warmups. These are local experiments, not production benchmarks.

For browser checks, install Python Playwright in a virtual environment with `python -m pip install playwright==1.52.0` and `python -m playwright install chromium`. Set CHROMIUM_PATH to use another compatible executable. The CI workflow builds and starts a Docker container, checks its internal loopback endpoint and deploys the recorded preview from main when GitHub Pages is enabled for Actions. On macOS use Node directly. See [contributing](CONTRIBUTING.md), [security](SECURITY.md) and [release notes](RELEASE.md).

## Threat model and limitations

Use one trusted workstation with disposable test data. Latchrook binds to loopback, checks dashboard Host and browser Origin, restricts targets and probes to loopback HTTP, disables redirects and restricts override headers. Local processes can still invoke the API. A local receiver can perform real downstream actions, so never use production handlers, credentials or live payment data. Use separate disposable signing keys. Reports include test IDs, timestamps and observed counts. Inspect them before sharing. The public-facing artifact should contain only the generated offline preview. Keep the server private. It lacks user authentication, tenant isolation and public abuse controls. Do not commit database files or private configurations.
