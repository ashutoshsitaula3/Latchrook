import { openQueue, openReceiver } from '../src/storage.js'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

const dir = mkdtempSync(tmpdir() + '/latchrook-bench-')
const q = openQueue(dir + '/queue.sqlite'),
  r = openReceiver(dir + '/shop.sqlite')
for (let i = 0; i < 500; i++) {
  const payload = { order_id: 'bench-' + i, item: 'Notebook', quantity: 1 }
  const id = q.create(payload, 'healthy', 'shop')
  const job = q.claim(Date.now())
  r.receive(id, payload, 'healthy', job.lease)
  q.finish(job, 201, 'Created', Date.now())
}
q.db.close()
r.db.close()
const child = spawn(process.execPath, ['server.js'], {
  env: { ...process.env, PORT: '0', DATA_DIR: dir, WEBHOOK_URL: '', PROBE_URL: '' },
})
try {
  const base = String((await once(child.stdout, 'data'))[0])
    .trim()
    .split(' ')
    .at(-1)
  const times = []
  for (let i = 0; i < 110; i++) {
    const start = performance.now()
    const response = await fetch(base + '/api/overview')
    const info = await response.json()
    if (info.events.length !== 500 || info.orders.length !== 500) throw Error('Unexpected dataset size')
    if (i >= 10) times.push(performance.now() - start)
  }
  times.sort((a, b) => a - b)
  console.log(
    JSON.stringify(
      {
        timestamp: new Date().toISOString(),
        node: process.version,
        platform: process.platform,
        events: 500,
        orders: 500,
        iterations: times.length,
        warmup: 10,
        medianMs: (times[49] + times[50]) / 2,
        p95Ms: times[94],
        p99Ms: times[98],
      },
      null,
      2,
    ),
  )
} finally {
  if (child.kill()) await once(child, 'exit')
  rmSync(dir, { recursive: true, force: true })
}
