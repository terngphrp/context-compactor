import { readInput, parts } from './input.mjs'
import { renderPreview } from './preview.mjs'
import { once } from 'node:events'
import { parseArgs } from 'node:util'
import { openStore, save, memory } from './store.mjs'
import { fitPreview, tokenCounter } from './budget.mjs'

const usage = `context-compactor compact [--query WORDS] [--bytes N] [--json] < input
context-compactor search ID --query WORDS [--bytes N] [--json]
context-compactor show ID
context-compactor auto [--query WORDS] [--bytes N] [--json]
context-compactor checkpoint NOTE | resume
Options: --session NAME for all commands, --tokens N for previews`

function number(value, min = 1) {
  const n = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min) {
    throw new Error(`Expected an integer of at least ${min}`)
  }
  return n
}

export async function run(args, stream = process.stdin) {
  const options = Object.fromEntries(['query', 'bytes', 'tokens', 'session'].map(key => [key, { type: 'string' }]))
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: { ...options, json: { type: 'boolean' }, help: { type: 'boolean' } }
  })
  if (values.help) return usage + '\n'
  const [command, arg] = positionals
  const ingest = command === 'compact' || command === 'auto'
  const state = command === 'checkpoint' || command === 'resume'
  const session = values.session ?? process.env.CONTEXT_COMPACTOR_SESSION ?? 'default'
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(session)) throw new Error('Invalid session')
  if ((!ingest && !state && !['search', 'show'].includes(command)) ||
      positionals.length !== (ingest || command === 'resume' ? 1 : 2) ||
      ((state || command === 'show') && Object.keys(values).some(key => key !== 'session'))) throw new Error(usage)
  if (state) {
    if (arg?.includes('\0') || arg?.isWellFormed() === false) throw new Error('Invalid checkpoint text')
    if (arg !== undefined && Buffer.byteLength(arg) > 2048) throw new Error('Checkpoint exceeds 2048 bytes')
    const db = openStore(session, command === 'checkpoint')
    try { return memory(db, session, arg) } finally { db?.close() }
  }
  const budget = number(values.bytes ?? '4096', values.json ? 128 : 64)
  const tokens = values.tokens === undefined ? undefined : number(values.tokens, 64)
  if (values.query?.includes('\0')) throw new Error('Invalid query')
  const terms = [...new Set(values.query?.match(/[\p{L}\p{N}\p{M}]+/gu))]
  if (terms.length > 32 || ((command === 'search' || values.query !== undefined) && !terms.length)) {
    throw new Error('Query must contain 1 to 32 distinct words')
  }
  const match = terms.map(word => '"' + word + '"').join(' OR ')
  const id = ingest ? undefined : number(arg)
  const fits = await tokenCounter(tokens)
  const input = ingest ? await readInput(stream) : undefined
  if (input === null && !values.json) throw new Error('Empty input')
  if (input === null || command === 'auto') {
    const size = input?.reduce((sum, s) => sum + Buffer.byteLength(s), 0) ?? 0
    if (size <= budget) {
      const text = input?.join('') ?? ''
      const direct = values.json
        ? JSON.stringify({ source: null, matched: null, partial: false, preview: text }) + '\n'
        : text
      if (Buffer.byteLength(direct) <= budget && fits(direct)) return direct
    }
  }
  const db = openStore(session, ingest)
  if (!db) throw new Error('Unknown source')
  try {
    const key = id ?? save(db, input, parts)
    const span = db.prepare('SELECT first_part, last_part FROM sources WHERE id = ?').get(key)
    if (!span) throw new Error('Unknown source')
    const range = [span.first_part, span.last_part]
    if (command === 'show') {
      const rows = db.prepare('SELECT body FROM parts WHERE rowid BETWEEN ? AND ? ORDER BY rowid')
      for (const { body } of rows.iterate(...range)) {
        if (!process.stdout.write(body)) await once(process.stdout, 'drain')
      }
      return ''
    }
    return fitPreview(renderPreview(db, key, range, match, values.json, tokens), budget, tokens, fits)
  } finally {
    db.close()
  }
}
