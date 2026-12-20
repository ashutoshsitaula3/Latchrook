import { DatabaseSync } from 'node:sqlite'
import { createServer } from 'node:http'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'

const mode = process.argv[2]
if (!['naive', 'unique', 'claim-first'].includes(mode))
  throw Error('Choose naive, unique or claim-first.')
const dir = mkdtempSync(tmpdir() + '/replay-orders-')
const path = dir + '/shop.sqlite'
const db = new DatabaseSync(path)
db.exec('CREATE TABLE claims(event TEXT PRIMARY KEY); CREATE TABLE orders(event TEXT NOT NULL)')
if (mode === 'unique') db.exec('CREATE UNIQUE INDEX unique_event ON orders(event)')
const count = db.prepare('SELECT count(*) AS count FROM orders WHERE event=?')
let lost
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')
  if (req.headers.origin) return res.writeHead(403).end()
  if (req.method === 'GET' && url.pathname === '/count') {
    const id = url.searchParams.get('event_id')
    return res.end(JSON.stringify({ ...count.get(id), confirmedLost: lost === id }))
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
  if (mode === 'naive' && count.get(id).count) return res.end()
  // The async boundary represents work between checking and writing.
  await wait(5)
  db.prepare('INSERT OR IGNORE INTO orders VALUES (?)').run(id)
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
