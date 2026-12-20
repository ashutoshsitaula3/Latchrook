import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'

// Ephemeral, capability-scoped relay. Clients never supply a forwarding URL.
export async function exchange(plans, offset = null) {
  const token = randomUUID(),
    pending = [],
    origin = performance.now()
  const now = () => Math.round((performance.now() - origin) * 1000) / 1000
  const rows = plans.map((p) => ({ step: p.step, delay: p.delay || 0, sender: 0, receiver: 0 }))
  // Avoid measuring the skew from opening each sender-to-relay connection.
  const parallel = plans[0].step === 'parallel'
  const barrier = Promise.withResolvers()
  let arrived = 0
  const deadline = parallel ? setTimeout(() => barrier.resolve(false), 1500) : undefined
  const proxy = createServer((req, res) => {
    const i = Number(req.headers['x-index']),
      row = rows[i],
      plan = plans[i]
    if (req.headers['x-run'] !== token || req.method !== 'POST' || !row || row.arrived !== undefined)
      return res.writeHead(403).end()
    row.arrived = now()
    pending.push(
      (async () => {
        try {
          if (parallel) {
            if (++arrived === plans.length) barrier.resolve(true)
            if (!(await barrier.promise)) throw Error('Batch did not arrive')
          }
          if (row.delay) await wait(row.delay)
          row.forwarded = now()
          const response = await fetch(plan.url, {
            method: 'POST',
            redirect: 'manual',
            signal: AbortSignal.timeout(plan.timeout || 2500),
            body: plan.body,
            headers: plan.headers,
          })
          row.receiver = response.status
          row.end = now()
          let payload = ''
          if (plan.shop) payload = await response.text()
          else await response.body?.cancel()
          if (plan.step === 'drop' || (plan.step === 'first' && JSON.parse(payload).first))
            return res.destroy()
          if (!res.destroyed) res.writeHead(response.status).end(payload)
        } catch (e) {
          row.error = e.name === 'TimeoutError' ? 'Timed out' : 'Receiver unavailable'
          res.destroy()
        } finally {
          row.end ??= now()
        }
      })(),
    )
  })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  async function send(i) {
    const row = rows[i]
    row.start = now()
    try {
      const res = await fetch('http://127.0.0.1:' + proxy.address().port, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'x-run': token, 'x-index': String(i) },
        signal: AbortSignal.timeout(5000),
      })
      row.sender = res.status
      if (plans[i].shop) row.outcome = (await res.json()).outcome
      else await res.body?.cancel()
    } catch {
      row.error ??= 'No reply'
    }
    row.finished = now()
  }
  try {
    if (offset !== null) {
      const first = send(0)
      if (offset > 0) await wait(offset)
      await Promise.all([first, send(1)])
    } else if (plans[0].step === 'parallel') await Promise.all(plans.map((_, i) => send(i)))
    else for (const i of plans.keys()) await send(i)
    await Promise.all(pending)
    return rows
  } finally {
    clearTimeout(deadline)
    proxy.close()
    proxy.closeAllConnections()
  }
}
