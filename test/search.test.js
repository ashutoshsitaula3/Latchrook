import { createServer } from 'node:http'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { settle, commandCounter, sqliteCounter } from '../src/probes.js'
import { schedules, search, reduceFailure, matchesFailure } from '../src/search.js'
import { interval } from '../checks/corpus.js'
import { openQueue } from '../src/storage.js'
import { fixture } from '../checks/adaptive.js'
import { verify } from '../src/verify.js'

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
  assert.equal(r.trialRequests,6)
  assert.equal(r.reductionTrials,2)
  assert.equal(r.reductionRequests,4)
  assert.equal(r.deliveryAttempts,10)
  const receipt = new DatabaseSync(db, {readOnly:true})
  try { assert.equal(receipt.prepare('SELECT COUNT(*) AS n FROM orders').get().n,r.deliveryAttempts) }
  finally { receipt.close() }
  const brief = await promisify(execFile)(process.execPath,[resolve('cli.js'),'search',url,'--sqlite',db,
    '--concurrency','6','--summary'],{cwd}).catch(e=>e)
  assert.equal(brief.code,1)
  assert.match(brief.stdout,/Batch size 6 → 2/)
  assert.match(brief.stdout,/Delivery attempts 10/)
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

test('the demo compares the same saved pair on two schemas from an unrelated directory', async t => {
  const cwd = temp(t)
  const {stdout} = await promisify(execFile)(process.execPath,[resolve('examples/demo.js')],{cwd})
  assert.match(stdout,/2 deliveries → 2 orders/)
  assert.match(stdout,/2 deliveries → 1 order/)
  assert.match(stdout,/exit 2, timing unavailable/)
})

test('invalid or missing replay IDs explain recovery without exposing file paths', async t => {
  const cwd = temp(t)
  for (const [id, expected] of [['bad',/Invalid run ID/],['00000000-0000-0000-0000-000000000000',/No matching saved failure/]]) {
    const r = await promisify(execFile)(process.execPath,[resolve('cli.js'),'replay-run',id,
      'http://127.0.0.1:4000/orders','http://127.0.0.1:4000/count'],{cwd}).catch(e=>e)
    assert.equal(r.code,2)
    assert.match(r.stderr,expected)
    assert.ok(!r.stderr.includes(cwd))
  }
})

test('reduction falls back when the first pair fails its second confirmation', async () => {
  let calls = 0
  const best = await reduceFailure({order:[0,1,2,3],delays:[0,0,0,0],offset:0}, p =>
    ++calls === 1 || p.order.includes(3))
  assert.ok(best.order.includes(3))
  assert.equal(best.order.length,2)
})

test('probe failures keep distinct safe codes without retaining exception messages', async () => {
  for (const [error, kind, code] of [
    [new DOMException('private', 'TimeoutError'), 'http', 'timeout'],
    [new SyntaxError('private'), 'http', 'malformed'],
    [new Error('private'), 'sqlite', 'database'],
    [new Error('private'), 'command', 'helper'],
    [new Error('private'), 'http', 'connection'],
  ]) {
    const result = await settle(() => { throw error }, 1, kind)
    assert.deepEqual(result, { counts: [], status: 'unavailable', probeError: code })
  }
  assert.equal((await settle(() => undefined)).probeError, 'empty')
  assert.equal((await settle(() => ({count:'1'}))).probeError, 'malformed')
})

test('HTTP errors yield an inconclusive report with status and no response body', async t => {
  const server = createServer((req, res) => {
    req.resume()
    if (req.method === 'POST') res.writeHead(204).end()
    else res.writeHead(503).end('private diagnostic')
  })
  server.listen(0, '127.0.0.1')
  await once(server,'listening')
  t.after(() => server.close())
  const target = 'http://127.0.0.1:' + server.address().port
  const report = await search({targets:[target], probe:target, concurrency:2, minOverlapped:3},1,null,temp(t))
  assert.equal(report.exitCode,2)
  assert.equal(report.rows[0].probeError,'http-503')
  assert.ok(!JSON.stringify(report).includes('private diagnostic'))
})

test('smaller batches preserve failure class, receiver overlap and response pairs', () => {
  const t = { verdict:'fail', confirmedLost:false, receiverOverlap:true, attempts:[{sender:204,receiver:204}] }
  assert.equal(matchesFailure(t,t),true)
  assert.equal(matchesFailure(t,{...t,confirmedLost:true}),'failure-changed')
  assert.equal(matchesFailure(t,{...t,receiverOverlap:null}),'overlap-lost')
  assert.equal(matchesFailure(t,{...t,attempts:[{sender:0,receiver:204}]}),'responses-changed')
})

test('rejected second confirmation is recorded and every attempt is counted', async t => {
  let calls = 0
  const server = createServer((req,res) => { req.resume(); res.writeHead(204).end() })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(() => server.close())
  const dir = temp(t)
  const result = await search({ targets:['http://127.0.0.1:'+server.address().port],
    concurrency:3, minOverlapped:3, counter:() => ({ count: ++calls === 3 ? -1 : 2 }) },1,null,dir)
  assert.equal(result.rejectedCandidates,1)
  assert.equal(result.reductions[0].reason,'probe-malformed')
  assert.equal(result.reductions[0].trials,2)
  assert.equal(result.reductions[1].reason,'confirmed-twice')
  assert.equal(result.deliveryAttempts,11)
  assert.deepEqual(JSON.parse(readFileSync(dir+'/'+result.run+'.json')).reductions,result.reductions)
})
