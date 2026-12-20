import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fixture } from '../checks/adaptive.js'
import assert from 'node:assert/strict'
const recordings = []
const log = process.argv.includes('--json') ? () => {} : console.log
async function gate(name, { targets, probe }, flags = []) {
  const args = [
    'cli.js',
    ...targets.flatMap((t) => ['--target', t]),
    '--probe',
    probe,
    '--annotations',
    ...flags,
  ]
  const proc = spawn(process.execPath, args)
  let output = '',
    err = ''
  proc.stdout.on('data', (chunk) => (output += chunk))
  proc.stderr.on('data', (chunk) => (err += chunk))
  const [exit] = await once(proc, 'close')
  if (!output) throw Error(err)
  const report = JSON.parse(output)
  log(name + ' · exit ' + exit)
  for (const row of report.rows.slice(2))
    log('  ' + row.name + ' · ' + row.roundsUsed + ' rounds · ' + row.label)
  if (err.includes('::warning')) log('  ' + err.split('\n').find((l) => l.includes('::warning')))
  recordings.push({
    name,
    exit,
    strict: report.requireReceiverTiming,
    rounds: report.rounds,
    targets: report.targetCount,
    rows: report.rows
      .slice(2)
      .map((r) => ({
        name: r.name,
        label: r.label,
        used: r.roundsUsed,
        na: r.na,
        clear: r.noDuplicate,
        failed: r.failed,
        unknown: r.unknown,
      })),
  })
  return { exit, report, err }
}
const strict = ['--require-receiver-timing']
await fixture(
  'unique',
  async (cfg) => {
    const a = await gate('Count only', cfg, ['--rounds', '6'])
    assert.equal(a.exit, 0)
    assert.match(a.err, /::warning/)
    const b = await gate('Count only with strict timing', cfg, [...strict, '--rounds', '6'])
    assert.equal(b.exit, 2)
  },
  true,
)
await fixture('correct', (cfg) => gate('1 ms receiver', cfg, strict))
await fixture('sync-two-instance', async (cfg) => {
  await gate('One process', { ...cfg, targets: cfg.targets.slice(0, 1) }, strict)
  await gate('Two processes', cfg, strict)
})

if (process.argv.includes('--json')) console.log(JSON.stringify(recordings))
