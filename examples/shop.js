// A plain receiver: no instrumentation, count endpoint or testing SDK.
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync(process.argv[2] || 'demo.sqlite')
db.exec('CREATE TABLE IF NOT EXISTS orders(event TEXT NOT NULL)')
const insert = db.prepare('INSERT INTO orders VALUES (?)')
const server = createServer((req, res) => {
  const id = req.headers['idempotency-key']
  if (req.headers.origin || req.method !== 'POST' || req.url !== '/orders' ||
      !/^test_[a-f0-9-]{36}$/.test(id || '')) return res.writeHead(400).end()
  req.resume()
  insert.run(id) // Deliberate bug: no unique constraint.
  res.writeHead(204).end()
})
server.listen(Number(process.env.PORT ?? 4000), '127.0.0.1', () =>
  console.log('http://127.0.0.1:' + server.address().port + '/orders'))
