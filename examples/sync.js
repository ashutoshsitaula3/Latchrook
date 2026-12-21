import { DatabaseSync } from 'node:sqlite'
import { fork } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { once } from 'node:events'

// The coordinator owns the temporary database. Only the children handle requests.
export async function startSync() {
  const dir = mkdtempSync(tmpdir() + '/latchrook-sync-')
  const path = dir + '/sync.sqlite'
  const db = new DatabaseSync(path)
  db.exec(
    'PRAGMA journal_mode=WAL; CREATE TABLE orders(id TEXT); CREATE INDEX by_event ON orders(id); CREATE TABLE spans(id TEXT,a REAL,b REAL); CREATE INDEX by_id ON spans(id)',
  )
  db.close()
  const children = []
  async function close() {
    await Promise.all(
      children.map(async (c) => {
        if (c.kill()) await once(c, 'exit')
      }),
    )
    rmSync(dir, { recursive: true, force: true })
  }
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => close().then(() => process.exit()))
  for (let i = 0; i < 2; i++) {
    const child = fork(new URL('./sync.js', import.meta.url), [path])
    children.push(child)
    child.address = (await once(child, 'message'))[0]
  }
  console.log(children.map((c) => c.address).join(' '))
}
if (import.meta.main) {
  const db = new DatabaseSync(process.argv[2])
  db.exec('PRAGMA busy_timeout=2000')
  const count = db.prepare('SELECT COUNT(*) AS n FROM orders WHERE id=?')
  const insert = db.prepare('INSERT INTO orders VALUES (?)')
  const record = db.prepare('INSERT INTO spans VALUES (?,?,?)')
  const spans = db.prepare('SELECT a,b FROM spans WHERE id=?')
  const now = () => performance.timeOrigin + performance.now()
  process.on('disconnect', () => process.exit())
  const server = createServer((req, res) => {
    try {
      if (req.headers.origin) return res.writeHead(403).end()
      const url = new URL(req.url, 'http://localhost')
      if (req.method === 'GET' && url.pathname === '/count') {
        const id = url.searchParams.get('event_id')
        return res.end(
          JSON.stringify({
            count: count.get(id).n,
            clock: 'epoch-ms',
            windows: spans.all(id).map((r) => [r.a, r.b]),
          }),
        )
      }
      if (req.method !== 'POST' || url.pathname !== '/orders') return res.writeHead(404).end()
      const id = req.headers['idempotency-key']
      if (!/^test_[a-f0-9-]{36}$/.test(id || '')) return res.writeHead(400).end()
      req.resume()
      const start = now()
      if (!count.get(id).n) {
        insert.run(id)
        record.run(id, start, now())
      } else record.run(id, start, start)
      res.end()
    } catch {
      res.writeHead(500).end()
    }
  })
  server.listen(0, '127.0.0.1', () => process.send('http://127.0.0.1:' + server.address().port))
}
