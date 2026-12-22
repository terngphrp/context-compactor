import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Tiktoken } from 'js-tiktoken/lite'
import ranks from 'js-tiktoken/ranks/o200k_base'
import { run } from '../src/commands.mjs'

const days = [
  {
    date: '2026-12-01', expected: [],
    events: { 360: 'info endpoint case=E100 status=quarantined action=closed' }
  },
  {
    date: '2026-12-02', expected: ['E201', 'E202'],
    events: {
      495: 'info endpoint case=E201 host=work17 status=detected',
      496: 'high endpoint case=E201 host=work17 status=quarantine_pending action=review',
      497: 'info endpoint case=E299 host=work18 status=quarantined action=closed',
      810: 'critical audit case=E202 host=audit03 status=collection_stopped action=review',
      816: 'info audit case=E202 host=audit03 status=collection_resumed'
    }
  },
  {
    date: '2026-12-03', expected: ['E301'],
    events: {
      301: 'info endpoint case=E201 host=work17 status=quarantined action=closed',
      725: 'medium identity case=E301 status=access_approval_overdue action=review',
      726: 'info identity case=E301 owner=identity_team status=assigned'
    }
  }
]

function generate({ date, events }) {
  return Array.from({ length: 1440 }, (_, minute) => {
    const hh = String(Math.floor(minute / 60)).padStart(2, '0')
    const mm = String(minute % 60).padStart(2, '0')
    const body = events[minute] ?? 'info sensor host=work' + (minute % 40) + ' status=healthy'
    return date + 'T' + hh + ':' + mm + ':00Z ' + body + '\n'
  }).join('')
}

function casesIn(reply) {
  const { preview, partial } = JSON.parse(reply)
  if (partial) throw new Error('Incomplete evidence. Increase the budget or split the time window.')
  return [...new Set(Array.from(preview.matchAll(/\bcase=(E\d+)\b/g), match => match[1]))].sort()
}

export async function benchmark() {
  const encoder = new Tiktoken(ranks)
  const count = text => encoder.encode(text, [], []).length
  const previous = process.env.CONTEXT_COMPACTOR_DIR
  const dir = mkdtempSync(join(tmpdir(), 'cc-blue-'))
  process.env.CONTEXT_COMPACTOR_DIR = dir
  try {
    const results = []
    const invoke = (...args) => run(['--session', 'blue', ...args])
    for (const day of days) {
      const raw = generate(day)
      const resume = await invoke('resume')
      const first = await run(['compact', '--session', 'blue', '--json', '--query', 'critical high review',
        '--bytes', '2048'], [Buffer.from(raw)])
      const id = String(JSON.parse(first).source)
      const search = query => invoke('search', id, '--query', query, '--json', '--bytes', '1024')
      const baseline = casesIn(await search('critical high'))
      const cases = casesIn(first)
      const prior = JSON.parse(resume).checkpoint?.match(/\bE\d+\b/g) ?? []
      const followUps = []
      for (const item of prior) {
        const reply = await search(item)
        casesIn(reply)
        followUps.push(reply)
      }
      const evidence = []
      for (const item of cases) {
        const reply = await search(item)
        if (casesIn(reply).join() !== item) throw new Error('Unexpected case evidence')
        evidence.push(reply)
      }
      const checkpoint = await invoke('checkpoint', day.date + ' source=' + id + ' review=' + (cases.join(',') || 'none'))
      const tokens = [resume, first, ...evidence, ...followUps, checkpoint].reduce((sum, text) => sum + count(text), 0)
      results.push({ date: day.date, raw: count(raw), tokens, baseline, cases, expected: day.expected,
        resume: JSON.parse(resume), followUps: followUps.map(text => JSON.parse(text).preview),
        evidence: evidence.map(text => JSON.parse(text).preview) })
    }
    return results
  } finally {
    if (previous === undefined) delete process.env.CONTEXT_COMPACTOR_DIR
    else process.env.CONTEXT_COMPACTOR_DIR = previous
    rmSync(dir, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const results = await benchmark()
  let raw = 0
  let tokens = 0
  for (const day of results) {
    raw += day.raw
    tokens += day.tokens
    console.log(day.date, 'raw', day.raw, 'compacted', day.tokens,
      'severity-only', day.baseline.join(',') || '-', 'review queue', day.cases.join(',') || '-')
    for (const lines of [...day.evidence, ...day.followUps]) process.stdout.write(lines.split('\n').filter(Boolean).sort().join('\n') + '\n')
    if (day.cases.join() !== day.expected.join()) throw new Error('Unexpected review queue')
  }
  console.log('Total:', raw, '->', tokens, 'tokens. Reduction:', (100 * (1 - tokens / raw)).toFixed(2) + '%')
}
