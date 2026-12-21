import test from 'node:test'
import assert from 'node:assert/strict'
import { fork, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { setTimeout as wait } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { openQueue } from '../src/storage.js'

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lr-recovery-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('startup rejects nonnumeric and out-of-range retry settings', t => {
  const dir = workspace(t)
  for (const [key, invalid] of Object.entries({ RETRY_MS: '60001', MAX_ATTEMPTS: '0', JITTER: '1.2' })) {
    for (const value of ['abc', invalid]) {
      const result = spawnSync(process.execPath, ['server.js'], {
        env: { DATA_DIR: dir, PORT: '0', [key]: value }, timeout: 4000, encoding: 'utf8',
      })
      assert.equal(result.status, 1)
      assert.match(result.stderr, /Invalid queue settings/)
    }
  }
})

for (const committed of [false, true]) {
  test('worker killed ' + (committed ? 'after' : 'before') + ' commit recovers one effect', async t => {
    const dir = workspace(t)
    const policy = { leaseMs: 1000, base: 10, jitter: 0 }
    const q = openQueue(join(dir, 'queue.sqlite'), policy)
    const db = new DatabaseSync(join(dir, 'receiver.sqlite'))
    db.exec('CREATE TABLE orders(event TEXT PRIMARY KEY)')
    const keys = []
    const arrived = Promise.withResolvers()
    const receiver = createServer((req, res) => {
      req.resume()
      const key = req.headers['idempotency-key']
      keys.push(key)
      if (committed || keys.length > 1)
        db.prepare('INSERT OR IGNORE INTO orders VALUES (?)').run(key)
      if (keys.length === 1) return arrived.resolve() // hold the acknowledgement until SIGKILL
      res.writeHead(204).end()
    })
    receiver.listen(0, '127.0.0.1')
    await once(receiver, 'listening')
    const target = 'http://127.0.0.1:' + receiver.address().port + '/orders'
    function start() {
      const worker = fork('src/worker.js', [], {execArgv: []})
      worker.send({ dir, target, policy })
      return worker
    }
    async function stop(worker) {
      if (worker.exitCode !== null || worker.signalCode) return
      const exited = once(worker, 'exit')
      worker.kill('SIGKILL')
      await exited
    }
    const id = q.create({ order_id: '42' }, 'custom', target)
    const count = () => db.prepare('SELECT count(*) AS n FROM orders').get().n
    let worker = start()
    try {
      await Promise.race([arrived.promise, wait(5000, null, {ref:false}).then(() => {throw Error('No delivery')})])
      await stop(worker)
      assert.equal(count(), Number(committed))
      assert.equal(q.one('SELECT state FROM jobs').state, 'sending')
      worker = start()
      for (let i = 0; i < 160 && q.one('SELECT state FROM jobs').state !== 'delivered'; i++) await wait(50)
      assert.equal(q.one('SELECT state FROM jobs').state, 'delivered')
      assert.deepEqual(keys, [id, id])
      assert.equal(count(), 1)
      const attempts = q.all('SELECT * FROM attempts ORDER BY number')
      assert.equal(attempts.length, 2)
      assert.equal(attempts[0].result, 'Worker interrupted')
      assert.notEqual(attempts[0].id, attempts[1].id)
      assert.equal(attempts[1].status, 204)
    } finally {
      await stop(worker)
      receiver.close()
      receiver.closeAllConnections()
      q.db.close()
      db.close()
    }
  })
}
