import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fixture } from './adaptive.js'
const execute = promisify(execFile)
console.log('parallel\tN\texit0\texit1\texit2\tmaxTotalRounds\tmissingTimingStops')
await fixture(
  'stale-latent',
  async ({ targets, probe }) => {
    for (const parallel of [1, 4]) {
      const codes = [0, 0, 0]
      let maximum = 0,
        stops = 0
      for (let i = 0; i < 100; i += parallel) {
        await Promise.all(
          Array.from({ length: parallel }, async () => {
            const result = await execute(process.execPath, ['cli.js', ...targets, probe], {
              maxBuffer: 16 * 1024 * 1024,
            }).catch((e) => e)
            const report = JSON.parse(result.stdout)
            if ((result.code ?? 0) !== report.exitCode) throw Error('Unexpected CLI exit')
            codes[report.exitCode]++
            maximum = Math.max(
              maximum,
              report.roundsUsed.reduce((a, b) => a + b, 0),
            )
            if (
              report.stopReason === 'missing-receiver-timing' &&
              result.stderr.includes('Adding timing to a probe')
            )
              stops++
          }),
        )
      }
      console.log([parallel, 100, ...codes, maximum, stops].join('\t'))
      if (stops !== 100 || codes[2] !== 100 || maximum >= 5) process.exitCode = 1
    }
  },
  true,
)
