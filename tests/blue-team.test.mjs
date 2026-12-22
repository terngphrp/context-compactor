import test from 'node:test'
import assert from 'node:assert/strict'
import { benchmark } from '../examples/blue-team.mjs'

test('daily review recovers the medium case, isolates evidence and carries the previous queue', async () => {
  const days = await benchmark()
  assert.deepEqual(days.map(day => day.baseline), [[], ['E201', 'E202'], []])
  assert.deepEqual(days.map(day => day.cases), [[], ['E201', 'E202'], ['E301']])
  assert.match(days[1].evidence[0], /status=detected/)
  assert.match(days[1].evidence[0], /status=quarantine_pending/)
  assert.match(days[1].evidence[1], /status=collection_resumed/)
  assert.doesNotMatch(days[1].evidence.join(''), /E299/)
  assert.match(days[2].resume.checkpoint, /E201,E202/)
  assert.match(days[2].followUps[0], /case=E201 .*action=closed/)
  assert.equal(days[2].followUps[1], "")
  assert.match(days[2].evidence[0], /owner=identity_team/)
  for (const day of days) assert.ok(day.tokens > 0 && day.tokens < day.raw)
})
