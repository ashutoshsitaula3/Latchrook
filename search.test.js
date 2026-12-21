import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { settle, commandCounter, sqliteCounter } from './probes.js'
import { schedules, search, reduceFailure } from './search.js'
import { interval } from './checks/corpus.js'
import { openQueue } from './storage.js'
import { fixture } from './checks/adaptive.js'
import { verify } from './verify.js'

function temp(t) {
  const dir = mkdtempSync(tmpdir() + '/lr5-')
  t.after(() => rmSync(dir, {recursive:true,force:true}))
  return dir
}
test('a later second write wins and an unstable observation is inconclusive', async () => {
  let i = 0
  assert.equal((await settle(() => ({ count: ++i }), 5)).status, 'duplicate')
  assert.equal((await settle(() => ({ count: ++i % 2 }), 5)).status, 'unstable')
  assert.equal((await settle(() => ({ count: -1 }), 5)).status, 'unavailable')
  assert.equal((await settle(() => ({ count: 1 }), 5)).status, 'stable')
})
test('an acknowledgement before two delayed writes is caught in the sequential row', async () => {
  await fixture('ack-then-apply',async cfg => {
    const r = await verify({...cfg,rounds:'auto'},'custom')
    assert.equal(r.exitCode,1)
    assert.equal(r.rows[0].count,2)
  })
})
test('SQL probe binds IDs, rejects expressions and never creates missing files', t => {
  const file = temp(t) + '/store.sqlite'
  assert.throws(() => sqliteCounter(file))
  const db = new DatabaseSync(file)
  db.exec("CREATE TABLE orders(event TEXT);INSERT INTO orders VALUES('a')")
  assert.throws(() => sqliteCounter(file, 'orders; DELETE FROM orders'))
  assert.throws(() => sqliteCounter(file, 'orders','missing'))
  const probe = sqliteCounter(file)
  assert.equal(probe.read("a' OR 1=1 --").count,0)
  assert.equal(probe.read('a').count,1)
  probe.close()
  db.close()
})
test('local helper reads its explicit input, rejects malformed counts and times out', async t => {
  const path = temp(t) + '/read.mjs'
  writeFileSync(path + '.txt', '2')
  writeFileSync(path, "import fs from 'node:fs';console.log(fs.readFileSync(process.argv[3],'utf8'))")
  assert.equal((await commandCounter(path,1500,path+'.txt')('a')).count,2)
  writeFileSync(path,"console.log('unknown')")
  await assert.rejects(commandCounter(path)('a'))
  writeFileSync(path,'setInterval(()=>{},1000)')
  await assert.rejects(commandCounter(path,100)('a'), e => e.killed || e.signal === 'SIGKILL')
})
test('seed, target order and delays are reproducible and reduction retains the required pair', async () => {
  const batch = schedules(2,10,3,50)
  assert.deepEqual(batch,schedules(2,10,3,50))
  assert.notDeepEqual(batch,schedules(1,10,3,50))
  const reduced = await reduceFailure(batch[0], p => p.order.includes(1) && p.order.includes(2))
  assert.deepEqual([...reduced.order].sort(),[1,2])
  assert.deepEqual(interval(10,10),['0.6915','1.0000'])
})
test('CLI finds an uninstrumented SQL duplicate and reduces it to two requests that reproduce 20/20', async t => {
  const cwd = temp(t), db = cwd + '/demo.sqlite'
  const server = spawn(process.execPath,['examples/shop.js',db],{env:{...process.env,PORT:'0'}})
  t.after(()=>server.kill())
  const url = String((await once(server.stdout,'data'))[0]).trim()
  const cli = async args => {
    const r = await promisify(execFile)(process.execPath,[resolve('cli.js'),...args,url,'--sqlite',db],{cwd}).catch(e=>e)
    assert.equal(r.code,1,r.stderr)
    return JSON.parse(r.stdout)
  }
  const r = await cli(['search','--concurrency','6','--secret','TEST_ONLY'])
  assert.equal(r.reduced.order.length,2)
  const file = readFileSync(cwd+'/.latchrook/'+r.run+'.json','utf8')
  assert.ok(!file.includes(url) && !file.includes('TEST_ONLY'))
  assert.equal((await cli(['replay-run',r.run])).rows[0].count,2)
  const probe = sqliteCounter(db)
  try {
    for (let i=0; i<20; i++) {
      const result = await search({ targets:[url],counter:probe.read,minOverlapped:3 },1,r.run,cwd+'/.latchrook')
      assert.equal(result.exitCode,1)
      assert.equal(result.rows[0].count,2)
    }
  } finally { probe.close() }
})
test('queue migration keeps v4 reports and refuses a newer schema', t => {
  const file = temp(t) + '/queue.sqlite'
  const db = new DatabaseSync(file)
  db.exec("CREATE TABLE runs(id TEXT PRIMARY KEY,at INTEGER,kind TEXT,report TEXT); INSERT INTO runs VALUES('r',1,'shared','{}');PRAGMA user_version=4")
  db.close()
  const q = openQueue(file)
  assert.equal(q.one('SELECT report FROM runs').report,'{}')
  assert.equal(q.one('PRAGMA user_version').user_version,5)
  q.db.exec('PRAGMA user_version=6')
  q.db.close()
  assert.throws(()=>openQueue(file), /newer/)
})
