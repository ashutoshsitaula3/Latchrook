import { summarize } from './trace.js'
const $ = (s) => document.querySelector(s)
const modal = $('#modal')
const snapshot = JSON.parse($('#snapshot')?.textContent || 'null')
const apiOrigin = snapshot ? 'http://127.0.0.1:3000' : location.origin
if (snapshot) {
  document.body.classList.add('recorded')
  $('#intro .eyebrow').textContent = 'RECORDED DEMO'
  $('#intro p').textContent = 'Inspect the lost response or explore a recorded stress test.'
  $('[data-action=demo]').textContent = 'View retry'
  $('[data-action=burst]').textContent = 'View test'
  $('#copies').value = '100'
}
const esc = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const labels = {
  healthy: 'Normal checkout',
  lost: 'Lost response',
  flaky: 'Temporary outage',
  offline: 'Persistent outage',
  reject: 'Rejected order',
  custom: 'Local endpoint',
}
const help = {
  healthy: 'The shop saves the order and returns HTTP 201.',
  lost: 'The relay drops the first reply after the shop saves the order. The next delivery should be recognized as a duplicate.',
  flaky: 'The shop returns HTTP 503 once, then recovers.',
  offline:
    'All deliveries return HTTP 503. After retries stop, choose Retry with shop online to restore service for one job.',
  reject: 'The shop returns HTTP 422. Latchrook stops immediately because the request is invalid.',
  custom:
    'Send the event to the local endpoint configured at startup. Use test data only. The built-in shop will not receive this order.',
}
const statusNames = { queued: 'Queued', sending: 'Sending', dead: 'Dead letter', delivered: 'Delivered' }
const pill = (state) => '<span class="pill ' + state + '">' + statusNames[state] + '</span>'
const date = (t) =>
  new Date(t).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  })
const paths = [
  'M4 6h16M4 12h16M4 18h16',
  'M4 12l5 5L20 6',
  'M12 3L2 21h20zM12 10v4m0 3v.2',
  'M12 2l9 4v6q0 6-9 10-9-4-9-10V6zM8 12l3 3 5-6',
]
let state,
  selected,
  tab,
  timer,
  loading = false
