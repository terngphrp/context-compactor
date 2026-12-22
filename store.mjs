import { createHash } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export function openStore(session, writable) {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(session)) throw new Error('Invalid session')
  const dir = process.env.CONTEXT_COMPACTOR_DIR || '.context-compactor'
  const file = session === 'default' ? 'store.sqlite' : 'session-' + Buffer.from(session).toString('hex') + '.sqlite'
  const path = join(dir, file)
  if (!writable && !existsSync(path)) return null
  if (writable) mkdirSync(dir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path, { readOnly: !writable, timeout: 5000 })
  if (writable) db.exec(`
    CREATE TABLE IF NOT EXISTS sources(id INTEGER PRIMARY KEY, first_part INTEGER, last_part INTEGER);
    CREATE VIRTUAL TABLE IF NOT EXISTS parts USING fts5(body);
    CREATE TABLE IF NOT EXISTS fingerprints(hash TEXT PRIMARY KEY, source INTEGER UNIQUE);
    CREATE TABLE IF NOT EXISTS recent(source INTEGER PRIMARY KEY, seq INTEGER UNIQUE);
    CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY, note TEXT);
  `)
  return db
}

export function save(db, chunks, parts) {
  const digest = createHash('sha256')
  for (const chunk of chunks) digest.update(chunk)
  const hash = digest.digest('hex')
  db.exec('BEGIN IMMEDIATE')
  try {
    let id = db.prepare('SELECT source FROM fingerprints WHERE hash = ?').get(hash)?.source
    if (id === undefined) {
      const insert = db.prepare('INSERT INTO parts(body) VALUES (?)')
      let first, last
      for (const part of parts(chunks)) {
        last = insert.run(part).lastInsertRowid
        first ??= last
      }
      id = db.prepare('INSERT INTO sources(first_part, last_part) VALUES (?, ?)').run(first, last).lastInsertRowid
      db.prepare('INSERT INTO fingerprints VALUES (?, ?)').run(hash, id)
    }
    db.prepare('INSERT OR REPLACE INTO recent SELECT ?, coalesce(max(seq), 0) + 1 FROM recent').run(id)
    db.exec('COMMIT')
    return id
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function memory(db, session, note) {
  if (note !== undefined) db.prepare('INSERT OR REPLACE INTO state VALUES (1, ?)').run(note)
  const upgraded = db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='recent'").get()
  const recent = upgraded ? db.prepare('SELECT source FROM recent ORDER BY seq DESC LIMIT 8').all() : []
  const sources = recent.map(row => row.source)
  if (db && sources.length < 8) {
    const older = db.prepare('SELECT id FROM sources ORDER BY id DESC LIMIT 8').all()
    for (const { id } of older) if (!sources.includes(id) && sources.length < 8) sources.push(id)
  }
  const checkpoint = upgraded ? db.prepare('SELECT note FROM state WHERE id=1').get()?.note : null
  return JSON.stringify({ session, checkpoint: checkpoint ?? null, sources }) + '\n'
}
