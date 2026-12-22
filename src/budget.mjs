let encoder

export async function tokenCounter(limit) {
  if (limit === undefined) return () => true
  if (!encoder) {
    const [{ Tiktoken }, { default: ranks }] = await Promise.all([
      import('js-tiktoken/lite'), import('js-tiktoken/ranks/o200k_base')
    ])
    encoder = new Tiktoken(ranks)
  }
  return text => Buffer.byteLength(text) <= limit || encoder.encode(text, [], []).length <= limit
}

export function fitPreview(render, bytes, tokens, fits) {
  if (!tokens) return render(bytes)
  let size = bytes
  for (;;) {
    const reply = render(size)
    if (fits(reply)) return reply
    if (size <= tokens) throw new Error('Token budget too small')
    size = Math.max(tokens, Math.floor(size * 0.75))
  }
}
