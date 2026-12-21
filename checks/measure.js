import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { cpus, platform, arch } from 'node:os'
import { verify } from '../src/verify.js'

async function cell([handler, ms, parallelRuns, N = 100, relayOnly = false]) {
  const child = spawn(
    process.execPath,
    ['examples/receiver.js', handler, ...(relayOnly ? ['--relay-only'] : [])],
    { env: { ...process.env, PORT: '0', FIXTURE_MS: String(ms) }, stdio: ['ignore', 'pipe', 'inherit'] },
  )
  try {
    const url = String((await once(child.stdout, 'data'))[0]).trim()
    const result = {
      handler,
      ms,
      parallelRuns,
      N,
      evidence: relayOnly ? 'relay' : 'receiver',
      detected: 0,
      noDuplicate: 0,
      inconclusive: 0,
      falseAssurance: 0,
      falsePositives: 0,
      concurrentHits: 0,
      retryHits: 0,
      naRounds: 0,
      unknownRounds: 0,
      staleNoDuplicateRounds: 0,
      raceRounds: 0,
      relayOverlapRounds: 0,
      receiverTimedRounds: 0,
      receiverOverlapRounds: 0,
      overstatedRounds: 0,
      retryExactlyThree: 0,
    }
    const stale = handler.startsWith('stale')
    for (let i = 0; i < N; i += parallelRuns) {
      const batch = await Promise.all(
        Array.from({ length: Math.min(N - i, parallelRuns) }, () =>
          verify({ target: url + '/orders', probe: url + '/count', rounds: 6, minOverlapped: 3 }, 'custom'),
        ),
      )
      for (const run of batch) {
        result[['noDuplicate', 'detected', 'inconclusive'][run.exitCode]]++
        if (stale && run.exitCode === 0) result.falseAssurance++
        if (!stale && run.exitCode === 1) result.falsePositives++
        result.concurrentHits += Number(run.rows[2].failed > 0)
        result.retryHits += Number(run.rows[3].failed > 0)
        result.retryExactlyThree += Number(run.rows[3].overlapped === 3)
        for (const r of run.rows.slice(2)) {
          result.naRounds += r.na
          result.unknownRounds += r.unknown
          if (stale) result.staleNoDuplicateRounds += r.noDuplicate
          result.raceRounds += r.trials.length
          result.relayOverlapRounds += r.relayOverlapRounds
          result.receiverTimedRounds += r.receiverTimedRounds
          result.receiverOverlapRounds += r.receiverOverlapRounds
          result.overstatedRounds += r.trials.filter(
            (t) => t.relayOverlap && t.receiverOverlap === false,
          ).length
        }
      }
    }
    if (result.receiverTimedRounds !== (relayOnly ? 0 : result.raceRounds)) result.evidence = 'unexpected'
    result.rate = ((100 * result.detected) / N).toFixed(1) + '%'
    return result
  } finally {
    if (child.kill()) await once(child, 'close')
  }
}

export async function measure(cells) {
  const workers = Number(process.env.CELL_WORKERS ?? 4)
  if (!Number.isInteger(workers) || workers < 1 || workers > 8) throw Error('Choose 1–8 cell workers')
  console.log(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      node: process.version,
      platform: platform(),
      arch: arch(),
      cpu: cpus()[0].model,
      cores: cpus().length,
      rounds: 6,
      minOverlapped: 3,
      cellWorkers: workers,
      receiver: 'child SQLite',
      quietMs: 12,
    }),
  )
  let header = true
  async function next() {
    while (cells.length) {
      const spec = cells.shift()
      const job = spawn(process.execPath, ['checks/measure.js', JSON.stringify(spec)], {
        stdio: ['ignore', 'pipe', 'inherit'],
      })
      let output = ''
      job.stdout.on('data', (buf) => (output += buf))
      const [code] = await once(job, 'close')
      if (code !== 0) throw Error('Measurement failed for ' + spec)
      const row = JSON.parse(output)
      if (header) {
        console.log(Object.keys(row).join('\t'))
        header = false
      }
      console.log(Object.values(row).join('\t'))
      if (row.falsePositives || row.evidence === 'unexpected') process.exitCode = 1
    }
  }
  await Promise.all(Array.from({ length: workers }, next))
}
if (import.meta.main && !process.argv[2]) await (await import('./adaptive.js')).study()
else if (import.meta.main) console.log(JSON.stringify(await cell(JSON.parse(process.argv[2]))))
