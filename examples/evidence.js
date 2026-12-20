// Run each case through the actual CLI. Exit 2 is expected for an unexercised race.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import assert from 'node:assert/strict'

for (const [mode, relayOnly, expected] of [
  ['stale-latent', true, [0, 2]],
  ['stale-latent', false, [2]],
  ['stale-barrier', false, [1]],
  ['correct-barrier', false, [0]],
]) {
  const server = spawn(
    process.execPath,
    ['examples/receiver.js', mode, ...(relayOnly ? ['--relay-only'] : [])],
    { env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'] },
  )
  try {
    const base = String((await once(server.stdout, 'data'))[0]).trim()
    const cli = spawn(process.execPath, ['cli.js', base + '/orders', base + '/count', '--rounds', '6'], {
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    let output = ''
    cli.stdout.on('data', (chunk) => (output += chunk))
    const [code] = await once(cli, 'close')
    const report = JSON.parse(output)
    console.log('\n' + mode + ' · exit ' + code)
    for (const row of report.rows.slice(2)) {
      const measured = row.receiverTimedRounds
        ? row.receiverOverlapRounds + '/' + row.receiverTimedRounds
        : 'unavailable'
      console.log('  ' + row.name + ' · ' + row.label)
      console.log(
        '  Relay ' +
          row.relayOverlapRounds +
          '/' +
          report.rounds +
          ' · Receiver ' +
          measured +
          ' · N/A ' +
          row.na,
      )
      assert.equal(row.evidence, relayOnly ? 'relay' : 'receiver')
    }
    assert.ok(expected.includes(code), mode + ' returned ' + code)
  } finally {
    if (server.kill()) await once(server, 'close')
  }
}
