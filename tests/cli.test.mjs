import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'compactor-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  return (args, input, status = 0) => {
    const result = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'cli.mjs'), ...args], { cwd, input, env: { ...process.env, CONTEXT_COMPACTOR_DIR: cwd } })
    assert.equal(result.status, status, result.stderr.toString())
    return result.stdout.toString()
  }
}

test('preserves exact source and respects UTF-8 budget', t => {
  const run = fixture(t)
  const text = '\uFEFFstart\r\n\n' + 'a'.repeat(1023) + '𐐀' + 'ก'.repeat(300)
  const result = run(['compact', '--bytes', '64'], text)
  assert.ok(Buffer.byteLength(result) <= 64)
  assert.match(result, /…/)
  assert.doesNotMatch(result, /�/)
  assert.equal(run(['show', '1']), text)
})

test('finds a rare line, searches Thai and isolates sources', t => {
  const run = fixture(t)
  const logs = 'ok\n'.repeat(5000)
  assert.equal(run(['compact', '--query', 'missing error'], logs + 'ERROR timeout\n' + logs),
    '[source 1]\nERROR timeout\n')
  run(['compact'], 'ข้อมูล ถูกต้อง\n')
  assert.equal(run(['search', '2', '--query', 'ข้อมูล']), '[source 2]\nข้อมูล ถูกต้อง\n')
  assert.equal(run(['search', '2', '--query', 'timeout']), '[source 2]\nNo matches\n')
  assert.equal(run(['search', '1', '--query', 'timeout']), '[source 1]\nERROR timeout\n')
})

test('default preview preserves tail order and invalid calls do not consume IDs', t => {
  const run = fixture(t)
  for (const data of ['', '\0', Buffer.from([255])]) run(['compact'], data, 1)
  run(['compact', '--bytes', '63'], 'abc', 1)
  run(['compact', '--query', '*'], 'abc', 1)
  assert.equal(run(['compact', '--bytes', '64'], 'one\ntwo'), '[source 1]\none\ntwo\n')
  run(['show', '2'], undefined, 1)
})

test('finds a term on either side of a split and shows the actual hit', t => {
  const run = fixture(t)
  for (const start of [800, 1017, 1018, 1019, 1020, 1021, 1022, 1023, 1024]) {
    const input = ' '.repeat(start) + 'timeout' + ' '.repeat(300) + '\n'
    const out = run(['compact', '--query', 'TIMEOUT', '--bytes', '64'], input)
    assert.ok(Buffer.byteLength(out) <= 64)
    assert.match(out, /timeout/)
  }
})

test('tail indicates omitted content and avoids newline-only splits', t => {
  const run = fixture(t)
  const out = run(['compact', '--bytes', '64'], 'ready\n' + 'x'.repeat(100) + 'ERROR\nend\n')
  assert.match(out, /….*ERROR\nend\n$/)
  assert.doesNotMatch(out, /ready/)
  assert.match(run(['compact', '--bytes', '64'], 'x'.repeat(1024) + '\n'), /…x+/)
})

test('agent can distinguish a literal no-match message from an empty result', t => {
  const run = fixture(t)
  const args = ['--json', '--bytes', '128']
  const raw = run(['compact', ...args], 'No matches\n')
  const saved = JSON.parse(raw)
  assert.equal(saved.source, 1)
  assert.equal(saved.preview, 'No matches\n')
  assert.equal(saved.partial, false)
  const miss = JSON.parse(run(['search', '1', '--query', 'other', ...args]))
  assert.equal(miss.preview, '')
  assert.equal(miss.matched, false)
  const long = run(['compact', ...args, '--query', 'cafe'], '"'.repeat(500) + 'café' + '\t'.repeat(500))
  assert.ok(Buffer.byteLength(long) <= 128)
  assert.equal(JSON.parse(long).partial, true)
  assert.match(JSON.parse(long).preview, /café/)
})

test('agent capture preserves stderr, exit status and the store across directories', t => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-run-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const env = { ...process.env, CONTEXT_COMPACTOR_DIR: dir }
  const tool = join(import.meta.dirname, '..', 'capture.sh')
  const result = spawnSync(tool, ['error', process.execPath, '-e',
    'console.log("ready"); console.error("ERROR timeout"); process.exitCode = 17'], { cwd: dir, env })
  assert.equal(result.status, 17)
  assert.match(result.stderr.toString(), /producer=17 compact=0/)
  const saved = JSON.parse(result.stdout)
  assert.equal(saved.preview, 'ERROR timeout\n')
  const search = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'cli.mjs'),
    'search', String(saved.source), '--query', 'ready', '--json'], { env })
  assert.equal(JSON.parse(search.stdout).preview, 'ready\n')
})

