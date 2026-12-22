export async function readInput(stream) {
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
export function* parts(chunks) {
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
