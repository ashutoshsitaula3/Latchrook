# CLI guide

Run commands from the repository root. Use disposable local data only. Run `node cli.js --help` for all options.

## Find a real duplicate without adding a count endpoint

From the project folder run `node examples/shop.js`. This intentionally broken receiver writes to demo.sqlite. Leave it running. In a second terminal in the same folder run

```sh
node cli.js search http://127.0.0.1:4000/orders --sqlite demo.sqlite --seed 7
```

Exit 1 is expected here. Inspect `original` and `reduced` in the JSON. Copy the printed run ID and use it below.

```sh
node cli.js replay-run RUN_ID http://127.0.0.1:4000/orders --sqlite demo.sqlite
```

Each attempt at reproducing the failure uses a fresh synthetic event ID. Stop the receiver with Ctrl+C. No real orders or production credentials belong in this experiment.

## Install from source

Run `npm pack`, then `npm install -g ./latchrook-5.2.0.tgz` and `latchrook --help`. Alternatively use `npm exec --package=./latchrook-5.2.0.tgz -- latchrook --help`. These commands use the local package. No public npm registration is required.

## Choose an observation

| Option | Evidence |
| --- | --- |
| `--probe URL` or second positional URL | Local GET with event_id. Return JSON with an integer count and optional windows. |
| `--sqlite FILE --table orders --column event` | Read-only count of rows matching the synthetic event ID. Names must be simple SQL identifiers. These are the defaults. |
| `--probe-command PATH` | Run a trusted Node script directly. Read the event ID from process.argv[2]. Print one nonnegative integer. Optional `--probe-input FILE` passes a local input path as argv[3]. |

Use a single probe covering every target. Latchrook sends an Idempotency-Key header and the same event ID in the default body. For other schemas pass `--body-file` containing `{{event_id}}`. A matching row counts as an effect only if your schema makes that true.

The CLI helper runs with Node permissions, an empty environment, limited output and a 1.5-second timeout. Use only reviewed local helpers. They are executable code and can have side effects. [Trust boundaries](../SECURITY.md)

External counts are sampled until consistent for `--settle-ms` (default 30, range 1–2000), up to eight samples. An observed duplicate wins immediately. Missing, invalid or unstable observations yield inconclusive results. A later write can still escape the window. Zero alone cannot establish lost work. Loss requires explicit receiver confirmation.

## Interpret the result

| Exit | Meaning |
| --- | --- |
| 0 | No duplicate observed with the required evidence in the sampled scenarios |
| 1 | Multiple effects observed or receiver confirmed lost work |
| 2 | Missing evidence, insufficient overlap, unstable probe or invalid configuration |

Run `npm run gates` to compare outcomes. Verify tests sequential delivery, a lost response, concurrent copies and overlapping retries. Auto requires three qualifying rounds for each race within 60 attempts. A fixed budget uses min(3, rounds) by default. Only `--allow-relay-only` permits a clean race verdict without receiver timing. It prints a warning. The dashboard keeps all fixed diagnostic rows.

### Adding timing to a probe

Return `{"count":1,"windows":[[10,22],[12,24]]}` with genuine intervals from read to write decision. Use one monotonic clock for a single process. Across instances on the same machine use a common epoch clock and return `"clock":"epoch-ms"`. Repeat `--target` for multiple instances sharing an effect store. [Instrumentation and signing](timing.md)

### What exit 0 does not prove

No finite sample rules out rare failures. With zero failures in N independent, identically distributed fixed trials the one-sided 95% binomial upper reference is `1 - 0.05^(1/N)`. Three trials give about 63%. Adaptive selection and changing schedules violate the assumptions. This is a reference, never a production guarantee. See `zeroEventReference` in [verify.js](../src/verify.js) and `node --test test/policy.test.js`.

## Search and reproduce

`search` uses a simultaneous first batch, then seed-driven batch sizes, target permutations, offsets and forwarding delays. Use `--schedules` (1–60, default 10), `--concurrency` (2–50, default maximum 12), `--delay` (0–50 ms) and `--seed`. Search exercises concurrent duplicates. Use verify for sequential and lost responses. Search can continue collecting evidence after an inconclusive trial.

For batches larger than three, reduction tries the first pair directly. If needed, it removes one request at a time, then tries eliminating delays. A change must reproduce the same failure type twice. This bounded greedy search sends additional requests and cannot guarantee global minimality or repeatable OS timing. Plans in `.latchrook/` omit target URLs, credentials and payloads. Supply the same target order, body, signing and probe options again. A single clean rerun usually remains inconclusive under the default overlap minimum.

## Read a report

Default stdout is JSON. Diagnostics go to stderr. Add `--summary` for a readable terminal report. Both formats use the same exit codes. For CI, use `--annotations` or `--junit result.xml` with a fresh output path.

Search and replay report `deliveryAttempts`, the sum of `trialRequests` and `reductionRequests`. The latter includes rejected candidates. `reductionTrials` counts additional batches. These figures count attempted webhook deliveries, excluding probe reads. A timeout may leave the actual number of received requests unknown.

Saved plans contain schedules and aggregate counts. To preserve the full observations, redirect stdout to a private file. Treat reports as local test data.

### Diagnose a missing count

A failed read retains `sampleStatus: "unavailable"` and adds `probeError` to the trial. In summary mode the CLI lists each distinct issue per scenario. A missing probe has status `absent`. A changing count may instead produce `unstable`.

| Code | What to check |
| --- | --- |
| `http-503` (or other HTTP status) | Response from the count endpoint |
| `connection` or `timeout` | Local server availability, latency and locks |
| `malformed` or `empty` | JSON shape, count type and helper output |
| `database` | SQLite query access during sampling |
| `helper` | Local helper exit and permissions |

The report excludes raw exception messages. Configuration failures such as a missing SQLite file still stop before delivery.

### Inspect reductions

The JSON `reductions` list records each candidate schedule, number of trials, decision and reason. `rejectedCandidates` counts discarded schedules. A candidate must reproduce the failure twice with fresh event IDs. Each confirmation must preserve the original failure type, the set of receiver/sender status pairs and any positive receiver overlap. Status multiplicities can change as the batch shrinks.

For example, `overlap-lost` means a duplicate still occurred but the smaller run lost the original timing evidence. A `probe-*` reason means the observation failed. A rejected candidate never replaces the last accepted plan. The checks cannot prove two failures have the same underlying cause.
