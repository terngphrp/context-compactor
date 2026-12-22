#!/usr/bin/env node
import { run } from './src/commands.mjs'

try {
  process.stdout.write(await run(process.argv.slice(2)))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
