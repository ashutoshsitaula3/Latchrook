// Disposable in-memory receiver for CLI practice. Use synthetic data only.
import { createServer } from 'node:http'
import { setTimeout as wait } from 'node:timers/promises'
const counts = new Map()
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  if (req.headers.origin) return res.writeHead(403).end()
  if (req.method === 'GET' && url.pathname === '/count') {
    const count = counts.get(url.searchParams.get('event_id')) || 0
    res.setHeader('content-type', 'application/json')
    return res.end(JSON.stringify({ count }))
  }
  if (req.method !== 'POST' || url.pathname !== '/orders') return res.writeHead(404).end()
  const id = req.headers['idempotency-key']
  if (!id) return res.writeHead(400).end()
  req.resume()
  await wait(80)
  if (!counts.has(id)) counts.set(id, 1)
  res.writeHead(200).end()
})
server.listen(4000,'127.0.0.1',()=>console.log('Example receiver on 127.0.0.1:4000'))
