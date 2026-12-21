#!/usr/bin/env node
import { sqliteCounter, commandCounter } from './src/probes.js'
import { search } from './src/search.js'
import { parseArgs } from 'node:util'
import { readFileSync, writeFileSync } from 'node:fs'
import { localUrl, outgoing } from './src/wire.js'
import { verify } from './src/verify.js'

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
    'sqlite', 'table', 'column', 'probe-command', 'probe-input', 'settle-ms', 'schedules',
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
      help: { type: 'boolean', short: 'h' },
      init: { type: 'boolean' },
      summary: { type: 'boolean' },
      annotations: { type: 'boolean' },
    },
  })
  if (v.help) {
    console.log(`Latchrook 5 · Webhook race testing
  latchrook [verify] TARGET [COUNT_URL] [--rounds auto|1..60]
  latchrook search TARGET [COUNT_URL] [--schedules 1..60] [--seed N]
  latchrook replay-run ID TARGET [COUNT_URL]
Use --target URL repeatedly instead of TARGET to exercise multiple local instances.
Choose --probe URL, --sqlite PATH [--table orders --column event], or
--probe-command PATH (trusted local Node script, receives event ID as argv[2]).
--probe-input FILE grants that helper read access to a local file (argv[3]).
--settle-ms 1..2000 (30 by default), --concurrency 2..50, --delay 0..50
--min-overlapped N, --allow-relay-only, --require-receiver-timing
--config PATH, --init, --body-file PATH, --preset none|stripe|standard
--offset MS (verify only), --header Name:value, --annotations, --junit PATH
--summary prints readable results instead of JSON
Search sends extra requests to reduce failures. Use disposable local data.
0 no duplicate observed · 1 duplicate or confirmed loss · 2 inconclusive/error`)
    return
  }
  const mode = ['search','replay-run','verify'].includes(positionals[0]) ? positionals.shift() : 'verify'
  const replayId = mode === 'replay-run' ? positionals.shift() : undefined
  if (mode === 'replay-run' && !replayId) usage('Provide a saved failure ID.')
  if (mode !== 'verify' && (v.rounds || v.offset)) usage('Search uses --schedules and --delay.')
  if (mode !== 'search' && v.schedules) usage('--schedules requires search.')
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
  const requested = mode === 'verify' ? (v.rounds ?? file.rounds ?? 'auto') : 'auto'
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
  const sqlite = v.sqlite ?? file.sqlite
  const helper = v['probe-command']
  if (v['probe-input'] && !helper) usage('--probe-input requires --probe-command.')
  if ([probe, sqlite, helper].filter(Boolean).length > 1) usage('Select a single probe.')
  if (!sqlite && (v.table || v.column)) usage('Table and column require --sqlite.')
  if (mode !== 'verify' && !probe && !sqlite && !helper) usage('Search requires a count probe.')
  const cfg = {
    settleMs: integer('settle-ms', 1, 2000, 30),
    probeKind: sqlite ? 'sqlite' : helper ? 'command' : probe ? 'http' : 'none',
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
    delay: integer('delay', 0, 50, mode === 'search' ? 8 : 0),
    concurrency: integer('concurrency', 2, 50),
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
  let counter, report
  try {
    if (sqlite) {
      counter = sqliteCounter(sqlite, v.table ?? file.table, v.column ?? file.column)
      cfg.counter = counter.read
    } else if (helper) cfg.counter = commandCounter(helper, 1500, v['probe-input'])
  } catch { usage('Cannot open the local probe. Check file and column names.') }
  try {
    report = mode === 'verify' ? await verify(cfg, 'custom')
      : await search(cfg, integer('schedules', 1, 60, 10), replayId)
  } finally { counter?.close() }
  if (!v.summary && report.summary) console.error(report.summary + ' · run ' + report.run)
  if (v.junit)
    try {
      writeFileSync(v.junit, junit(report), { flag: 'wx' })
    } catch {
      usage('Cannot create --junit report. Choose a writable, unused path.')
    }
  const relayOnly = (r) => r.receiverTimedRounds < r.roundsUsed && (mode !== 'verify' || report.rows.indexOf(r) >= 2)
  if (report.stopReason === 'missing-receiver-timing')
    console.error(
      'Latchrook: receiver timing required. See README.md → Adding timing to a probe for the windows snippet. Stopped at the first race trial without usable timing.',
    )
  else if (report.requireReceiverTiming && report.rows.some(relayOnly))
    console.error('Latchrook: receiver timing missing. Counts can expose duplicates but cannot verify a race.')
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
  if (v.summary) {
    console.log('Latchrook · exit ' + report.exitCode + ' · run ' + report.run)
    for (const row of report.rows) console.log(row.name + ' · ' + row.label + ' · rounds ' + row.roundsUsed)
    for (const row of report.rows) {
      const issues = new Set(row.trials.map(t => t.probeError).filter(Boolean))
      for (const issue of issues) console.log(row.name + ' · probe ' + issue)
    }
    for (const d of report.reductions ?? [])
      console.log((d.accepted ? 'Kept ' : 'Rejected ') + d.candidate.order.length + ' requests · ' + d.reason)
    if (report.reduced) console.log('Batch size ' + report.original.order.length + ' → ' + report.reduced.order.length)
    if (mode !== 'verify') console.log('Delivery attempts ' + report.deliveryAttempts +
      ' · search or replay ' + report.trialRequests + ' · reduction ' + report.reductionRequests +
      ' across ' + report.reductionTrials + ' trials')
  } else console.log(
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
