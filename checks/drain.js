import { openQueue } from '../src/storage.js'
const q = openQueue(process.argv[2])
process.send('ready')
process.once('message', () => {
  let count = 0
  while (true) {
    const job = q.claim(Date.now())
    if (!job) break
    q.finish(job, 200, 'OK', Date.now())
    count++
  }
  q.db.close()
  process.send(count)
  process.disconnect()
})
