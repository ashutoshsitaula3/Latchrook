# ![Rook](docs/rook.svg) Latchrook · Webhook race testing

[![Integration tests](https://github.com/ashutoshsitaula3/Latchrook/actions/workflows/test.yml/badge.svg)](https://github.com/ashutoshsitaula3/Latchrook/actions/workflows/test.yml)

One webhook arrives six times. How many orders did the receiver actually save?
Latchrook sends local test deliveries and checks committed effects, including writes made after the HTTP response.

[Try the recorded comparison](https://ashutoshsitaula3.github.io/Latchrook/?v=5.0.0#verify) · [Download v5.0.0](https://github.com/ashutoshsitaula3/Latchrook/releases/tag/v5.0.0) · [Test results](docs/test-output.txt)

Extract the source with Node.js 24 installed. Run `npm run examples` for a self-contained experiment or `npm start` for [the workbench](http://127.0.0.1:3000).
No runtime packages are required. Use disposable data on loopback only. A clean sample cannot certify a handler.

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

Run `npm pack`, then `npm install -g ./latchrook-5.0.0.tgz` and `latchrook --help`. Alternatively use `npm exec --package=./latchrook-5.0.0.tgz -- latchrook --help`. These commands use the local package. No public npm registration is required.

## Choose an observation

| Option | Evidence |
| --- | --- |
| `--probe URL` or second positional URL | Local GET with event_id. Return JSON with an integer count and optional windows. |
| `--sqlite FILE --table orders --column event` | Read-only count of rows matching the synthetic event ID. Names must be simple SQL identifiers. These are the defaults. |
| `--probe-command PATH` | Run a trusted Node script directly. Read the event ID from process.argv[2]. Print one nonnegative integer. Optional `--probe-input FILE` passes a local input path as argv[3]. |

Use a single probe covering every target. Latchrook sends an Idempotency-Key header and the same event ID in the default body. For other schemas pass `--body-file` containing `{{event_id}}`. A matching row counts as an effect only if your schema makes that true.

The CLI helper runs with Node permissions, an empty environment, limited output and a 1.5-second timeout. Use only reviewed local helpers. They are executable code and can have side effects. [Trust boundaries](SECURITY.md)

External counts are sampled until consistent for `--settle-ms` (default 30, range 1–2000), up to eight samples. An observed duplicate wins immediately. Missing, invalid or unstable observations yield inconclusive results. A later write can still escape the window. Zero alone cannot establish lost work. Loss requires explicit receiver confirmation.

## Interpret the result

| Exit | Meaning |
| --- | --- |
| 0 | No duplicate observed with the required evidence in the sampled scenarios |
| 1 | Multiple effects observed or receiver confirmed lost work |
| 2 | Missing evidence, insufficient overlap, unstable probe or invalid configuration |

Run `npm run gates` to compare outcomes. Verify tests sequential delivery, a lost response, concurrent copies and overlapping retries. Auto requires three qualifying rounds for each race within 60 attempts. A fixed budget uses min(3, rounds) by default. Only `--allow-relay-only` permits a clean race verdict without receiver timing. It prints a warning. The dashboard keeps all fixed diagnostic rows.

### Adding timing to a probe

Return `{"count":1,"windows":[[10,22],[12,24]]}` with genuine intervals from read to write decision. Use one monotonic clock for a single process. Across instances on the same machine use a common epoch clock and return `"clock":"epoch-ms"`. Repeat `--target` for multiple instances sharing an effect store. [Instrumentation and signing](docs/timing.md)

### What exit 0 does not prove

No finite sample rules out rare failures. With zero failures in N independent, identically distributed fixed trials the one-sided 95% binomial upper reference is `1 - 0.05^(1/N)`. Three trials give about 63%. Adaptive selection and changing schedules violate the assumptions. This is a reference, never a production guarantee. See `zeroEventReference` in [verify.js](verify.js) and `node --test policy.test.js`.

## Search and reproduce

`search` uses a simultaneous first batch, then seed-driven batch sizes, target permutations, offsets and forwarding delays. Use `--schedules` (1–60, default 10), `--concurrency` (2–50, default maximum 12), `--delay` (0–50 ms) and `--seed`. Search exercises concurrent duplicates. Use verify for sequential and lost responses. Search can continue collecting evidence after an inconclusive trial.

Reductions try removing requests and then eliminating delays. A change must reproduce the same failure type twice. This bounded greedy search sends additional requests and cannot guarantee global minimality or repeatable OS timing. Plans in `.latchrook/` omit target URLs, credentials and payloads. Supply the same target order, body, signing and probe options again. A single clean rerun usually remains inconclusive under the default overlap minimum.

## Validation and integration

- `npm test` checks queue leases, migrations, signing, timing, delayed writes and reductions. `npm run evidence` and `npm run gates` exercise the CLI.
- `node checks/corpus.js 10` produces [the synthetic benchmark](docs/corpus.tsv). [Methods and limitations](docs/validation.md)
- [GitHub Actions example](docs/ci.md) · [API and storage](docs/api.md) · [Changes](CHANGELOG.md) · [How to learn the code](docs/learn.md)
- [Historical v4 experiments](docs/v4-study.md) used different timing rules. Older calibration and adaptive tables are historical observations.
