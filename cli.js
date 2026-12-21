import { parseArgs } from 'node:util'
import { readFileSync, writeFileSync } from 'node:fs'
import { localUrl, outgoing } from './wire.js'
import { verify } from './verify.js'

function usage(message) {
  throw Object.assign(Error(message), { public: true })
}
function endpoint(input, name) {
  try {
    return localUrl(input)
  } catch {
    usage(name + ' must be a local http://127.0.0.1 or http://localhost URL without credentials.')
  }
}
function load(path, option) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    usage('Cannot read ' + option + '. Check the file path and permissions.')
  }
}
function config(path) {
  if (!path) return {}
  let data
  try {
    data = JSON.parse(load(path, '--config'))
  } catch (e) {
    if (e.public) throw e
    usage('--config must contain valid JSON.')
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) usage('--config must be a JSON object.')
  if (data.headers && (typeof data.headers !== 'object' || Array.isArray(data.headers)))
    usage('headers must contain name and value pairs.')
  return data
}
function junit(report) {
  const cases = report.rows.map((r) => {
    const child = r.failed
      ? '<failure message="' + r.label + '"/>'
      : r.verdict === 'inconclusive'
        ? '<error message="' + r.label + '"/>'
        : ''
    return (
      '<testcase classname="Latchrook.Verify" name="' +
      r.name +
      '">' +
      child +
      '<system-out>' +
      r.label +
      '; rounds ' +
      r.roundsUsed +
      '; N/A ' +
      r.na +
      '; inconclusive ' +
      r.unknown +
      '</system-out></testcase>'
    )
  })
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="Latchrook" tests="' +
    cases.length +
    '" failures="' +
    report.rows.filter((r) => r.failed).length +
    '" errors="' +
    report.rows.filter((r) => r.verdict === 'inconclusive').length +
    '">\n' +
    cases.join('\n') +
    '\n</testsuite>\n'
  )
}
async function main() {
  const strings = [
    'config',
    'rounds',
    'seed',
    'delay',
    'concurrency',
    'offset',
    'preset',
    'secret',
    'body-file',
    'min-overlapped',
    'junit',
  ]
  const { positionals, values: v } = parseArgs({
    allowPositionals: true,
    options: {
      ...Object.fromEntries(strings.map((k) => [k, { type: 'string' }])),
      target: { type: 'string', multiple: true },
      probe: { type: 'string' },
      'allow-relay-only': { type: 'boolean' },
      'require-receiver-timing': { type: 'boolean' },
      header: { type: 'string', multiple: true },
      init: { type: 'boolean' },
      annotations: { type: 'boolean' },
    },
  })
  if (v.init) {
    const path = v.config || 'lab.private.json'
    const template = {
      target: 'http://127.0.0.1:4000/orders',
      probe: 'http://127.0.0.1:4000/count',
      rounds: 'auto',
      minOverlapped: 3,
      seed: 7,
      delay: 0,
      preset: 'none',
    }
    try {
      writeFileSync(path, JSON.stringify(template, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    } catch {
      usage('Cannot create config. Choose a writable, unused path with --config.')
    }
    console.log('Created ' + path)
    return
  }
  if (positionals.length > 2) usage('Expected a target URL and an optional count URL.')
  const file = config(v.config)
  if ((v.target && positionals.length > 1) || (v.probe && positionals.length > (v.target ? 0 : 1)))
    usage('Choose one probe URL.')
  const inputs = v.target ?? (positionals.length ? [positionals[0]] : (file.targets ?? [file.target]))
  if (!Array.isArray(inputs) || !inputs.length || inputs.length > 20) usage('Provide 1–20 local targets.')
  const targets = inputs.map((url) => endpoint(url, 'Target'))
  const probe = v.probe ?? positionals[v.target ? 0 : 1] ?? file.probe
  if (file.requireReceiverTiming !== undefined && typeof file.requireReceiverTiming !== 'boolean')
    usage('requireReceiverTiming must be boolean.')
  if (v['allow-relay-only'] && (v['require-receiver-timing'] || file.requireReceiverTiming))
    usage('Cannot combine --allow-relay-only with required receiver timing.')
  const requested = v.rounds ?? file.rounds ?? 'auto'
  const headers = { ...file.headers }
  for (const pair of v.header || []) {
    const split = pair.indexOf(':')
    if (split < 1) usage('--header expects Name: value.')
    headers[pair.slice(0, split).trim()] = pair.slice(split + 1).trim()
  }
  function integer(k, min, max, fallback) {
    const value = v[k] ?? file[k] ?? fallback
    if (value === undefined) return
    const n = Number(value)
    if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(n) || n < min || n > max)
      usage('--' + k + ' must be an integer from ' + min + ' to ' + max + '.')
    return n
  }
  const path = v['body-file'] || file.bodyFile
  const template = path ? load(path, '--body-file') : file.template
  if (
    template !== undefined &&
    (typeof template !== 'string' || template.length > 16384 || !template.includes('{{event_id}}'))
  )
    usage('Body template must include {{event_id}} and fit within 16,384 characters.')
  const cfg = {
    allowRelayOnly: !!v['allow-relay-only'],
    target: targets[0],
    targets,
    requireReceiverTiming: v['require-receiver-timing'] ?? file.requireReceiverTiming ?? false,
    probe: probe && endpoint(probe, 'Probe'),
    headers,
    template,
    rounds: requested === 'auto' ? 'auto' : integer('rounds', 1, 60, 6),
    minOverlapped: integer(
      'min-overlapped',
      1,
      60,
      file.minOverlapped ?? Math.min(3, requested === 'auto' ? 60 : Number(requested)),
    ),
    seed: integer('seed', 0, 4294967295, 7),
    delay: integer('delay', 0, 50, 0),
    concurrency: integer('concurrency', 2, 20),
    offset: integer('offset', 0, 1000),
    preset: v.preset || file.preset,
    signingKey: v.secret || process.env.LATCHROOK_SIGNING_SECRET || process.env.REPLAY_SIGNING_SECRET || file.secret,
  }
  if (
    cfg.minOverlapped > cfg.rounds &&
    (v['min-overlapped'] !== undefined || file.minOverlapped !== undefined)
  )
    usage('--min-overlapped cannot exceed --rounds.')
  try {
    outgoing(cfg, 'test', '{}')
  } catch (e) {
    usage(
      e.message.startsWith('Invalid or reserved')
        ? 'Invalid or reserved --header.'
        : 'Check --preset and the disposable signing secret. Use none, stripe or standard.',
    )
  }
  const report = await verify(cfg, 'custom')
  if (v.junit)
    try {
      writeFileSync(v.junit, junit(report), { flag: 'wx' })
    } catch {
      usage('Cannot create --junit report. Choose a writable, unused path.')
    }
  const relayOnly = (r) => r.receiverTimedRounds < r.roundsUsed && report.rows.indexOf(r) >= 2
  if (report.stopReason === 'missing-receiver-timing')
    console.error(
      'Latchrook: receiver timing required. See README.md → Adding timing to a probe for the windows snippet. Stopped at the first race trial without usable timing.',
    )
  else if (report.rows.some(relayOnly))
    console.error(
      'Latchrook: relay overlap only for some race attempts. Receiver concurrency is unverified. Use --require-receiver-timing for a strict gate.',
    )
  if (v.annotations)
    for (const row of report.rows)
      console.error(
        '::' +
          (row.verdict === 'pass' ? (relayOnly(row) ? 'warning' : 'notice') : 'error') +
          ' title=Latchrook ' +
          row.name +
          '::' +
          row.label,
      )
  console.log(
    JSON.stringify(report, (k, v) => (k === 'verdict' && v === 'pass' ? 'no duplicate observed' : v), 2),
  )
  process.exitCode = report.exitCode
}
main().catch((error) => {
  const message = error.public
    ? error.message
    : error.code?.startsWith('ERR_PARSE_ARGS')
      ? 'Invalid CLI options. Check option names and required values in README.md.'
      : 'Verify could not complete the local relay run.'
  console.error(JSON.stringify({ error: message }))
  process.exitCode = 2
})
