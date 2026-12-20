// A real child process exits between committing a claim and applying its effect.
import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync(process.argv[2])
db.prepare('INSERT INTO claims VALUES (?)').run(process.argv[3])
process.exit(17)
