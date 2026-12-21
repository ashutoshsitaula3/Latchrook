import { createServer } from 'node:http'
import { openReceiver } from './storage.js'
import { authentic } from './wire.js'
import { setTimeout as wait } from 'node:timers/promises'

process.on('disconnect', () => process.exit())
process.once('message', ({ dir, secret }) => {
  const r = openReceiver(dir + '/shop.sqlite')
  // Isolate diagnostic fixtures from real dashboard orders.
  r.db.exec('CREATE TEMP TABLE effects(event TEXT, kind TEXT)')
  const windows = new Map()
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.headers.origin) return res.writeHead(403).end()
      let body = ''
      req.setEncoding('utf8')
      for await (const piece of req) {
        body += piece
        if (body.length > 16384) return res.writeHead(413).end()
      }
      if (!authentic(secret, body, req.headers)) return res.writeHead(403).end()
      const { id, data } = JSON.parse(body)
      const mode = req.headers['x-scenario']
      function send(status, value) {
        res.writeHead(status, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(value))
      }
      if (req.url === '/probe') {
        if (mode === 'shared')
          return send(200, r.one('SELECT count(*) count FROM shared_effects WHERE event=?', id))
        const observation = r.one('SELECT count(*) count FROM effects WHERE event=?', id)
        send(200, { ...observation, windows: windows.get(id) })
        windows.delete(id)
        return
      }
      if (req.url === '/fixture') {
        const start = performance.now()
        const exists = r.one('SELECT 1 FROM effects WHERE event=?', id)
        // Deliberately split read and write to expose a concurrent check-then-act bug.
        await wait(80)
        if (mode === 'shared') {
          r.run('INSERT INTO shared_effects VALUES(?,?) ON CONFLICT DO NOTHING', id, Date.now())
        } else if (mode === 'racy') {
          if (!exists) r.run("INSERT INTO effects VALUES(?,'racy')", id)
        } else {
          r.run(
            "INSERT INTO effects SELECT ?,'atomic' WHERE NOT EXISTS(SELECT 1 FROM effects WHERE event=?)",
            id,
            id,
          )
        }
        // Shared workers have different clock origins. Never combine their timestamps.
        if (mode !== 'shared') {
          const end = performance.now()
          if (!windows.has(id)) {
            if (windows.size >= 512) windows.delete(windows.keys().next().value)
            windows.set(id, [])
          }
          windows.get(id).push([start, end])
        }
        return send(200, { ok: true })
      }
      if (req.url !== '/shop') return res.writeHead(404).end()
      const receipt = r.receive(id, data, mode, req.headers['x-attempt'])
      send(
        { Created: 201, Unavailable: 503, Rejected: 422, 'Conflicting order': 409 }[receipt.outcome] || 200,
        receipt,
      )
    } catch (error) {
      const reason = error.code?.startsWith?.('ERR_SQLITE') ? 'database'
        : error instanceof SyntaxError ? 'malformed' : 'internal'
      console.error(JSON.stringify({ component: 'shop', reason }))
      if (!res.headersSent) res.writeHead(reason === 'malformed' ? 400 : 500)
      res.end()
    }
  })
  server.listen(0, '127.0.0.1', () => process.send('http://127.0.0.1:' + server.address().port))
})
