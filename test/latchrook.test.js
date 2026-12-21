import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { setTimeout as wait } from 'node:timers/promises'
import { openQueue } from '../src/storage.js'

const dir = mkdtempSync(tmpdir() + '/latchrook-')
let child, origin, received
const external = createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  received = { body: JSON.parse(raw), key: req.headers['idempotency-key'] }
  res.writeHead(204).end()
})
before(async () => {
  external.listen(0, '127.0.0.1')
  await once(external, 'listening')
  child = spawn(process.execPath, ['server.js'], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      ...process.env,
      DATA_DIR: dir,
      PORT: '0',
      RETRY_MS: '80',
      WEBHOOK_URL: 'http://127.0.0.1:' + external.address().port,
    },
  })
  origin = String((await once(child.stdout, 'data'))[0])
    .trim()
    .split(' ')
    .at(-1)
})
after(async () => {
  external.close()
  if (child?.kill()) await once(child, 'exit')
  rmSync(dir, { recursive: true, force: true })
})
async function api(path, data, status = data ? 202 : 200) {
  const res = await fetch(
    origin + '/api/' + path,
    data
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }
      : {},
  )
  assert.equal(res.status, status)
  return res.json()
}
async function settled(id, count = 1) {
  for (let i = 0; i < 120; i++) {
    const info = await api('event?id=' + id)
    if (info.jobs.length === count && info.jobs.every((j) => ['delivered', 'dead'].includes(j.state)))
      return info
    await wait(60)
  }
  assert.fail('Jobs did not settle')
}
const send = (mode, order_id = mode, item = 'Notebook') =>
  api('events', { mode, data: { order_id, item, quantity: 1 } })

test('serves dashboard and scripts', async () => {
  for (const path of ['/', '/style.css', '/app.js'])
    assert.equal((await fetch(origin + path)).status, 200)
})
test('lost acknowledgement commits once and retries via HTTP', async () => {
  const { id } = await api('demo', {})
  const detail = await settled(id)
  assert.deepEqual(
    detail.attempts.map((a) => a.status),
    [200, 0],
  )
  assert.deepEqual(
    detail.receipts.map((r) => r.outcome),
    ['Duplicate ignored', 'Created'],
  )
  assert.equal((await api('overview')).orders.filter((o) => o.event === id).length, 1)
})
test('twenty concurrent manual resends and an automatic retry save one order', async () => {
  const { id } = await send('lost')
  await Promise.all(Array.from({ length: 20 }, () => api('resend', { id })))
  const info = await settled(id, 21)
  assert.equal(info.attempts.length, 22)
  assert.equal(info.receipts.filter((r) => r.outcome === 'Created').length, 1)
  assert.equal(info.receipts.filter((r) => r.outcome === 'Duplicate ignored').length, 21)
  assert.equal((await api('overview')).orders.filter((o) => o.event === id).length, 1)
})
test('repeated order ID with different event ID detects conflicts', async () => {
  for (const [item, status] of [
    ['Pen', 201],
    ['Pen', 200],
    ['Pencil', 409],
  ]) {
    const info = await settled((await send('healthy', 'same', item)).id)
    assert.equal(info.attempts[0].status, status)
  }
})
for (const [mode, expected] of [
  ['reject', [422]],
  ['offline', [503, 503, 503, 503]],
  ['flaky', [201, 503]],
]) {
  test(mode + ' follows retry policy', async () => {
    const info = await settled((await send(mode)).id)
    assert.deepEqual(
      info.attempts.map((a) => a.status),
      expected,
    )
    assert.equal(info.jobs[0].state, mode === 'flaky' ? 'delivered' : 'dead')
  })
}
test('custom endpoint receives the event ID as its idempotency key', async () => {
  const { id } = await send('custom')
  assert.equal((await settled(id)).attempts[0].status, 204)
  assert.equal(received.key, id)
  assert.equal(received.body.id, id)
})
test('malformed orders, unknown IDs and private route are rejected', async () => {
  await api('events', { data: { quantity: -1 } }, 400)
  await api('resend', { id: 'bad' }, 404)
  assert.equal(
    (
      await fetch(origin + '/shop', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
    ).status,
    403,
  )
})
test('reopens queue after interruption and ignores stale completion', () => {
  const path = dir + '/recovery.sqlite'
  let q = openQueue(path)
  q.create({}, 'healthy', 'shop')
  const now = Date.now()
  const first = q.claim(now)
  q.db.close()
  q = openQueue(path)
  assert.equal(q.claim(now + 9000), undefined)
  assert.equal(q.claim(now + 10001), undefined)
  const due = q.one('SELECT due FROM jobs').due
  assert.ok(due > now + 10001)
  const second = q.claim(due)
  q.finish(first, 201, 'Stale', due + 1, 100)
  assert.equal(q.one('SELECT state FROM jobs').state, 'sending')
  q.finish(second, 200, 'Recovered', due + 2, 100)
  assert.equal(q.one('SELECT state FROM jobs').state, 'delivered')
  q.db.close()
})
test('a recovery job preserves the dead letter and succeeds on a restored shop', async () => {
  const { id } = await send('offline', 'recovered')
  await settled(id)
  await api('recover', { id })
  const info = await settled(id, 2)
  assert.deepEqual(
    info.jobs.map((j) => j.state),
    ['delivered', 'dead'],
  )
  assert.equal(info.receipts[0].outcome, 'Created')
})

import { summarize } from '../public/trace.js'
import { openReceiver } from '../src/storage.js'
import { DatabaseSync } from 'node:sqlite'

test('100 jobs, one dropped response, 101 matched attempts and one order', async () => {
  const { id } = await api('burst', { copies: 100 })
  const trace = await settled(id, 100)
  const stats = summarize(trace)
  assert.equal(stats.passed, true)
  assert.equal(stats.duplicates, 100)
  assert.equal(trace.attempts.length, 101)
  assert.equal(stats.failed, 1)
  assert.equal(trace.order.event, id)
  const first = trace.receipts.find((r) => r.outcome === 'Created')
  assert.equal(trace.attempts.find((a) => a.id === first.attempt).status, 0)
  first.attempt = null
  assert.equal(summarize(trace).passed, false)
})
test('burst size must match an allowed preset', async () => {
  for (const copies of ['100', 0, 1000, 3.5]) await api('burst', { copies }, 400)
})
test('stream announces state changes after connection', async () => {
  const abort = new AbortController()
  try {
    const response = await fetch(origin + '/api/stream', {
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(3000)]),
    })
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    assert.match((await reader.read()).value, /connected/)
    await send('healthy', 'stream')
    assert.match((await reader.read()).value, /changed/)
  } finally {
    abort.abort()
  }
})
test('legacy receipts survive the schema upgrade without fabricated links', () => {
  const path = dir + '/legacy.sqlite'
  const db = new DatabaseSync(path)
  db.exec(
    "CREATE TABLE receipts(id INTEGER PRIMARY KEY,event TEXT,outcome TEXT,received INTEGER); INSERT INTO receipts VALUES(1,'old','Created',1)",
  )
  db.close()
  const r = openReceiver(path)
  assert.equal(r.one('SELECT attempt FROM receipts WHERE id=1').attempt, null)
  r.receive('new', { order_id: 'NEW' }, 'healthy', 'attempt-2')
  assert.equal(r.one('SELECT attempt FROM receipts WHERE id=2').attempt, 'attempt-2')
  r.db.close()
})
test('event reports omit local endpoint configuration', async () => {
  const { id } = await send('custom', 'private')
  assert.equal('destination' in (await settled(id)).event, false)
  assert.equal('destination' in (await api('overview')).events[0], false)
})

