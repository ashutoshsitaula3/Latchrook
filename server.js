import { lockDirectory } from './src/lock.js'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { verify } from './src/verify.js'
import { localUrl } from './src/wire.js'
import { createServer } from 'node:http'
import { readFileSync, mkdirSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { openQueue, openReceiver } from './src/storage.js'

const dir = process.env.DATA_DIR || 'data'
mkdirSync(dir, { recursive: true })
lockDirectory(dir)
const policy = {
  base: Number(process.env.RETRY_MS || 3000),
  limit: Number(process.env.MAX_ATTEMPTS || 4),
  jitter: Number(process.env.JITTER ?? 0.15),
}
const queue = openQueue(dir + '/queue.sqlite', policy)
const receiver = openReceiver(dir + '/shop.sqlite')
const secret = randomBytes(32).toString('hex')
const modes = ['lost', 'healthy', 'flaky', 'offline', 'reject']
const target = process.env.WEBHOOK_URL && localUrl(process.env.WEBHOOK_URL)
const probe = process.env.PROBE_URL && localUrl(process.env.PROBE_URL)
let verifying = false
const files = new Map(
  ['index.html', 'app.js', 'style.css', 'trace.js'].map((name) => [
    '/' + name,
    readFileSync(new URL('./public/' + name, import.meta.url)),
  ]),
)
let origin

const subscribers = new Set()
let pending = false
function notify() {
  if (pending) return
  pending = true
  setTimeout(() => {
    pending = false
    for (const client of subscribers) client.write('data: changed\n\n')
  }, 60)
}
setInterval(() => {
  for (const client of subscribers) client.write(': keepalive\n\n')
}, 15000).unref()

function ensure(ok, message, status = 400) {
  if (!ok) throw Object.assign(Error(message), { status })
}
function validate(data) {
  ensure(data && typeof data === 'object', 'Expected a JSON object')
  const { order_id, item, quantity } = data
  ensure(
    typeof order_id === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(order_id),
    'Use 1–48 letters, digits, underscores or dashes for order ID',
  )
  ensure(
    typeof item === 'string' && item.trim() && item.length <= 80,
    'Enter an item up to 80 characters',
  )
  ensure(Number.isInteger(quantity) && quantity > 0 && quantity <= 999, 'Quantity must be 1–999')
  return { order_id, item: item.trim(), quantity }
}
function overview() {
  const events = queue.all(`SELECT e.id,e.mode,e.payload,e.created,
    CASE
      WHEN EXISTS (SELECT 1 FROM jobs w WHERE w.event=e.id AND w.state='sending') THEN 'sending'
      WHEN EXISTS (SELECT 1 FROM jobs w WHERE w.event=e.id AND w.state='queued') THEN 'queued'
      ELSE j.state END state,j.last,j.tries,j.due,
    EXISTS(SELECT 1 FROM jobs b WHERE b.event=e.id AND b.kind='burst') burst,
    (SELECT count(*) FROM attempts a JOIN jobs k ON a.job=k.id WHERE k.event=e.id) attempts
    FROM events e JOIN jobs j ON j.id=(SELECT max(id) FROM jobs WHERE event=e.id)
    ORDER BY e.rowid DESC LIMIT 500`)
  const orders = receiver.all('SELECT * FROM orders ORDER BY rowid DESC LIMIT 500')
  const present = new Set(
    queue
      .all(
        'SELECT id FROM events WHERE id IN (SELECT value FROM json_each(?))',
        JSON.stringify(orders.map((o) => o.event)),
      )
      .map((r) => r.id),
  )
  const counts = queue.all('SELECT state,count(*) n FROM jobs GROUP BY state')
  return {
    events,
    counts,
    custom: Boolean(target),
    limit: policy.limit,
    modes,
    now: Date.now(),
    stats: receiver.one(`SELECT count(*) orders,
      (SELECT count(*) FROM receipts WHERE outcome='Duplicate ignored') duplicates FROM orders`),
    orders: orders.map((o) => ({ ...o, archived: !present.has(o.event) })),
  }
}
function detail(id) {
  const event = queue.one('SELECT id,mode,payload,created FROM events WHERE id=?', id)
  ensure(event, 'Unknown event', 404)
  const order =
    event.mode === 'custom'
      ? null
      : receiver.one(
          'SELECT event,saved FROM orders WHERE order_id=?',
          JSON.parse(event.payload).order_id,
        )
  return {
    event,
    order: order || null,
    jobs: queue.all('SELECT id,kind,state,due,tries FROM jobs WHERE event=? ORDER BY id DESC', id),
    attempts: queue.all(
      `SELECT a.*,j.kind FROM attempts a JOIN jobs j ON j.id=a.job
      WHERE j.event=? ORDER BY a.rowid DESC`,
      id,
    ),
    receipts: receiver.all('SELECT * FROM receipts WHERE event=? ORDER BY id DESC', id),
  }
}
async function read(req) {
  ensure(
    req.headers['content-type']?.split(';')[0] === 'application/json',
    'Expected application/json',
    415,
  )
  let text = ''
  req.setEncoding('utf8')
  for await (const part of req) {
    text += part
    ensure(text.length <= 16384, 'Payload too large', 413)
  }
  try {
    const body = JSON.parse(text)
    if (body && typeof body === 'object') return body
  } catch {}
  ensure(false, 'Invalid JSON')
}

const server = createServer(async (req, res) => {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  )
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cache-Control', 'no-store')
  const send = (data, status = 200) => {
    if (status === 202) notify()
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(data))
  }
  try {
    const host = req.headers.host
    ensure(
      [new URL(origin).host, 'localhost:' + server.address().port].includes(host),
      'Unknown host',
      403,
    )
    ensure(!req.headers.origin || req.headers.origin === 'http://' + host, 'Origin mismatch', 403)
    const url = new URL(req.url, origin)
    const path = url.pathname === '/' ? '/index.html' : url.pathname
    if (req.method === 'GET') {
      if (files.has(path)) {
        res.setHeader(
          'Content-Type',
          { html: 'text/html', js: 'text/javascript', css: 'text/css' }[path.split('.')[1]] +
            '; charset=utf-8',
        )
        return res.end(files.get(path))
      }
      if (path === '/api/stream') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
        res.write('data: connected\n\n')
        subscribers.add(res)
        res.on('close', () => subscribers.delete(res))
        return
      }
      if (path === '/api/runs')
        return send(queue.all('SELECT id,kind,at FROM runs ORDER BY at DESC LIMIT 50'))
      if (path === '/api/run') {
        const row = queue.one('SELECT report FROM runs WHERE id=?', url.searchParams.get('id'))
        ensure(row, 'Unknown run', 404)
        return send(JSON.parse(row.report))
      }
      if (path === '/api/overview') return send(overview())
      if (path === '/api/event') return send(detail(url.searchParams.get('id')))
    }
    ensure(req.method === 'POST', 'Route not found', 404)
    const data = await read(req)
    if (path === '/shop') return send({ error: 'Internal route' }, 403)
    const key = req.headers['idempotency-key']
    ensure(key === undefined || /^[a-zA-Z0-9_.:-]{1,128}$/.test(key), 'Invalid idempotency key')
    if (path === '/api/verify') {
      ensure(
        ['atomic', 'shared', 'racy'].includes(data.kind) || (data.kind === 'custom' && target),
        'Invalid receiver',
      )
      ensure(!verifying, 'A run is in progress', 409)
      verifying = true
      try {
        const { rounds = 1, delay = 0, seed = 7 } = data
        ensure(
          [1, 3, 6].includes(rounds) &&
            Number.isInteger(delay) &&
            delay >= 0 &&
            delay <= 50 &&
            Number.isSafeInteger(seed),
          'Invalid trial settings',
        )
        const input = JSON.stringify([data.kind, rounds, delay, seed])
        if (key) {
          const prior = queue.one(
            'SELECT * FROM requests WHERE route=? AND token=? AND expires>?',
            path,
            key,
            Date.now(),
          )
          if (prior) {
            ensure(prior.input === input, 'Key reused with different input', 409)
            return send(JSON.parse(prior.response))
          }
        }
        const result = await verify(
          { shop, second, secret, target, probe, rounds, delay, seed },
          data.kind,
        )
        return send(
          queue.once(path, key, input, () => {
            queue.run(
              'INSERT INTO runs(id,at,kind,report,seed,schedule,probe_kind,evidence,verdict) VALUES(?,?,?,?,?,?,?,?,?)',
              result.run,
              result.at,
              result.kind,
              JSON.stringify(result),
              result.seed,
              JSON.stringify({ rounds, delay }),
              result.probeKind,
              JSON.stringify(result.rows.map(row => row.evidence)),
              result.exitCode,
            )
            return result
          }),
        )
      } finally {
        verifying = false
      }
    }
    function accepted(input, fn) {
      // Keep the persisted key namespace so upgrades cannot enqueue the same job twice.
      const scope = path === '/api/resend' ? '/api/replay' : path
      return send(queue.once(scope, key, JSON.stringify(input), fn), 202)
    }
    if (path === '/api/events') {
      const mode = data.mode ?? 'healthy'
      ensure(modes.includes(mode) || (mode === 'custom' && target), 'Unknown scenario')
      const payload = validate(data.data)
      return accepted([mode, payload], () => ({
        id: queue.create(payload, mode, mode === 'custom' ? target : 'shop'),
      }))
    }
    if (path === '/api/recover') {
      ensure(
        typeof data.id === 'string' &&
          queue.one(
            "SELECT 1 FROM events JOIN jobs ON events.id=jobs.event WHERE events.id=? AND mode='offline' AND state='dead'",
            data.id,
          ),
        'Wait for a persistent outage to exhaust its retries',
        409,
      )
      return accepted(data.id, () => ({ job: queue.enqueue(data.id, 'recovery') }))
    }
    if (path === '/api/resend' || path === '/api/replay') {
      ensure(
        typeof data.id === 'string' && queue.one('SELECT 1 FROM events WHERE id=?', data.id),
        'Unknown event',
        404,
      )
      return accepted(data.id, () => ({ job: queue.enqueue(data.id) }))
    }
    if (path === '/api/burst') {
      ensure([10, 25, 50, 100].includes(data.copies), 'Choose 10, 25, 50 or 100 jobs')
      return accepted(data.copies, () => {
        const order_id = 'LAB-' + randomUUID().slice(0, 8)
        const id = queue.create(
          { order_id, item: 'Studio headphones', quantity: 1 },
          'lost',
          'shop',
          data.copies,
        )
        return { id }
      })
    }
    if (path === '/api/demo') {
      return accepted({}, () => {
        const batch = randomUUID().slice(0, 8)
        const ids = ['healthy', 'reject', 'flaky', 'healthy', 'lost'].map((mode, i) =>
          queue.create(
            {
              order_id: 'ORD-' + batch + '-' + (i + 1),
              item: ['Notebook', 'Pen set', 'Desk lamp', 'Canvas bag', 'Studio headphones'][i],
              quantity: 1,
            },
            mode,
            'shop',
          ),
        )
        return { id: ids.at(-1) }
      })
    }
    ensure(false, 'Route not found', 404)
  } catch (err) {
    if (!err.status) console.error(err)
    send({ error: err.status ? err.message : 'Unexpected server error' }, err.status || 500)
  }
})
function child(file) {
  return fork(new URL('./src/' + file, import.meta.url), [], {
    execArgv: [],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
}
const receiverProcess = child('shop.js')
receiverProcess.on('exit', () => process.exit(1))
receiverProcess.send({ dir, secret })
const [shop] = await once(receiverProcess, 'message')
const other = child('shop.js')
other.on('exit', () => process.exit(1))
other.send({ dir, secret })
const [second] = await once(other, 'message')
function start(failures = 0) {
  const began = Date.now()
  const worker = child('worker.js')
  worker.on('message', notify)
  worker.on('exit', () => {
    const next = Date.now() - began > 30000 ? 0 : Math.min(6, failures + 1)
    setTimeout(() => start(next), Math.min(30000, 500 * 2 ** next))
  })
  worker.send({ dir, secret, target, shop, policy })
}
start()
start()
server.listen(Number(process.env.PORT ?? 3000), '127.0.0.1', () => {
  origin = 'http://127.0.0.1:' + server.address().port
  console.log('Latchrook listening on ' + origin)
})