test('when the latest line exactly fills the budget, retain its tail', t => {
  const run = fixture(t)
  const text = 'older\n' + 'x'.repeat(49) + 'END\n'
  const result = run(['compact', '--bytes', '64'], text)
  assert.ok(Buffer.byteLength(result) <= 64)
  assert.match(result, /…x+END\n$/)
})

test('silent commands preserve their status without inventing a source', () => {
  for (const code of [0, 17]) {
    const result = spawnSync(join(import.meta.dirname, '..', 'capture.sh'), ['error', 'bash', '-c', 'exit ' + code])
    assert.equal(result.status, code)
    assert.equal(JSON.parse(result.stdout).source, null)
  }
})

test('auto passes short text through and saves oversized text in the chosen session', t => {
  const run = fixture(t)
  const args = ['auto', '--json', '--bytes', '128', '--session', 'build']
  const small = JSON.parse(run(args, 'short'))
  assert.equal(small.source, null)
  assert.equal(small.preview, 'short')
  assert.deepEqual(JSON.parse(run(['resume', '--session', 'build'])).sources, [])
  const data = 'test log\n'.repeat(2000)
  const saved = JSON.parse(run(args, data))
  assert.equal(saved.source, 1)
  assert.equal(saved.partial, true)
  assert.equal(run(['show', '1', '--session', 'build']), data)
  run(['show', '1', '--session', 'other'], undefined, 1)
})

test('repeat ingestion reuses exact bytes and updates resume order', t => {
  const run = fixture(t)
  const ingest = text => JSON.parse(run(['compact', '--json'], text)).source
  assert.deepEqual([ingest('abc\n'), ingest('abc\r\n'), ingest('abc\n')], [1, 2, 1])
  run(['checkpoint', 'waiting for build'])
  run(['checkpoint', 'ก'.repeat(683)], undefined, 1)
  run(['resume', '--session', '../invalid'], undefined, 1)
  const state = JSON.parse(run(['resume']))
  assert.equal(state.checkpoint, 'waiting for build')
  assert.deepEqual(state.sources, [1, 2])
})

test('parallel writers deduplicate without changing exact contents', async t => {
  const { execFile } = await import('node:child_process')
  const { DatabaseSync } = await import('node:sqlite')
  const cwd = mkdtempSync(join(tmpdir(), 'cc-parallel-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const env = { ...process.env, CONTEXT_COMPACTOR_DIR: cwd, CONTEXT_COMPACTOR_SESSION: 'default' }
  const data = 'ข้อมูล abc\n'.repeat(3000)
  const replies = await Promise.all(Array.from({ length: 8 }, () =>
    new Promise((resolve, reject) => {
      const child = execFile(process.execPath, [join(import.meta.dirname, '..', 'cli.mjs'), 'compact', '--json'],
        { cwd, env }, (error, stdout) => error ? reject(error) : resolve(stdout))
      child.stdin.end(data)
    })))
  assert.ok(replies.every(reply => JSON.parse(reply).source === 1))
  const db = new DatabaseSync(join(cwd, 'store.sqlite'), { readOnly: true })
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM parts').get().n, 3000)
    assert.equal(db.prepare('SELECT body FROM parts ORDER BY rowid').all().map(row => row.body).join(''), data)
  } finally {
    db.close()
  }
})

test('keeps long identifiers searchable while preserving CRLF and Unicode', t => {
  const run = fixture(t)
  for (const term of ['a'.repeat(1100), 'a'.repeat(4094) + '𐐀']) {
    const text = 'log ' + term + '\r\n'
    const output = JSON.parse(run(['compact', '--json', '--query', term], text))
    assert.equal(output.matched, true)
    assert.equal(run(['show', String(output.source)]), text)
  }
})

test('capture auto routes short command output without saving it', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'cc-auto-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const result = spawnSync(join(import.meta.dirname, '..', 'capture.sh'), ['--auto', 'error', 'printf', 'ok'],
    { cwd, env: { ...process.env, CONTEXT_COMPACTOR_DIR: cwd } })
  assert.equal(result.status, 0)
  assert.deepEqual(JSON.parse(result.stdout), { source: null, matched: null, partial: false, preview: 'ok' })
})