import { signed, authentic } from '../src/wire.js'
import { startWorker } from '../src/worker.js'
test('Verify identifies the deliberate race and distinguishes no evidence', async () => {
  for (const [kind, expected] of [
    ['atomic', ['pass', 'pass', 'pass', 'pass']],
    ['racy', ['pass', 'pass', 'fail', 'fail']],
    ['custom', ['inconclusive', 'inconclusive', 'inconclusive', 'inconclusive']],
  ]) {
    const { rows } = await api('verify', { kind }, 200)
    assert.deepEqual(
      rows.map((r) => r.verdict),
      expected,
    )
    if (kind !== 'custom') {
      assert.equal(rows[1].attempts[0].sender, 0)
      assert.equal(rows[1].attempts[0].receiver, 200)
      assert.equal(rows[2].count, kind === 'racy' ? 6 : 1)
      assert.equal(rows[3].count, kind === 'racy' ? 2 : 1)
    }
  }
})
test('same API key returns one event even across parallel submissions', async () => {
  const send = async (quantity) =>
    fetch(origin + '/api/events', {
      method: 'POST',
      headers: { 'idempotency-key': 'once-1', 'content-type': 'application/json' },
      body: JSON.stringify({ data: { order_id: 'keytest', item: 'Book', quantity } }),
    })
  const ids = await Promise.all(Array.from({ length: 8 }, async () => (await (await send(1)).json()).id))
  assert.ok(ids[0])
  assert.equal(new Set(ids).size, 1)
  assert.equal((await send(2)).status, 409)
})
test('retries respect configured jitter, limits and expiry', () => {
  const q = openQueue(':memory:', { base: 100, limit: 2, jitter: 0.2, random: () => 1 })
  q.create({}, 'healthy', 'shop')
  const now = Date.now()
  const j = q.claim(now)
  q.finish(j, 503, 'outage', now)
  assert.equal(q.claim(now + 119), undefined)
  const retry = q.claim(now + 120)
  assert.equal(retry.tries, 2)
  q.claim(now + 10121)
  assert.equal(q.one('SELECT state FROM jobs').state, 'dead')
  q.db.close()
})
test('signed internal envelopes bind body, scenario and time', () => {
  const now = Date.now(),
    h = signed('test', 'sample', '1', 'healthy', now)
  assert.ok(authentic('test', 'sample', h, now))
  assert.equal(authentic('test', 'other', h, now), false)
  assert.equal(authentic('test', 'sample', h, now + 60001), false)
  assert.equal(authentic('test', 'sample', { ...h, 'x-scenario': 'other' }, now), false)
})
test('worker releases slots even if all finish calls throw', async () => {
  let attempts = 0,
    errors = 0
  const q = {
    claim: () => ({ destination: 'old' }),
    finish: () => {
      attempts++
      throw Error('busy')
    },
  }
  const pump = startWorker(
    q,
    {},
    () => {},
    () => errors++,
  )
  pump()
  await wait(5)
  pump()
  await wait(5)
  assert.equal(attempts, 6)
  assert.equal(errors, 6)
})

