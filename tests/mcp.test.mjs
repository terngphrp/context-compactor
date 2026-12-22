import test from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { join } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { getEncoding } from 'js-tiktoken'

test('MCP and CLI share indexed evidence and checkpoints across restarts', { timeout: 20000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'cc-mcp-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const env = { CONTEXT_COMPACTOR_DIR: cwd, CONTEXT_COMPACTOR_SESSION: 'task1' }
  const connect = async () => {
    const client = new Client({ name: 'integration', version: '1' })
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [join(import.meta.dirname, '..', 'mcp.mjs')], cwd, env
    }))
    return client
  }
  let client = await connect()
  const call = async (name, args) => {
    const response = await client.callTool({ name, arguments: args })
    assert.ok(!response.isError, response.content[0].text)
    return JSON.parse(response.content[0].text)
  }
  try {
    assert.deepEqual((await client.listTools()).tools.map(t => t.name).sort(), ['checkpoint', 'compact', 'resume', 'search'])
    const text = 'ข้อความ ทดสอบ abc\n'.repeat(500) + 'ERROR timeout\n'
    const saved = await call('compact', { text, auto: true, query: 'timeout' })
    assert.equal(saved.source, 1)
    assert.equal(saved.preview, 'ERROR timeout\n')
    assert.equal((await call('compact', { text: 'ok', auto: true })).source, null)
    const other = await call('resume', { session: 'task2' })
    assert.deepEqual(other.sources, [])
    const result = await client.callTool({ name: 'search', arguments: { session: 'task2', source: 1, query: 'timeout' } })
    assert.equal(result.isError, true)
    await call('checkpoint', { note: '--check retries', session: 'task1' })
    const invalid = await client.callTool({ name: 'checkpoint', arguments: { note: 'bad\0truncated' } })
    assert.equal(invalid.isError, true)
    const separate = await call('checkpoint', { session: '-review', note: 'separate note' })
    assert.equal(separate.checkpoint, 'separate note')
    const short = ' configuration'.repeat(40)
    const direct = await call('compact', { text: short, auto: true, tokens: 64 })
    assert.equal(direct.source, null)
    assert.equal(direct.preview, short)
    await client.close()
    client = await connect()
    assert.deepEqual(await call('resume', {}), { session: 'task1', checkpoint: '--check retries', sources: [1] })
    const read = await call('search', { source: 1, query: 'ทดสอบ', tokens: 64 })
    assert.equal(read.partial, true)
    assert.match(read.preview, /ทดสอบ/)
    assert.ok(getEncoding('o200k_base').encode(JSON.stringify(read) + '\n').length <= 64)
    const cli = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'cli.mjs'), 'show', '1'], { cwd, env })
    assert.equal(cli.stdout.toString(), text)
  } finally {
    await client.close()
  }
})
