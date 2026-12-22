#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'
import { run } from './src/commands.mjs'

const server = new McpServer({ name: 'context-compactor', version: '0.2.0' })
const session = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/).optional()
const query = z.string().min(1).max(2048)
const limits = {
  bytes: z.number().int().min(128).max(65536).default(4096),
  tokens: z.number().int().min(64).max(16384).optional()
}

function tool(name, description, fields, command) {
  server.registerTool(name, { description, inputSchema: z.strictObject({ session, ...fields }) },
    async input => {
      const args = command(input)
      if (input.session) args.unshift('--session=' + input.session)
      if (input.bytes) args.push('--json', '--bytes', String(input.bytes))
      if (input.tokens) args.push('--tokens', String(input.tokens))
      if (input.query) args.push('--query=' + input.query)
      if (input.text?.isWellFormed() === false) throw new Error('Invalid Unicode input')
      const data = input.text === undefined ? [] : [Buffer.from(input.text)]
      const text = await run(args, data)
      return { content: [{ type: 'text', text }] }
    })
}

tool('compact', 'Index supplied text locally. Set auto to pass short output through without saving.',
  { text: z.string().max(33554432), query: query.optional(), auto: z.boolean().default(false), ...limits },
  input => [input.auto ? 'auto' : 'compact'])
tool('search', 'Find matching evidence in a source from this session.',
  { source: z.number().int().positive(), query, ...limits }, input => ['search', String(input.source)])
tool('checkpoint', 'Replace the session note with a short progress update and next step (2048 UTF-8 bytes).',
  { note: z.string().max(2048) }, input => ['checkpoint', '--', input.note])
tool('resume', 'Read the last checkpoint and up to eight recent source IDs.', {}, () => ['resume'])

await server.connect(new StdioServerTransport())
