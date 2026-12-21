import { lockDirectory } from './src/lock.js'
import { openQueue, openReceiver } from './src/storage.js'
import { existsSync } from 'node:fs'
import { parseArgs } from 'node:util'
const { values } = parseArgs({
  options: { days: { type: 'string', default: '30' }, apply: { type: 'boolean' } },
})
const days = Number(values.days)
const base = process.env.DATA_DIR || 'data'
if (!Number.isSafeInteger(days) || days < 1 || days > 36500 || !existsSync(base + '/queue.sqlite'))
  throw Error('Choose an existing DATA_DIR and at least one day.')
if (values.apply) lockDirectory(base)
const before = Date.now() - days * 86400000
const q = openQueue(base + '/queue.sqlite')
const r = openReceiver(base + '/shop.sqlite')
const counts = { apply: !!values.apply, days }
// Preserve the order ledger so retries cannot recreate a previously saved order.
q.atomic(() => {
  q.db.exec('CREATE TEMP TABLE old(id TEXT PRIMARY KEY)')
  q.run(
    `INSERT INTO old SELECT e.id FROM events e WHERE created<?
 AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.event=e.id AND j.state IN ('queued','sending'))
 AND NOT EXISTS(SELECT 1 FROM jobs j JOIN attempts a ON j.id=a.job WHERE j.event=e.id AND a.ended>=?)`,
    before,
    before,
  )
  function prune(db, table, where, ...args) {
    counts[table] = db.one('SELECT count(*) n FROM ' + table + ' WHERE ' + where, ...args).n
    if (values.apply) db.run('DELETE FROM ' + table + ' WHERE ' + where, ...args)
  }
  prune(q, 'attempts', 'job IN (SELECT id FROM jobs WHERE event IN old)')
  prune(q, 'jobs', 'event IN old')
  prune(q, 'events', 'id IN old')
  prune(q, 'requests', 'expires<=?', Date.now())
  prune(q, 'runs', 'at<?', before)
  r.atomic(() => {
    prune(r, 'shared_effects', 'created<?', before)
    r.db.exec('CREATE TEMP TABLE old(id TEXT PRIMARY KEY)')
    for (const row of q.all('SELECT id FROM old')) r.run('INSERT INTO old VALUES(?)', row.id)
    prune(r, 'receipts', 'event IN old')
  })
})
console.log(JSON.stringify(counts))
