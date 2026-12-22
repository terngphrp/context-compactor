import { randomUUID } from 'node:crypto'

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

export function renderPreview(db, id, range, match, json, tokens) {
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
