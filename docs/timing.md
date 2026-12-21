# Timing and signed payloads

### How much can a clean run tell you?

A clean run describes the events tested. Latchrook selects overlapping rounds and varies timing and concurrency. A small number of clean rounds cannot exclude a rare race.

When all race trials have receiver timing and the scenario passes, the label gives a **hypothetical fixed-sample reference**. With zero events in N independent trials, each with the same failure probability, the exact one-sided 95% upper limit is `1 - 0.05 ** (1/N)`. The [rule of three](https://www.statslab.cam.ac.uk/Dept/People/djsteaching/S1B-15-all-lectures.pdf#page=212) approximates this as `3/N` for large N. At N = 3 the exact reference is 63.2%. This is neither a confidence guarantee for an adaptive run nor an estimate of production risk. Relay-only and mixed scenarios get no numeric reference.

Reproduce the reference values using `node --input-type=module -e "import {zeroEventReference as upper} from './src/verify.js'; for (const n of [3,30,60]) console.log(n,(100*upper(n)).toFixed(1))"`.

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


For multiple targets use a shared count and a common, synchronized epoch in milliseconds on one host. Include `"clock":"epoch-ms"` with windows. Missing or incompatible clocks cannot establish receiver overlap.

The CLI supports the [Standard Webhooks symmetric format](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md) with a whsec_ prefixed base64 test key and [Stripe-style timestamped v1 signatures](https://docs.stripe.com/webhooks) with a literal test key. These presets sign synthetic bodies only. They do not implement provider event schemas, account behavior or live payment processing. The dashboard custom mode uses the unsigned default envelope. Set WEBHOOK_URL and optionally PROBE_URL when starting the server. Signing settings apply to CLI requests only.
