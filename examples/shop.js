// A plain receiver: no instrumentation, count endpoint or testing SDK.
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync(process.argv[2] || 'demo.sqlite')
db.exec('CREATE TABLE IF NOT EXISTS orders(event TEXT NOT NULL)')
const protectedMode = process.argv[3] === '--unique'
if (protectedMode) db.exec('CREATE UNIQUE INDEX IF NOT EXISTS event_key ON orders(event)')
const insert = db.prepare('INSERT INTO orders VALUES (?)' + (protectedMode ? ' ON CONFLICT(event) DO NOTHING' : ''))
const server = createServer((req, res) => {
  const id = req.headers['idempotency-key']
  if (req.headers.origin || req.method !== 'POST' || req.url !== '/orders' ||
      !/^test_[a-f0-9-]{36}$/.test(id || '')) return res.writeHead(400).end()
  req.resume()
  insert.run(id) // The default deliberately permits duplicates.
  res.writeHead(204).end()
})
server.listen(Number(process.env.PORT ?? 4000), '127.0.0.1', () =>
  console.log('http://127.0.0.1:' + server.address().port + '/orders'))
