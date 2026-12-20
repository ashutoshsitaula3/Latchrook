import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { cpus, platform, arch } from 'node:os'
import { verify } from './verify.js'

const N = 100
const meta = {
  timestamp: new Date().toISOString(),
  node: process.version,
  platform: platform(),
  arch: arch(),
  cpu: cpus()[0].model,
  cores: cpus().length,
  N,
  rounds: 6,
  minOverlapped: 3,
  parallelRuns: 4,
}
async function cell(handler, ms) {
  const counts = new Map(),
    audit = new Map()
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') {
      const id = new URL(req.url, 'http://localhost').searchParams.get('event_id')
      const count = handler === 'lagging' ? 0 : counts.get(id) || 0
      return res.end(JSON.stringify({ count, auditRows: audit.get(id) || 0 }))
    }
    const id = req.headers['idempotency-key']
    const existed = counts.has(id)
    if (ms) await wait(ms)
    else await Promise.resolve()
    if (handler === 'audit') audit.set(id, (audit.get(id) || 0) + 1)
    if (!(handler === 'stale' ? existed : counts.has(id))) counts.set(id, (counts.get(id) || 0) + 1)
    res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const target = 'http://127.0.0.1:' + server.address().port
  const result = {
    handler,
    ms,
    N,
    detected: 0,
    noDuplicate: 0,
    inconclusive: 0,
    falseAssurance: 0,
    falsePositives: 0,
    concurrentHits: 0,
    retryHits: 0,
    naRounds: 0,
    staleNoDuplicateRounds: 0,
  }
  try {
    for (let i = 0; i < N; i += meta.parallelRuns) {
      const batch = await Promise.all(
        Array.from({ length: meta.parallelRuns }, () =>
          verify({ target, probe: target, rounds: 6, minOverlapped: 3 }, 'custom'),
        ),
      )
      for (const run of batch) {
        result[['noDuplicate', 'detected', 'inconclusive'][run.exitCode]]++
        if (handler === 'stale' && run.exitCode === 0) result.falseAssurance++
        if (handler !== 'stale' && run.exitCode === 1) result.falsePositives++
        result.concurrentHits += Number(run.rows[2].failed > 0)
        result.retryHits += Number(run.rows[3].failed > 0)
        for (const r of run.rows.slice(2)) {
          result.naRounds += r.na
          if (handler === 'stale') result.staleNoDuplicateRounds += r.noDuplicate
        }
      }
      counts.clear()
      audit.clear()
    }
    result.rate = ((100 * result.detected) / N).toFixed(1) + '%'
    return result
  } finally {
    server.close()
    server.closeAllConnections()
  }
}
console.log(JSON.stringify(meta))
const cells = [0, 1, 3, 10, 30]
  .flatMap((ms) => ['correct', 'stale'].map((k) => [k, ms]))
  .concat([
    ['lagging', 5],
    ['audit', 5],
  ])
for (const [i, [k, ms]] of cells.entries()) {
  const row = await cell(k, ms)
  if (!i) console.log(Object.keys(row).join('\t'))
  console.log(Object.values(row).join('\t'))
  if (row.falsePositives) process.exitCode = 1
}
