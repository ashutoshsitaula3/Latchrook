import { DatabaseSync } from 'node:sqlite'
import { createServer } from 'node:http'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'

const mode = process.argv[2]
if (mode === 'sync-two-instance') {
  const { startSync } = await import('./sync.js')
  await startSync()
} else {
  const modes = [
    'no-unique', 'double-write', 'ack-then-apply', 'split-write',
    'naive',
    'unique',
    'claim-first',
    'stale-latent',
    'stale-barrier',
    'correct-barrier',
    'stale',
    'correct',
    'audit',
    'lagging',
  ]
  if (!modes.includes(mode)) throw Error('Choose ' + modes.join(', '))
  const windows = new Map(),
    gates = new Map(),
    audit = new Map()
  const broken = ['no-unique','double-write','ack-then-apply','split-write'].includes(mode)
  const stale = broken || mode === 'naive' || mode.startsWith('stale')
  function quiet(id) {
    let gate = gates.get(id)
    if (!gate) {
      gate = Promise.withResolvers()
      gates.set(id, gate)
    }
    clearTimeout(gate.timer)
    gate.timer = setTimeout(() => {
      gates.delete(id)
      gate.resolve()
    }, 12)
    return gate.promise
  }
  const dir = mkdtempSync(tmpdir() + '/latchrook-orders-')
  const path = dir + '/shop.sqlite'
  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE claims(event TEXT PRIMARY KEY); CREATE TABLE orders(event TEXT NOT NULL)')
  if (!stale) db.exec('CREATE UNIQUE INDEX unique_event ON orders(event)')
  const count = db.prepare('SELECT count(*) AS count FROM orders WHERE event=?')
  let lost
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    if (req.headers.origin) return res.writeHead(403).end()
    if (req.method === 'GET' && url.pathname === '/count') {
      const id = url.searchParams.get('event_id')
      return res.end(
        JSON.stringify({
          count: mode === 'lagging' ? 0 : count.get(id).count,
          confirmedLost: lost === id,
          auditRows: audit.get(id),
          windows:
            mode === 'claim-first' || process.argv.includes('--relay-only') ? undefined : windows.get(id),
        }),
      )
    }
    if (req.method !== 'POST' || url.pathname !== '/orders') return res.writeHead(404).end()
    const id = req.headers['idempotency-key']
    if (!/^test_[a-f0-9-]{36}$/.test(id || '')) return res.writeHead(400).end()
    req.resume()
    if (mode === 'claim-first') {
      if (!lost) {
        const child = spawnSync(process.execPath, [
          fileURLToPath(new URL('./claim.js', import.meta.url)),
          path,
          id,
        ])
        if (child.status !== 17 || !db.prepare('SELECT 1 FROM claims WHERE event=?').get(id))
          return res.writeHead(500).end()
        lost = id
        return res.destroy()
      }
      if (!db.prepare('INSERT OR IGNORE INTO claims VALUES (?)').run(id).changes) return res.end()
    }
    if (broken) {
      const write = () => db.prepare('INSERT INTO orders VALUES (?)').run(id)
      if (mode === 'ack-then-apply') {
        res.end()
        setTimeout(write, 12)
        return
      }
      if (mode === 'split-write') {
        // A write before a separate completion marker leaves retries unprotected.
        if (!db.prepare('SELECT 1 FROM claims WHERE event=?').get(id)) {
          write()
          await quiet(id)
          db.prepare('INSERT OR IGNORE INTO claims VALUES (?)').run(id)
        }
      } else {
        write()
        if (mode === 'double-write') write()
      }
      return res.end()
    }
    const start = performance.now()
    const exists = count.get(id).count > 0
    if (mode.endsWith('-barrier')) await quiet(id)
    else {
      const ms = mode === 'unique' ? 16 : mode === 'stale-latent' ? 0 : Number(process.env.FIXTURE_MS ?? 5)
      if (ms) await wait(ms)
      else await Promise.resolve()
    }
    if (!stale || !exists) db.prepare('INSERT OR IGNORE INTO orders VALUES (?)').run(id)
    const end = performance.now()
    if (!windows.has(id)) windows.set(id, [])
    windows.get(id).push([start, end])
    if (mode === 'audit') audit.set(id, (audit.get(id) ?? 0) + 1)
    res.end()
  })
  server.listen(Number(process.env.PORT ?? 4000), '127.0.0.1', () =>
    console.log('http://127.0.0.1:' + server.address().port),
  )
  process.on('exit', () => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit())
}