async function api(route, data) {
  if (snapshot) {
    if (route === 'overview') return snapshot.overview
    if (route.startsWith('event?id=')) return snapshot.traces[route.split('=')[1]]
    if (route === 'demo') return { id: snapshot.demo }
    if (route === 'burst') return { id: snapshot.runs[data.copies] }
    throw Error('Start the Node app to send live requests.')
  }
  const response = await fetch(
    '/api/' + route,
    data
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }
      : {},
  )
  const json = await response.json()
  if (!response.ok) throw Error(json.error)
  return json
}
function message(text) {
  if (modal.open && $('#problem')) return ($('#problem').textContent = text)
  $('#toast').textContent = text
  $('#toast').hidden = false
  clearTimeout(timer)
  timer = setTimeout(() => ($('#toast').hidden = true), 3200)
}
function navigate() {
  tab = ['orders', 'guide', 'deliveries'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'verify'
  modal.close()
  for (const a of document.querySelectorAll('nav a')) {
    const current = a.hash === '#' + tab
    a.classList.toggle('selected', current)
    if (current) a.setAttribute('aria-current','page')
    else a.removeAttribute('aria-current')
  }
  const [title, desc] = {
    deliveries: ['Reference sender', 'Inspect webhook attempts, resend events and trace failures.'],
    orders: ['Orders', 'One row per order saved by the built-in shop.'],
    verify: ['Webhook race testing', 'Can concurrent deliveries turn one event into multiple orders?'],
    guide: ['API guide', 'Send test orders from your terminal or another local application.'],
  }[tab]
  $('#heading').innerHTML =
    '<div><h1>' +
    title +
    '</h1><p>' +
    (snapshot && tab === 'deliveries'
      ? 'Explore recorded HTTP attempts, order receipts and test results.'
      : desc) +
    '</p></div><button class="primary" data-action="new"><span>+</span> Send event</button>'
  $('#intro').hidden = tab !== 'deliveries'
  $('#metrics').hidden = tab !== 'deliveries'
  $('#panel').hidden = ['guide', 'verify'].includes(tab)
  $('#verifyLab').hidden = tab !== 'verify'
  if (tab === 'verify') $('[data-action=new]').hidden = true
  $('#guide').hidden = tab !== 'guide'
  $('#filter').hidden = tab !== 'deliveries'
  $('#search').value = $('#filter').value = ''
  if (state) render()
}
$('#guide').innerHTML = `<h2>Reproduce a duplicate order</h2>
<p>From the source directory with Node.js 24, run the experiment below. It starts two temporary shops, compares their saved orders and removes the demo databases when finished.</p>
<pre>npm run demo</pre>
<h3>Send a checkout event</h3>
<p>Run this command while Latchrook is open. Sending it twice creates two distinct events with the same order ID. The shop keeps one order.</p>
<pre>curl -X POST ${apiOrigin}/api/events -H 'Content-Type: application/json' -d '{"mode":"healthy","data":{"order_id":"ORD-42","item":"Notebook","quantity":2}}'</pre>
<h3>Inspect and resend</h3>
<p>Use the ID returned by the first command. Each manual resend starts a separate job and preserves the original event ID. A scheduled retry can still run.</p>
<pre>curl '${apiOrigin}/api/event?id=EVENT_ID'

curl -X POST ${apiOrigin}/api/resend -H 'Content-Type: application/json' -d '{"id":"EVENT_ID"}'</pre>
<h3>Stress test</h3><p>Queue 10, 25, 50 or 100 copies of one event. Two workers share six delivery slots. The first response is dropped after the shop saves the order. For 25 jobs the expected result is 26 attempts, 25 duplicates and one order. The p95 time is the duration at or above 95% of completed attempts, including failures. It excludes waiting between retries.</p>
<pre>curl -X POST ${apiOrigin}/api/burst -H 'Content-Type: application/json' -d '{"copies":25}'</pre>
<h3>Verify a local receiver</h3>
<p>From the project directory use two loopback endpoints you control. This sends synthetic test orders. The optional count probe gets an event_id query parameter and returns a JSON count. Matching HTTP statuses alone cannot establish that the receiver wrote one order.</p>
<pre>npm run verify -- http://127.0.0.1:4000/orders http://127.0.0.1:4000/count --rounds auto</pre>
<h3>Find duplicates without a count endpoint</h3><p>Start the disposable example with <code>node examples/shop.js</code>. In a second terminal, run this command from the same folder. It sends real test events and opens the database read-only.</p><pre>node cli.js search http://127.0.0.1:4000/orders --sqlite demo.sqlite --summary</pre><p>A duplicate returns exit 1. An uninstrumented receiver without a duplicate returns exit 2. Saved plans omit credentials and endpoint URLs.</p>
<p>For signing presets, payload templates and exact CLI options, see docs/cli.md. The live app stores reports locally. Use Verify to compare saved runs.</p>
<h3>Failure scenarios</h3>${Object.keys(labels)
  .map((k) => '<p><code>' + k + '</code> · ' + help[k] + '</p>')
  .join('')}
<h3>Use your own receiver</h3><p>Restart Latchrook with a local address and select Local endpoint when sending an event. Your server receives a JSON body with id, type and data, plus an Idempotency-Key header. Return a 2xx response to acknowledge delivery. Your receiver is responsible for deduplication.</p>
<pre>WEBHOOK_URL=http://127.0.0.1:4000/orders npm start</pre>
<h3>Reading the dashboard</h3><p>Metrics count all jobs and duplicate receipts since setup. Active jobs take priority in each row. Once all jobs finish, the row shows the newest job’s outcome. Attempts count all jobs. The dashboard lists the latest 500 events and 500 orders. All times are local.</p>`
function render() {
  $('#targetBox').hidden = snapshot || !state.custom
  if (tab === 'guide' || tab === 'verify') return
  const counts = Object.fromEntries(state.counts.map((c) => [c.state, c.n]))
  const metrics = [
    ['Total jobs', state.counts.reduce((s, c) => s + c.n, 0)],
    ['Delivered', counts.delivered || 0],
    ['Dead letters', counts.dead || 0],
    ['Duplicates blocked', state.stats.duplicates],
  ]
  $('#metrics').innerHTML = metrics
    .map(
      ([title, n], i) =>
        `<div class="metric">${title}<strong>${n}</strong><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="${paths[i]}"/></svg></div>`,
    )
    .join('')
  const orders = tab === 'orders'
  const query = $('#search').value.toLowerCase()
  const list = (orders ? state.orders : state.events).filter(
    (row) =>
      (orders || !$('#filter').value || row.state === $('#filter').value) &&
      (row.payload + (row.id || row.event)).toLowerCase().includes(query),
  )
  const heads = orders
    ? ['Order', 'Item', 'Quantity', 'Saved']
    : ['Order', 'Scenario', 'Status', 'Attempts', 'Created']
  const optional = (i) => (i === heads.length - 1 || (!orders && i === 1) ? ' class="optional"' : '')
  let html =
    '<div class="scroller"><table><thead><tr>' +
    heads.map((h, i) => '<th' + optional(i) + '>' + h + '</th>').join('') +
    '</tr></thead><tbody>'
  for (const row of list) {
    const data = JSON.parse(row.payload)
    const cells = [
      row.archived
        ? esc(data.order_id) + ' (archived)'
        : '<button class="link">' + esc(data.order_id) + '</button>',
    ]
    if (orders) cells.push(esc(data.item), data.quantity, date(row.saved))
    else
      cells.push(
        row.burst ? 'Stress test' : labels[row.mode],
        pill(row.state),
        row.attempts,
        date(row.created),
      )
    html +=
      (row.archived ? '<tr>' : '<tr data-id="' + (row.id || row.event) + '">') +
      cells.map((v, i) => '<td' + optional(i) + '>' + v + '</td>').join('') +
      '</tr>'
  }
  html += '</tbody></table></div>'
  if (!list.length)
    html =
      '<div class="empty"><b>' +
      (query || $('#filter').value ? 'No matches' : orders ? 'No orders saved yet' : 'No events yet') +
      '</b><p>' +
      (query || $('#filter').value
        ? 'Try a different search or filter.'
        : orders
          ? 'Send a successful checkout to see it here.'
          : 'Run the demo or send your first event.') +
      '</p></div>'
  if ($('#table').lastHtml !== html) {
    $('#table').innerHTML = html
    $('#table').lastHtml = html
  }
}
function showNew() {
  selected = null
  $('#content').innerHTML = `<h2 id="dialogTitle">Send event</h2><p>order.created</p>
  <form><label>Scenario<select name="mode" id="mode">${[...state.modes, ...(state.custom ? ['custom'] : [])].map((k) => '<option value="' + k + '">' + labels[k] + '</option>').join('')}</select></label>
  <div class="note" id="hint">${help.lost}</div>
  <label>Order ID<input name="order" required maxlength="48" pattern="[a-zA-Z0-9_\\-]+" value="ORD-${crypto.randomUUID().slice(0, 8)}"></label>
  <label>Item<input name="item" required maxlength="80" value="Studio headphones"></label>
  <label>Quantity<input name="quantity" required type="number" min="1" max="999" value="1"></label>
  <button class="primary">Send event →</button><p id="problem" role="alert"></p></form>`
  $('#mode').onchange = () => ($('#hint').textContent = help[$('#mode').value])
  modal.showModal()
  $('form').onsubmit = async (e) => {
    e.preventDefault()
    const fields = new FormData(e.target)
    e.submitter.disabled = true
    try {
      const result = await api('events', {
        mode: fields.get('mode'),
        data: {
          order_id: fields.get('order'),
          item: fields.get('item'),
          quantity: Number(fields.get('quantity')),
        },
      })
      await inspect(result.id)
    } catch (err) {
      message(err.message)
    } finally {
      e.submitter.disabled = false
    }
  }
}
async function inspect(id) {
  selected = id
  $('#content').innerHTML = '<div id="detail"></div>'
  if (!modal.open) modal.showModal()
  modal.scrollTop = 0
  await updateDetail()
}
let revision = 0
async function updateDetail() {
  const id = selected,
    request = ++revision
  const trace = await api('event?id=' + encodeURIComponent(id))
  if (id !== selected || request !== revision) return
  const { event, jobs, attempts, receipts } = trace
  const stats = summarize(trace)
  const data = JSON.parse(event.payload)
  const matches = new Map(receipts.map((r) => [r.attempt, r.outcome]))
  if (!$('#history')) {
    $('#detail').innerHTML = `<div class="eyebrow">${stats.burst ? 'Stress test' : labels[event.mode]}</div>
      <h2 id="dialogTitle">${esc(data.order_id)}</h2><p class="mono">${esc(id)}</p>
      <div id="diagnosis" aria-live="polite"></div>
      <div class="actions"><button class="primary" data-action="resend">↻ Resend event</button>
      <button hidden data-action="recover">Retry with shop online</button>
      <button id="export">Export JSON</button></div>
      <p id="problem" role="status"></p>
      <div id="history"></div>
      <details><summary>Request body</summary><pre>${esc(JSON.stringify({ id, type: 'order.created', data }, null, 2))}</pre></details>
      <details><summary>Delivery jobs</summary><div id="jobs"></div></details>
      <details id="shop"><summary>Shop receipts</summary><div id="receipts"></div></details>`
  }
  $('#export').onclick = () => {
    const blob = new Blob(
      [JSON.stringify({ exportedAt: new Date().toISOString(), summary: stats, ...trace }, null, 2)],
      { type: 'application/json' },
    )
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = id + '.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  const due = jobs.filter((j) => j.state === 'queued' && j.tries).map((j) => j.due)
  const metrics = [
    ['Attempts', attempts.length],
    ['Failures', stats.failed],
    ['Ignored', event.mode === 'custom' ? '—' : stats.duplicates],
    ['p95 time', stats.p95 === null ? '—' : stats.p95 + ' ms'],
  ]
  $('#diagnosis').innerHTML =
    `<div class="note ${stats.tone}"><b>${stats.title}</b><div>${stats.description}</div>
    ${stats.burst ? '<progress max="' + jobs.length + '" value="' + stats.completed + '"></progress>' : ''}
    ${due.length ? '<div class="next" data-due="' + Math.min(...due) + '"></div>' : ''}</div>
    <div class="numbers">${metrics.map(([title, n]) => '<div><small>' + title + '</small><strong>' + n + '</strong></div>').join('')}</div>`
  countdown()
  $('[data-action=recover]').hidden =
    event.mode !== 'offline' || !jobs.some((j) => j.state === 'dead') || stats.pending > 0
  $('#jobs').innerHTML = jobs
    .map(
      (j) =>
        `<div class="between entry"><div>Job #${j.id} · ${j.kind}<small>${j.tries} of ${state.limit} attempts</small></div>${pill(j.state)}</div>`,
    )
    .join('')
  const rows = attempts
    .slice()
    .reverse()
    .map((a) => {
      const outcome = matches.get(a.id)
      const ok = a.status >= 200 && a.status < 300
      return `<div class="entry trace ${a.ended ? (ok ? 'ok' : 'error') : ''}"><div><b>${a.status ? 'HTTP ' + a.status : esc(a.result || 'Sending…')}</b>
      <small>#${a.job} · Try ${a.number} · ${date(a.started)}${a.ended ? ' · ' + (a.ended - a.started) + ' ms' : ''}</small></div>
      <span>${esc(outcome || (event.mode === 'custom' ? a.result || 'Pending' : 'No linked receipt'))}</span></div>`
    })
  $('#history').innerHTML =
    '<div class="between"><h3>Attempt history</h3><small>' +
    (event.mode === 'custom' ? 'Response' : 'Shop result') +
    '</small></div><div class="traceList">' +
    (rows.join('') || '<p>Waiting for worker…</p>') +
    '</div>'
  $('#shop').hidden = event.mode === 'custom'
  $('#receipts').innerHTML =
    receipts
      .map((r) => '<div class="entry">' + esc(r.outcome) + '<small>' + date(r.received) + '</small></div>')
      .join('') || '<p>None received</p>'
}
function countdown() {
  const el = $('.next')
  if (el) {
    const seconds = Math.ceil((Number(el.dataset.due) - Date.now()) / 1000)
    el.textContent = seconds > 0 ? 'Next retry in ' + seconds + 's' : 'Retry queued…'
  }
}
setInterval(countdown, 500)
async function refresh() {
  if (loading) {
    dirty = true
    return
  }
  loading = true
  try {
    state = await api('overview')
    render()
    if (selected) await updateDetail()
    $('#live').textContent = snapshot ? 'Offline preview' : 'Live'
    $('#live').className = snapshot ? 'preview' : 'online'
  } catch {
    $('#live').textContent = 'Disconnected'
    $('#live').className = ''
  } finally {
    loading = false
    if (dirty) {
      dirty = false
      void refresh()
    }
  }
}
modal.onclose = () => {
  if (!modal.open) selected = null
}
document.addEventListener('click', async (e) => {
  const button = e.target.closest('[data-action]')
  const row = e.target.closest('[data-id]')
  try {
    if (row) return await inspect(row.dataset.id)
    if (!button) return
    const action = button.dataset.action
    if (action === 'close') return modal.close()
    if (!state) return message('Waiting for server')
    if (action === 'new') return showNew()
    button.disabled = true
    if (action === 'burst') {
      const result = await api('burst', { copies: Number($('#copies').value) })
      $('#filter').value = $('#search').value = ''
      await inspect(result.id)
    }
    if (action === 'demo') {
      const result = await api('demo', {})
      $('#filter').value = $('#search').value = ''
      await inspect(result.id)
    }
    if (action === 'resend' || action === 'recover') {
      const result = await api(action, { id: selected })
      if ($('#problem')) $('#problem').textContent = 'Queued job #' + result.job
      if (selected) await updateDetail()
    }
    await refresh()
  } catch (err) {
    message(err.message)
  } finally {
    if (button) button.disabled = false
  }
})
$('#search').oninput = $('#filter').onchange = () => {
  if (state) render()
}
const names = {
  atomic: 'Check at write',
  racy: 'Stale read',
  shared: 'Two processes',
  custom: 'Local receiver',
}
let reports = [],
  chosen = 2,
  receiverIndex = 1,
  round = 0
function chart(trial) {
  const duration = Math.max(1, ...trial.attempts.map((a) => Math.max(a.end || 0, a.finished)))
  return trial.attempts
    .map((a, i) => {
      const bars = [
        [a.start, a.finished, '#6846de'],
        [a.arrived, a.forwarded, '#ec9237'],
        [a.forwarded, a.end, '#109c83'],
      ]
      return `<div class="lane"><b>Request ${i + 1}</b>
   <svg viewBox="0 0 300 36" role="img" aria-label="Request ${i + 1}, start ${a.start} ms, response ${a.end ?? 'missing'} ms">
   ${bars.map(([start, end, color], k) => (start == null || end == null ? '' : `<rect y="${k * 12 + 1}" height="9" rx="3" x="${(start * 298) / duration}" width="${Math.max(2, ((end - start) * 298) / duration)}" fill="${color}"/>`)).join('')}</svg>
   <small>${((a.end ?? a.finished) - a.start).toFixed(1)} ms</small></div>`
    })
    .join('')
}
function receiverChart(row, summary) {
  if (row.receiverOverlap == null)
    return '<p class="timingNote">Receiver timing unavailable. Only the relay measured the requests in flight.</p>'
  const windows = row.windows
  const start = Math.min(...windows.map((w) => w[0]))
  const span = Math.max(...windows.map((w) => w[1])) - start
  const bars = windows
    .map(([a, b], i) => {
      const x = span ? (100 * (a - start)) / span : 0
      const width = span ? (100 * (b - a)) / span : 0
      return `<div class="windowLine"><small>#${i + 1}</small><svg aria-hidden="true" width="100%" height="7"><rect x="${x}%" width="${width}%" height="7" rx="3" fill="#8062ec"/></svg><small>${(b - a).toFixed(2)} ms</small></div>`
    })
    .join('')
  return `<section class="timingNote"><b>Receiver windows · ${row.receiverOverlap ? 'overlap' : 'no overlap'}</b>
 <p>${summary.receiverOverlapRounds} of ${summary.receiverTimedRounds} timed rounds overlapped inside the receiver. The relay saw overlap in ${summary.relayOverlapRounds} of ${summary.trials.length} rounds.</p>
 <details><summary>Read-to-write intervals (${windows.length})</summary>
 <p>Receiver clock, in reporting order. Each bar shows one handler’s interval.</p>${bars}</details></section>`
}
function raceSummary() {
  const panel = $('#raceSummary')
  panel.hidden = reports.length !== 3 || reports[1].kind !== 'racy'
  if (panel.hidden) return
  const selected = chosen === 2 ? round : 0
  const stale = reports[1].rows[2].trials[selected]
  const atomic = reports[0].rows[2].trials[selected]
  const card = (sample, k, title, explanation) => {
    const total = sample.attempts.length
    const count = sample.count
    const ink = sample.verdict === 'fail' ? '#ff997e' : sample.verdict === 'pass' ? '#6de1bb' : '#d4c9ff'
    const y = (i,n) => n === 1 ? 48 : 10 + i * 76 / (n - 1)
    const marks = Array.from({length:total}, (_,i) => {
      const a = y(i,total), b = y(i % (count || 1),count || 1)
      return `<path d="M9 ${a} C78 ${a} 66 ${b} 140 ${b}" fill="none" stroke="${ink}" opacity=".65" stroke-width="1.8"/>
        <circle cx="8" cy="${a}" r="3" fill="#dcd6ff"/>`
    }).join('')
    const orders = Array.from({length:count || 0},(_,i) =>
      `<rect x="139" y="${y(i,count)-4}" width="12" height="8" rx="2" fill="${ink}"/>`).join('')
    return `<button class="outcome" style="--ink:${ink}" data-open="${k}" aria-pressed="${receiverIndex === k && chosen === 2}">
      <span><small>${title}</small><strong>${count ?? '?'} ${count === 1 ? 'order' : 'orders'}</strong>
      <span>${explanation}</span><em>Inspect requests ↓</em></span>
      <svg viewBox="0 0 160 96" aria-hidden="true">${marks}${orders}</svg></button>`
  }
  panel.innerHTML = `<div class="raceMeta"><b>${snapshot ? 'Recorded' : 'Local'} experiment</b> Concurrent duplicates · Round ${selected+1} · ${stale.attempts.length} requests per receiver</div>
    <div class="outcomes">${card(stale,1,'Stale read','Check before waiting')}${card(atomic,0,'Atomic insert','Enforce uniqueness at write')}</div>
    <p>Each dot represents a request. Each block represents a saved order. Select a result to inspect the timing.</p>`
  for (const button of panel.querySelectorAll('button')) button.onclick = () => {
    receiverIndex = Number(button.dataset.open)
    chosen = 2
    round = selected
    drawRun()
    $('.runCard').focus()
    $('.runCard').scrollIntoView({ block:'start' })
  }
}
// Keep the selected round separate from the overall scenario verdict.
function explanation(row, kind) {
  if (row.confirmedLost) return 'The receiver confirmed lost work. Check whether it claimed the event before committing the order.'
  if (row.count > 1) return kind === 'racy'
    ? 'Several requests saw an empty result before inserting. Compare the atomic insert for the same round.'
    : 'One event produced multiple effects. Check the unique key and the transaction that writes the order.'
  if (row.probeError) {
    const advice = {
      timeout: 'Check probe latency and database locks.',
      database: 'Check database access and the configured table and column.',
      malformed: 'Return a nonnegative integer count in the expected format.',
      connection: 'Check that the local count endpoint is running.',
      helper: 'Run the local count helper directly with a test event ID.',
      empty: 'Check that the probe returns an observation.',
    }
    return 'Probe failed (' + row.probeError + '). ' + (advice[row.probeError] || 'Inspect the count endpoint response.')
  }
  if (row.sampleStatus === 'unstable') return 'The samples kept changing. Check for background writes before increasing the observation window.'
  if (row.count == null) return 'Connect a count probe. A successful HTTP response alone cannot confirm an order.'
  if (row.count === 0) return 'No order was visible yet. Check for delayed writes before treating this as lost work.'
  if (row.reason === 'Missing or unsuccessful response.') return 'Inspect the response codes below. A write can succeed even when its acknowledgement fails.'
  if (row.windowStatus === 'incompatible-clock') return 'Use a common epoch clock on all receiver instances before comparing intervals.'
  if (row.reason === 'Receiver timing required.') return 'The count alone cannot show overlap. Record each read and write decision on the receiver.'
  if (row.reason === 'Required overlap not measured.') return 'The requests did not demonstrate the required overlap. Inspect the intervals or try more rounds.'
  if (kind === 'atomic') return 'The shop checked and inserted in one database statement. Only one request created an order in this round.'
  return 'The probe found one effect during this observation window. Later writes may still change the count.'
}

function roundStrip(summary) {
  const labels = { fail: 'Failed', pass: '1 effect', na: 'N/A', inconclusive: 'Unknown' }
  return '<div class="roundStrip" role="group" aria-label="Inspect individual rounds">' +
    summary.trials.map((trial, i) => `<button type="button" data-round="${i}" aria-pressed="${i === round}"
      class="${trial.verdict}" aria-label="Round ${i+1} · ${labels[trial.verdict]}">
      <strong>${i+1}</strong>${labels[trial.verdict]}</button>`).join('') + '</div>'
}

function drawRun() {
  raceSummary()
  const report = reports[receiverIndex],
    summary = report.rows[chosen],
    row = summary.trials[round]
  const badge = (r) =>
    '<span class="badge ' +
    r.verdict +
    '">' +
    (r.lost
      ? 'Lost work'
      : r.failed
        ? 'Duplicate'
        : r.verdict === 'pass'
          ? 'No duplicate observed'
          : 'Unknown') +
    '</span>'
  $('#results').innerHTML = `
 <div class="between"><h2>Scenario results</h2><button class="link" id="saveRun">Export report ↓</button></div>
 <div class="compareGrid"><div class="cases">${report.rows
   .map(
     (r, i) => `<section><strong>${r.name}</strong>
   ${reports.map((rep, k) => `<button class="pick ${k === receiverIndex && i === chosen ? 'picked' : ''}" aria-pressed="${k === receiverIndex && i === chosen}" data-case="${i}" data-kind="${k}">${reports.length === 2 ? (k ? 'B · ' : 'A · ') : ''}${names[rep.kind]}${badge(rep.rows[i])}</button>`).join('')}</section>`,
   )
   .join('')}
   <p>Relay timing includes network waits. Receiver timing covers the interval from reading an event to handling its write.</p></div>
 <article class="runCard" tabindex="-1" aria-label="Trial details">
 <div class="eyebrow">${names[report.kind]} · ${date(report.at)}</div>
 <h2>${row.name}</h2>
 <div class="readout ${summary.verdict}"><b>${summary.label}</b>
 <div>${summary.failed} failed · ${summary.clear} no duplicate observed · ${summary.na ?? 0} not applicable · ${summary.unknown} inconclusive</div></div>
 ${summary.referenceUpper95 != null ? '<p class="timingNote">The percentage assumes a fixed number of independent trials with the same risk. Latchrook changes timing and selects qualifying rounds, so this is a reference only.</p>' : ''}
 <h3>Round history</h3>
 <div class="runCounts">${reports.map(r => names[r.kind] + ' · ' + r.rows[chosen].failed + '/' + r.rows[chosen].trials.length + ' failed').join(' &nbsp; / &nbsp; ')}</div>
 ${roundStrip(summary)}
 <label>Inspect round<select id="trial">${summary.trials.map((t, i) => `<option value="${i}" ${i === round ? 'selected' : ''}>${i + 1} · ${t.attempts.length} requests${t.offset === null ? '' : ' · ' + t.offset + ' ms offset'} · ${t.count ?? '?'} effects</option>`).join('')}</select></label>
 <section class="diagnosis" aria-live="polite">
 <span class="eyebrow">Round ${round + 1} · ${row.attempts.length} requests</span>
 <b>${row.count === null ? 'Count unavailable' : row.count + ' ' + (row.count === 1 ? 'order' : 'orders') + ' observed'}</b>
 <p>${esc(explanation(row, report.kind))}</p>
 <small>${esc(row.reason)} ${esc(row.signal)} (weak signal only).</small></section>
 ${row.samples?.length && report.kind === 'custom' ? '<p>Count samples · ' + row.samples.join(' → ') + ' · ' + esc(row.sampleStatus) + '</p>' : ''}
 ${receiverChart(row, summary)}
 <h3>Relay overlap · ${row.overlapMs} ms</h3>
 <p class="legend"><span>Sender</span><span>Relay delay</span><span>Receiver round trip</span></p>
 <div class="lanes">${chart(row)}</div>
 <div class="hop muted"><small>Sender saw</small><small>Relay action</small><small>Receiver sent</small></div>
 ${row.attempts.map((a) => `<div class="hop"><b>${a.sender ? 'HTTP ' + a.sender : 'No reply'}</b><span>${{ drop: 'Drop reply', parallel: 'Parallel', send: 'Forward', retry: 'Retry' }[a.step]}</span><b>${a.receiver ? 'HTTP ' + a.receiver : 'Unknown'}</b></div>`).join('')}
 <details><summary>Event ID & timings</summary><pre>${esc(JSON.stringify(row, (key, v) => (key === 'verdict' && v === 'pass' ? 'no duplicate observed' : v), 2))}</pre></details>
 </article></div>`
  for (const button of document.querySelectorAll('[data-round]')) button.onclick = () => {
    round = Number(button.dataset.round)
    drawRun()
    $('.roundStrip [aria-pressed=true]').focus({ preventScroll: true })
  }
  $('#trial').onchange = (e) => {
    round = Number(e.target.value)
    drawRun()
    $('#trial').focus({ preventScroll: true })
  }
  $('#saveRun').onclick = () => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(
      new Blob(
        [
          JSON.stringify(
            reports,
            (key, v) => (key === 'verdict' && v === 'pass' ? 'no duplicate observed' : v),
            2,
          ),
        ],
        { type: 'application/json' },
      ),
    )
    a.download = 'latchrook-verify.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  for (const b of document.querySelectorAll('.pick'))
    b.onclick = () => {
      chosen = Number(b.dataset.case)
      receiverIndex = Number(b.dataset.kind)
      round = 0
      drawRun()
      $('.picked').focus({ preventScroll: true })
    }
}
async function historyMenu() {
  const runs = snapshot ? Object.values(snapshot.verify) : await api('runs')
  $('#previous').hidden = runs.length < 2
  for (const [i, id] of ['#runA', '#runB'].entries()) {
    $(id).innerHTML = runs
      .map(
        (r, n) =>
          `<option value="${r.run || r.id}" ${n === i ? 'selected' : ''}>${names[r.kind]} · ${date(r.at)} · ${(r.run || r.id).slice(0, 5)}</option>`,
      )
      .join('')
  }
}
$('#diff').onclick = async () => {
  try {
    const selected = [$('#runA').value, $('#runB').value]
    if (selected[0] === selected[1]) throw Error('Choose two different runs.')
    reports = await Promise.all(
      selected.map((id) =>
        snapshot ? Object.values(snapshot.verify).find((r) => r.run === id) : api('run?id=' + id),
      ),
    )
    receiverIndex = 1
    round = 0
    drawRun()
    $('#runState').textContent = 'Comparing A and B. Select a scenario to inspect its trials.'
  } catch (err) {
    $('#runState').textContent = err.message
  }
}
async function runCheck(custom = false) {
  $('#compare').disabled = $('#external').disabled = true
  $('#runState').textContent = 'Running scenarios…'
  try {
    const runs = []
    const settings = { rounds: Number($('#rounds').value), delay: Number($('#delay').value) }
    for (const kind of custom ? ['custom'] : ['atomic', 'racy', 'shared']) {
      $('#runState').textContent = 'Testing ' + names[kind] + '…'
      runs.push(snapshot ? snapshot.verify[kind] : await api('verify', { kind, ...settings }))
    }
    reports = runs
    receiverIndex = custom ? 0 : 1
    chosen = 2
    round = 0
    $('#runState').textContent =
      'Compare requests in flight with read and write timing inside instrumented receivers.'
    drawRun()
    await historyMenu()
  } catch (err) {
    $('#runState').textContent = err.message
  } finally {
    $('#compare').disabled = $('#external').disabled = false
  }
}
$('#compare').onclick = () => runCheck()
$('#external').onclick = () => runCheck(true)
if (snapshot) {
  $('.labHead').hidden = true
  void runCheck()
} else historyMenu().catch(() => {})
$('#skip').onclick = () => $('main').focus()
window.onhashchange = navigate
let dirty = false
navigate()
if (snapshot) void refresh()
else {
  const stream = new EventSource('/api/stream')
  stream.onmessage = () => {
    if (!document.hidden) void refresh()
  }
  stream.onerror = () => {
    $('#live').textContent = 'Reconnecting'
    $('#live').className = ''
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void refresh()
  })
  refresh()
  setInterval(() => {
    if (!document.hidden && !$('#live').className) void refresh()
  }, 5000)
}

if (snapshot?.gates) {
  const experiments = snapshot.gates
  $('#gateLab').hidden = false
  function selectGate(index) {
    const run = experiments[index]
    $('#gateTabs')
      .querySelectorAll('button')
      .forEach((b, i) => b.setAttribute('aria-pressed', String(i === index)))
    const outcome = ['No duplicate observed', 'Duplicate found', 'Inconclusive'][run.exit]
    $('#gateResult').innerHTML = `<b>Exit ${run.exit} · ${outcome}</b>
    ${run.missing ? '<p>Stopped at the first race trial. The probe counted orders but supplied no receiver timing.</p>' : ''}
    <p>${run.strict ? 'Receiver timing required' : 'Relay evidence allowed'} · ${run.rounds === 'auto' ? 'Adaptive rounds' : run.rounds + ' rounds'} · ${run.targets} ${run.targets === 1 ? 'instance' : 'instances'}</p>
    ${run.rows.map((row) => `<div class="gateRow"><strong>${esc(row.name)} · ${row.used} ${row.used === 1 ? 'round' : 'rounds'}</strong><span>${esc(row.label)}</span><small>${row.failed} failed · ${row.clear} no duplicate · ${row.na} N/A · ${row.unknown} inconclusive</small></div>`).join('')}
    ${run.exit === 1 ? '<p>Testing stopped at the first confirmed failure.</p>' : ''}
    ${!run.strict ? '<p>Warning · Relay timing cannot establish overlap inside the receiver.</p>' : ''}`
  }
  experiments.forEach((r, i) => {
    const b = document.createElement('button')
    b.textContent = r.name
    b.onclick = () => selectGate(i)
    $('#gateTabs').append(b)
  })
  selectGate(0)
}
