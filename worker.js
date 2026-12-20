import { exchange } from './relay.js'
import { openQueue } from './storage.js'
import { signed } from './wire.js'

export async function deliver(q, job, config) {
  const { target, shop, secret } = config
  let status = 0,
    result = 'Connection lost'
  try {
    const internal = job.destination === 'shop'
    if (!internal && job.destination !== target) throw Error('Destination changed')
    const body = JSON.stringify({ id: job.event, type: 'order.created', data: JSON.parse(job.payload) })
    const mode = job.kind === 'recovery' ? 'healthy' : job.mode
    const [row] = await exchange([
      {
        url: internal ? shop + '/shop' : target,
        step: internal && mode === 'lost' ? 'first' : 'send',
        shop: internal,
        timeout: 4000,
        body,
        headers: {
          'content-type': 'application/json',
          'idempotency-key': job.event,
          ...(internal ? signed(secret, body, job.lease, mode) : {}),
        },
      },
    ])
    status = row.sender
    result =
      row.outcome ||
      (status ? 'HTTP ' + status : row.error === 'Timed out' ? 'Timed out' : 'Connection lost')
  } catch (error) {
    if (error.name === 'TimeoutError') result = 'Timed out'
    if (error.message === 'Destination changed') result = error.message
  } finally {
    q.finish(job, status, result, Date.now())
  }
}

export function startWorker(q, config, notify, log) {
  let active = 0
  function pump() {
    try {
      while (active < 3) {
        const job = q.claim(Date.now())
        if (!job) break
        active++
        void deliver(q, job, config)
          .catch(log)
          .finally(() => {
            active--
            notify()
          })
        notify()
      }
    } catch (error) {
      log(error)
    }
  }
  return pump
}
if (process.send) {
  process.on('disconnect', () => process.exit())
  process.once('message', (config) => {
    const q = openQueue(config.dir + '/queue.sqlite', config.policy)
    const pump = startWorker(
      q,
      config,
      () => process.send('changed'),
      (error) => console.error(JSON.stringify({ component: 'worker', error: error.message })),
    )
    setInterval(pump, 75)
  })
}
