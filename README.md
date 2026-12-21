# ![Rook](docs/rook.svg) Latchrook · Webhook race testing

[![Integration tests](https://github.com/ashutoshsitaula3/Latchrook/actions/workflows/test.yml/badge.svg)](https://github.com/ashutoshsitaula3/Latchrook/actions/workflows/test.yml)

A checkout service saves an order, then loses the response. The sender retries. **Did the shop create a second order?**

Latchrook sends duplicate webhooks to a local receiver and counts the effects in storage. When a batch fails, it tries smaller batches and saves a schedule you can run again after a fix.

[Open the recorded demo](https://ashutoshsitaula3.github.io/Latchrook/?v=5.2.0#verify) · [Latest release](https://github.com/ashutoshsitaula3/Latchrook/releases/latest) · [CLI guide](docs/cli.md) · [Validation](docs/validation.md)

## Reproduce a duplicate

Use Node.js 24. The app uses built-in SQLite and has no runtime dependencies.

```sh
git clone https://github.com/ashutoshsitaula3/Latchrook.git
cd Latchrook
npm run demo
```

The demo starts two local shops, runs the CLI against temporary databases and cleans up afterward. Each experiment uses a fresh event ID.

| Experiment | Deliveries per event | Orders saved per event |
| --- | ---: | ---: |
| Missing uniqueness constraint | 6 | 6 |
| Smallest failing batch, confirmed twice | 2 | 2 |
| Saved schedule run again | 2 | 2 |
| Same schedule with a unique index | 2 | 1 |

The demo succeeds when it observes these outcomes. The final CLI check still returns **2 · inconclusive**. One saved order tells us the write count. We need receiver timestamps to know whether the handlers overlapped.

**Try a different language.** Run `python3 examples/python_shop.py` with Python 3.10+ and Node.js 24. The Python shops accept ordinary HTTP requests. Latchrook counts the rows directly in SQLite. The script starts both shops on loopback, checks the results and removes its temporary databases.

## Inspect the race

Run `npm start`, open [the local workbench](http://127.0.0.1:3000) and select **Compare receivers**. Select a numbered round to see its diagnosis and compare read-to-write intervals. The summary above it covers the entire scenario. Then open Deliveries to follow retries, responses and saved orders. The [public preview](https://ashutoshsitaula3.github.io/Latchrook/#verify) uses recorded synthetic runs. Only the local app sends requests.

## Check your own handler

Use a disposable loopback service. Search sends real test events, including extra requests to confirm smaller failing batches. This example assumes a table named `orders` with a column named `event` storing the idempotency key.

```sh
node cli.js search http://127.0.0.1:4000/orders --sqlite demo.sqlite --summary
```

For an end-to-end example, follow the [SQLite walkthrough](docs/cli.md). Omit `--summary` for JSON. Use `verify` to test sequential retries, lost responses and concurrent deliveries.

| Exit | Interpretation |
| --- | --- |
| 0 | No duplicate observed with the required evidence in the sample |
| 1 | Duplicate observed or lost work confirmed by the receiver |
| 2 | Insufficient evidence or invalid setup |

### Adding timing to a probe

Report a count and real read-to-write intervals for each event. [Copy the instrumentation example](docs/timing.md#adding-timing-to-a-probe). A count alone can expose duplicates. The default race check requires timing for a clean verdict. No finite run rules out rare failures.

## Explore the code

- [Learning walkthrough](docs/learn.md) · [HTTP API and queue](docs/api.md) · [Trust boundaries](SECURITY.md)
- [CI example](docs/ci.md) · [Test methods and raw results](docs/validation.md) · [Changelog](CHANGELOG.md)
- Run `npm test` for the suite, `npm run gates` for verdict examples and `npm run capture` to build a standalone offline preview.

## What happens if a worker crashes?

Run `node --test test/recovery.test.js`. The test kills the delivery worker while the receiver holds the HTTP response. One case stops before the database write and the other stops just after commit. A replacement worker retries with the same event ID after the lease expires. The receiver’s unique key prevents a second insert. Delivery can still happen twice.

Python and Playwright are optional development tools. The Node app, CLI and core tests run independently. [Checks and limits](docs/validation.md)
