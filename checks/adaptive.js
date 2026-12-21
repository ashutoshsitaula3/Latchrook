import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { verify, trial } from '../src/verify.js'

export async function fixture(mode, fn, relay = false) {
  const server = spawn(process.execPath, ['examples/receiver.js', mode, ...(relay ? ['--relay-only'] : [])], {
    env: { ...process.env, PORT: '0', FIXTURE_MS: '1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  try {
    const [chunk] = await Promise.race([
      once(server.stdout, 'data'),
      once(server, 'exit').then(() => {
        throw Error('Receiver did not start')
      }),
    ])
    const urls = String(chunk).trim().split(' ')
    await fn({ targets: urls.map((u) => u + '/orders'), probe: urls[0] + '/count' })
  } finally {
    if (server.kill()) await once(server, 'close')
  }
}
async function study(onlySync = false) {
  console.log(
    JSON.stringify({
      node: process.version,
      time: new Date().toISOString(),
      minimum: 3,
      platform: process.platform,
    }),
  )
  console.log('mode\tparallel\trounds\tN\texit0\texit1\texit2\tmeanRoundsPerRace\tmeanSessionMs')
  async function runs(name, cfg, p, N) {
    const exits = [0, 0, 0]
    let rounds = 0,
      races = 0,
      ms = 0
    for (let n = 0; n < N; n += p)
      await Promise.all(
        Array.from({ length: Math.min(p, N - n) }, async () => {
          const start = performance.now()
          const run = await verify(cfg, 'custom')
          ms += performance.now() - start
          exits[run.exitCode]++
          for (const row of run.rows.slice(2)) {
            rounds += row.roundsUsed
            races++
          }
        }),
      )
    console.log(
      [name, p, cfg.rounds, N, ...exits, (rounds / races).toFixed(2), (ms / N).toFixed(2)].join('\t'),
    )
  }
  const syncStudy = () =>
    fixture('sync-two-instance', async (cfg) => {
      for (const k of [1, 2]) {
        const config = { ...cfg, targets: cfg.targets.slice(0, k), requireReceiverTiming: true }
        let duplicates = 0,
          unknown = 0
        for (let i = 0; i < 400; i++) {
          const t = await trial({ ...config, concurrency: 2 }, 'custom', 2)
          if (t.count > 1) duplicates++
          if (t.verdict === 'inconclusive') unknown++
        }
        console.log(
          '# ' +
            k +
            ' instance(s), 400 paired trials, ' +
            duplicates +
            ' duplicate trials, ' +
            unknown +
            ' inconclusive trials',
        )
        await runs('sync-' + k, { ...config, rounds: 'auto' }, 1, k === 1 ? 1 : 100)
      }
    })
  if (onlySync) return syncStudy()
  const speedStudy = () =>
    fixture('correct', async (cfg) => {
      for (const rounds of [6, 12, 30, 60, 'auto'])
        await runs(
          'correct-1ms',
          { ...cfg, rounds, requireReceiverTiming: true },
          1,
          rounds === 'auto' ? 100 : rounds === 6 ? 30 : 20,
        )
    })
  const policyStudy = () =>
    fixture(
      'stale-latent',
      async (cfg) => {
        for (const p of [1, 4]) {
          await runs('default', { ...cfg, rounds: 'auto' }, p, 100)
          await runs('opt-out', { ...cfg, rounds: 'auto', allowRelayOnly: true }, p, 100)
          await runs('relay-only', { ...cfg, rounds: 6 }, p, 100)
        }
        await runs('strict', { ...cfg, rounds: 6, requireReceiverTiming: true }, 1, 10)
      },
      true,
    )
  await Promise.all([syncStudy(), speedStudy(), policyStudy()])
}
export { study }