test('CLI reads counts from a local probe and sends one ID per scenario', async () => {
  const counts = new Map()
  const listener = createServer(async (req, res) => {
    if (req.method === 'GET') {
      const id = new URL(req.url, 'http://localhost').searchParams.get('event_id')
      res.end(JSON.stringify({ count: counts.get(id) }))
    } else {
      const id = req.headers['idempotency-key']
      counts.set(id, (counts.get(id) || 0) + 1)
      await wait(65)
      res.end()
    }
  })
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  try {
    const base = 'http://127.0.0.1:' + listener.address().port
    const child = spawn(process.execPath, ['cli.js', base + '/orders', base + '/count', '--rounds', '1'])
    let text = ''
    child.stdout.on('data', (chunk) => (text += chunk))
    const [code] = await once(child, 'close')
    assert.equal(code, 1)
    assert.deepEqual(
      JSON.parse(text).rows.map((row) => row.count),
      [2, 2, 6, 2],
    )
  } finally {
    listener.close()
  }
})
test('burst and demo retain the original response when resubmitted', async () => {
  for (const path of ['burst', 'demo']) {
    async function submit() {
      const response = await fetch(origin + '/api/' + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': 'same' },
        body: '{"copies":10}',
      })
      assert.equal(response.status, 202)
      return (await response.json()).id
    }
    assert.equal(await submit(), await submit())
  }
})
test('shared SQLite fixture, stored evidence and trial history', async () => {
  const report = await api('verify', { kind: 'shared', rounds: 3, delay: 2 }, 200)
  assert.ok(report.rows.every(r => r.trials.every(t => t.count === 1)))
  assert.deepEqual(report.rows.map(r => r.clear), [3, 3, 0, 0])
  assert.equal(report.exitCode, 2)
  assert.equal(new Set(report.rows.flatMap((r) => r.trials.map((t) => t.id))).size, 12)
  assert.ok((await api('runs')).some((r) => r.id === report.run))
  assert.deepEqual(await api('run?id=' + report.run), report)
})
test('a completed Verify run is reused for the same request key', async () => {
  const check = async (kind) =>
    fetch(origin + '/api/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'saved-verify' },
      body: JSON.stringify({ kind }),
    })
  const first = await (await check('atomic')).json()
  assert.ok(first.run)
  assert.equal((await (await check('atomic')).json()).run, first.run)
  assert.equal((await check('racy')).status, 409)
})

test('resend and the previous route share one idempotency key', async () => {
  const { id } = await send('healthy')
  const post = async (route) => {
    const r = await fetch(origin + '/api/' + route, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'upgrade-' + id },
      body: JSON.stringify({ id }),
    })
    assert.equal(r.status, 202)
    return r.json()
  }
  const original = await post('replay')
  assert.ok(original.job)
  assert.deepEqual(await post('resend'), original)
})

test('signed requests accept either complete header pair and reject mixed pairs', () => {
  const now = Date.now()
  const { 'x-latchrook-time': time, 'x-latchrook-signature': sig, ...rest } =
    signed('test', 'sample', '1', 'healthy', now)
  const legacy = { ...rest, 'x-replay-time': time, 'x-replay-signature': sig }
  assert.ok(authentic('test', 'sample', legacy, now))
  assert.equal(authentic('test', 'sample', { ...legacy, 'x-latchrook-time': time }, now), false)
  assert.equal(authentic('test', 'sample', { ...rest, 'x-latchrook-time': time, 'x-replay-signature': sig }, now), false)
})

test('concurrent verification requests persist one run and bind its input', async () => {
  const request = async (seed = 7) => {
    const res = await fetch(origin + '/api/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'parallel-verification' },
      body: JSON.stringify({ kind: 'atomic', rounds: 1, seed }),
    })
    return { status: res.status, body: await res.json() }
  }
  const prior = await api('runs')
  const results = await Promise.all(Array.from({ length: 12 }, () => request()))
  const first = results.find(r => r.status === 200)
  assert.ok(first)
  for (const r of results) {
    if (r.status === 409) assert.equal(r.body.error, 'A run is in progress')
    else assert.deepEqual(r, first)
  }
  assert.deepEqual(await request(), first)
  assert.equal((await request(8)).status, 409)
  assert.equal((await api('runs')).length, prior.length + 1)
})
