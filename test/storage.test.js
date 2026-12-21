import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openQueue, openReceiver } from '../src/storage.js'
import { outgoing, localUrl } from '../src/wire.js'
import { verify } from '../src/verify.js'
import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { fork, spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
function scratch(t) {
  const dir = mkdtempSync(tmpdir() + '/v4-')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
test('four processes claim 2,000 jobs once each', async (t) => {
  const path = scratch(t) + '/queue.sqlite'
  const q = openQueue(path)
  q.create({}, 'healthy', 'shop', 2000)
  const workers = Array.from({ length: 4 }, () => fork('checks/drain.js', [path]))
  t.after(() => workers.forEach((w) => w.kill()))
  await Promise.all(workers.map((w) => once(w, 'message')))
  const sums = await Promise.all(
    workers.map(async (w) => {
      const reply = once(w, 'message')
      w.send('run')
      return (await reply)[0]
    }),
  )
  assert.equal(
    sums.reduce((a, b) => a + b, 0),
    2000,
  )
  assert.equal(q.one('SELECT COUNT(DISTINCT job) n FROM attempts').n, 2000)
  assert.equal(q.one("SELECT COUNT(*) n FROM jobs WHERE state='delivered' AND tries=1").n, 2000)
  q.db.close()
})
test('upgrades v3, expires keys and prunes only old completed records', (t) => {
  const dir = scratch(t),
    path = dir + '/queue.sqlite'
  let q = openQueue(path)
  q.db.exec(
    'DROP TABLE runs; DROP INDEX ttl; ALTER TABLE requests DROP COLUMN expires; PRAGMA user_version=3;',
  )
  q.run("INSERT INTO requests VALUES('a','key','x','123')")
  q.db.close()
  q = openQueue(path)
  assert.equal(q.one('PRAGMA user_version').user_version, 5)
  assert.equal(
    q.once('a', 'key', 'x', () => 5),
    123,
  )
  q.run('UPDATE requests SET expires=1')
  assert.equal(
    q.once('a', 'key', 'x', () => 5),
    5,
  )
  const old = q.create({}, 'healthy', 'shop')
  const j = q.claim(Date.now())
  q.finish(j, 200, 'ok', 1)
  q.create({}, 'healthy', 'shop')
  q.run('UPDATE events SET created=1')
  q.run("INSERT INTO runs(id,at,kind,report) VALUES('old',1,'atomic','{}')")
  const r = openReceiver(dir + '/shop.sqlite')
  r.receive(old, { order_id: 'keep' }, 'healthy')
  const prune = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, ['prune.js', ...args], { env: { ...process.env, DATA_DIR: dir } }),
    )
  assert.equal(prune().events, 1)
  assert.equal(q.one('SELECT COUNT(*) n FROM events').n, 2)
  assert.equal(prune('--apply').runs, 1)
  assert.equal(q.one('SELECT COUNT(*) n FROM jobs').n, 1)
  assert.equal(r.one('SELECT COUNT(*) n FROM orders').n, 1)
  assert.equal(r.one('SELECT COUNT(*) n FROM receipts').n, 0)
  q.db.close()
  r.db.close()
})
test('body format, test signature presets and loopback restrictions', () => {
  const body = '{"x": 1}'
  const key = Buffer.from('local test signing secret')
  const stripe = outgoing({ preset: 'stripe', signingKey: key.toString() }, 'id', body, 123)
  assert.equal(
    stripe['stripe-signature'],
    't=123,v1=' +
      createHmac('sha256', key)
        .update('123.' + body)
        .digest('hex'),
  )
  const std = outgoing(
    { preset: 'standard', signingKey: 'whsec_' + key.toString('base64') },
    'id',
    body,
    123,
  )
  assert.equal(
    std['webhook-signature'],
    'v1,' +
      createHmac('sha256', key)
        .update('id.123.' + body)
        .digest('base64'),
  )
  assert.equal(std['webhook-timestamp'], '123')
  assert.throws(() => localUrl('https://example.org'))
  assert.throws(() => outgoing({ headers: { Host: 'other' } }, 'id', body))
})
test('CLI custom config, exit codes 0 and 2, seeded timing and unique rounds', async (t) => {
  const dir = scratch(t)
  const ids = new Set(),
    headers = []
  const s = createServer(async (req, res) => {
    if (req.method === 'GET') return res.end(JSON.stringify({ count: 1 }))
    let text = ''
    for await (const chunk of req) text += chunk
    ids.add(JSON.parse(text).event)
    headers.push(req.headers)
    await wait(60)
    res.end()
  })
  s.listen(0, '127.0.0.1')
  await once(s, 'listening')
  t.after(() => s.close())
  const target = 'http://127.0.0.1:' + s.address().port
  writeFileSync(
    dir + '/config.json',
    JSON.stringify({ target, seed: 3, delay: 2, rounds: 2, minOverlapped: 2, preset: 'stripe' }),
  )
  writeFileSync(dir + '/template.json', '{"event":"{{event_id}}"}')
  for (const probe of [true, false]) {
    const proc = spawn(process.execPath, [
      'cli.js',
      '--config',
      dir + '/config.json',
      '--allow-relay-only',
      '--body-file',
      dir + '/template.json',
      '--secret',
      'SYNTHETIC-KEY',
      '--header',
      'X-Example: yes',
      target,
      ...(probe ? [target + '/count'] : []),
    ])
    let text = ''
    proc.stdout.on('data', (chunk) => (text += chunk))
    const [code] = await once(proc, 'close')
    assert.equal(code, probe ? 0 : 2)
    assert.ok(!text.includes('SYNTHETIC-KEY'))
    const report = JSON.parse(text)
    assert.equal(report.rows[3].trials[1].offset, 1)
    assert.equal(report.rows[1].unknown, probe ? 0 : 2)
    assert.deepEqual(
      report.rows[2].trials.map((t) => t.attempts.length),
      [6, 2],
    )
  }
  assert.equal(ids.size, 16)
  assert.ok(headers.every((h) => h['stripe-signature'] && h['x-example'] === 'yes'))
})
