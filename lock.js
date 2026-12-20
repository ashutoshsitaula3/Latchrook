import { DatabaseSync } from 'node:sqlite'

// Keep the lock on a separate file so the queue and shop can still write.
// SQLite releases the lock even after an abrupt process exit.
export function lockDirectory(dir) {
  const lock = new DatabaseSync(dir + '/owner.sqlite')
  try {
    lock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE')
  } catch (error) {
    lock.close()
    if (error.errcode === 5)
      throw Error('Data directory in use. Stop the server before pruning or restarting.')
    throw error
  }
  process.once('exit', () => lock.close())
}
