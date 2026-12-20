import { spawn } from 'node:child_process'
import { once } from 'node:events'
import assert from 'node:assert/strict'
for (const [mode, expected] of [
  ['naive', 1],
  ['unique', 0],
  ['claim-first', 1],
]) {
  const server = spawn(process.execPath, ['examples/receiver.js', mode], {
    env: { ...process.env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  try {
    const base = String((await once(server.stdout, 'data'))[0]).trim()
    const cli = spawn(process.execPath, ['cli.js', base + '/orders', base + '/count', '--rounds', '6'], {
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    let output = ''
    cli.stdout.on('data', (chunk) => (output += chunk))
    const [code] = await once(cli, 'close')
    const report = JSON.parse(output)
    console.log(mode + ' | exit ' + code + ' | ' + report.rows.map((row) => row.label).join(' | '))
    assert.equal(code, expected)
    if (mode === 'claim-first') assert.equal(report.rows[0].lost, 1)
    if (mode === 'naive') assert.ok(report.rows[2].failed > 0)
  } finally {
    if (server.kill()) await once(server, 'close')
  }
}
