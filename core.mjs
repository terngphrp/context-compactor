import { randomUUID } from 'node:crypto'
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

async function readInput(stream) {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const chunks = []
  let size = 0
  for await (const buffer of stream) {
    size += buffer.length
    if (size > 32 * 1024 * 1024) throw new Error('Input exceeds 32 MiB')
    if (buffer.includes(0)) throw new Error('NUL bytes are unsupported')
    chunks.push(decoder.decode(buffer, { stream: true }))
  }
  if (!size) return null
  chunks.push(decoder.decode())
  return chunks
}

function* lines(chunks) {
  let pending = []
  for (const chunk of chunks) {
    let start = 0
    for (let end = chunk.indexOf('\n'); end >= 0; end = chunk.indexOf('\n', start)) {
      const line = chunk.slice(start, end + 1)
      if (pending.length) {
        pending.push(line)
        yield pending.join('')
        pending = []
      } else yield line
      start = end + 1
    }
    if (start < chunk.length) pending.push(chunk.slice(start))
  }
  if (pending.length) yield pending.join('')
}

// Keep line endings for exact reconstruction, including CRLF and an unterminated last line.
function* parts(chunks) {
  for (const line of lines(chunks)) {
    if (line.length <= 1024) {
      yield line
      continue
    }
    for (let start = 0; start < line.length;) {
      let end = Math.min(start + 1024, line.length)
      if (end < line.length && /[\uDC00-\uDFFF]/.test(line[end])) end--
      if (end < line.length && line.length - end <= 2 && /^\r?\n$/.test(line.slice(end))) {
        end = line.length
      } else if (end < line.length && /^[\p{L}\p{N}\p{M}]/u.test(line.slice(end, end + 2))) {
        const suffix = line.slice(start, end).match(/[\p{L}\p{N}\p{M}]+$/u)?.[0]
        if (suffix && suffix.length < end - start) end -= suffix.length
        else if (suffix) {
          // Keep a single long identifier searchable while bounding per-part work.
          const rest = line.slice(end, start + 4097).match(/^[\p{L}\p{N}\p{M}]+/u)[0]
          end = Math.min(start + 4096, end + rest.length)
          if (/[\uDC00-\uDFFF]/.test(line[end])) end--
          if (line.startsWith('\r\n', end)) end += 2
          else if (line[end] === '\n') end++
        }
      }
      yield line.slice(start, end)
      start = end
    }
  }
}

function hitRange(db, rowid, match) {
  const marker = randomUUID()
  const { marked } = db.prepare(
    'SELECT highlight(parts, 0, ?, ?) AS marked FROM parts WHERE rowid = ? AND parts MATCH ?'
  ).get(marker, marker, rowid, match)
  const [before, word] = marked.split(marker, 2)
  return [Array.from(before).length, Array.from(word).length]
}

// Grow a window around the SQLite match, or keep the end for a tail preview.
function clip(body, hit, room, cost) {
  const chars = Array.from(body.replace(/\r?\n$/, ''))
  const window = n => {
    let start = chars.length - n
    if (hit) start = Math.min(start, Math.max(0, hit[0] - Math.max(0, Math.floor((n - hit[1]) / 2))))
    return (start ? '…' : '') + chars.slice(start, start + n).join('') +
      (start + n < chars.length ? '…' : '') + '\n'
  }
  let lo = 0
  let hi = Math.max(0, chars.length - 1)
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (cost(window(mid)) <= room) lo = mid
    else hi = mid - 1
  }
  return lo ? window(lo) : '…\n'
}

function renderPreview(db, id, range, match, json, tokens) {
  const sql = match
    ? 'SELECT rowid, body FROM parts WHERE rowid BETWEEN ? AND ? AND parts MATCH ? ORDER BY rank, rowid LIMIT 1001'
    : 'SELECT rowid, body FROM parts WHERE rowid BETWEEN ? AND ? ORDER BY rowid DESC LIMIT 1001'
  const statement = db.prepare(sql)
  const args = match ? [...range, match] : range
  // Reuse the ranked page when fitting a token budget takes multiple attempts.
  const page = tokens && match ? statement.all(...args) : null
  return budget => preview(db, id, match, budget, json, page ? page.values() : statement.iterate(...args))
}

function preview(db, id, match, budget, json, rows) {
  const header = `[source ${id}]\n`
  const format = (text, partial, matched) => json
    ? JSON.stringify({ source: id, matched, partial, preview: text }) + '\n'
    : header + (matched === false ? 'No matches\n' : text)
  const cost = json ? s => Buffer.byteLength(JSON.stringify(s)) - 2 : s => Buffer.byteLength(s)
  let left = budget - Buffer.byteLength(format('', false, null))
  const lines = []
  let partial = false
  const marker = '…\n'
  let next = rows.next()
  try {
    while (!next.done) {
      const { rowid, body } = next.value
      next = rows.next()
      const line = body.endsWith('\n') ? body : body + '\n'
      const length = cost(line)
      const reserve = next.done ? 0 : cost(marker)
      if (length + reserve <= left && lines.length < 1000) {
        lines.push(line)
        left -= length
        continue
      }
      partial = true
      if (lines.length === 1000 || (match && lines.length)) lines.push(marker)
      else {
        const hit = match ? hitRange(db, rowid, match) : null
        lines.push(clip(body, hit, left, cost))
      }
      break
    }
  } finally {
    rows.return?.()
  }
  if (!match) lines.reverse()
  return format(lines.join(''), partial, match ? lines.length > 0 : null)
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
