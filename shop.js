import { createServer } from 'node:http'
import { openReceiver } from './storage.js'
import { authentic } from './wire.js'
import { setTimeout as wait } from 'node:timers/promises'

process.on('disconnect', () => process.exit())
process.once('message', ({ dir, secret }) => {
  const r = openReceiver(dir + '/shop.sqlite')
  // Isolate diagnostic fixtures from real dashboard orders.
  r.db.exec('CREATE TEMP TABLE effects(event TEXT, kind TEXT)')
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
        return send(200, r.one('SELECT count(*) count FROM effects WHERE event=?', id))
      }
      if (req.url === '/fixture') {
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
        return send(200, { ok: true })
      }
      if (req.url !== '/shop') return res.writeHead(404).end()
      const receipt = r.receive(id, data, mode, req.headers['x-attempt'])
      send(
        { Created: 201, Unavailable: 503, Rejected: 422, 'Conflicting order': 409 }[receipt.outcome] ||
          200,
        receipt,
      )
    } catch {
      res.writeHead(500).end()
    }
  })
  server.listen(0, '127.0.0.1', () => process.send('http://127.0.0.1:' + server.address().port))
})
