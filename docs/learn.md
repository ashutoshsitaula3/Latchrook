# Explain Latchrook with one order

A checkout service sends order 42. Your shop commits the order, but the response never reaches checkout. Checkout sends it again. The challenge is to store one order even if both requests arrive together.

## Start with the bug

1. Run `npm run demo`. Then try `npm run examples`. Before reading the output, predict what happens if two requests both check whether order 42 exists before either inserts it.
2. Read `examples/shop.js`. Think of the handler like a Java method called once per request. The event ID plays the role of a map key. This table allows repeated keys. Run the SQLite walkthrough in the [CLI guide](cli.md).
3. In a separate scratch copy, run `node examples/shop.js protected.sqlite --unique` and point the probe at protected.sqlite. Start on a new empty database. Predict the count and run the search again. Expect a single effect and exit 2 because there is no receiver timing.
4. Open `npm start`, select Compare receivers, and inspect the concurrent rows. Distinguish the request interval from the time between checking and writing. A successful HTTP status describes the response. The count describes the effect.

## Trace the code

| File (backend modules live in `src/`) | Question to answer before moving on |
| --- | --- |
| wire.js | Which parts of a delivery are signed? What happens if the body changes? |
| storage.js | Why is a unique index stronger than two calls to contains and put? How does a lease token protect a newer worker? |
| relay.js | How can an order commit when the sender reports no reply? |
| probes.js | When can two reads miss a third write? |
| verify.js | For counts 2, 1 and unknown, predict the verdict with and without receiver windows. |
| search.js | Why use fresh event IDs when reducing a failure? Which timing details can the seed reproduce? |
| cli.js and server.js | Which options stay local? Why keep credentials out of a saved plan? |
| public/app.js | Trace one trial from the JSON report to the timing chart. |

## Practice the demo

Start with the recorded stale read. Select the atomic insert and compare counts. Show a failure from the SQL walkthrough and rerun its saved pair. End with the inconclusive case in the CLI walkthrough. Explain why a lack of observed duplicates cannot prove the absence of a race.

For an independent exercise, add a fixture that writes after the stability window. Predict the wrong count, then increase the window and explain why a longer wait still cannot guarantee completion.
