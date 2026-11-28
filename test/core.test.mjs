import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { AckQueueStore, classifyTelegramMessage, demoMessages } from '../backend/core.mjs'

function message(text, overrides = {}) {
  return {
    message_id: overrides.message_id ?? 1,
    date: overrides.date ?? 1_700_000_000,
    chat: { id: -1001, title: 'Maintenance Team', type: 'supergroup' },
    from: { first_name: 'Deniz' },
    text,
    ...overrides,
  }
}

test('classifies urgent questions as high priority', () => {
  const result = classifyTelegramMessage(message('Pump 3 is down. Can someone check it today?'))
  assert.equal(result.actionable, true)
  assert.equal(result.priority, 3)
  assert.ok(result.reasons.includes('question'))
  assert.ok(result.reasons.includes('keyword:down'))
})

test('filters ordinary chatter', () => {
  const result = classifyTelegramMessage(message('Lunch is ready in the break room.'))
  assert.equal(result.actionable, false)
})

test('queue sorts by priority and actions update visibility', () => {
  let now = 1_700_000_000_000
  const store = new AckQueueStore({ now: () => now })
  store.ingestMessage(message('Who can review this today?', { message_id: 1, date: 1_700_000_000 }))
  store.ingestMessage(message('The sensor is broken, urgent help needed', { message_id: 2, date: 1_700_000_060 }))
  assert.equal(store.listQueue()[0].messageId, 2)

  const urgent = store.listQueue()[0]
  const claim = store.applyAction(urgent.id, 'claim')
  assert.equal(claim.outboundText, 'On it.')
  assert.equal(claim.card.status, 'claimed')

  store.applyAction(urgent.id, 'snooze', { snoozeMinutes: 15 })
  assert.equal(store.listQueue().some(card => card.id === urgent.id), false)
  now += 16 * 60_000
  assert.equal(store.listQueue().some(card => card.id === urgent.id), true)

  store.applyAction(urgent.id, 'done')
  assert.equal(store.listQueue().some(card => card.id === urgent.id), false)
  assert.equal(store.stats().done, 1)
})

test('demo seed contains actionable cards and one filtered message', () => {
  const store = new AckQueueStore()
  const cards = demoMessages().map(item => store.ingestMessage(item)).filter(Boolean)
  assert.equal(cards.length, 3)
  assert.equal(store.listQueue().length, 3)
})

async function waitForHealth(baseUrl) {
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(`${baseUrl}/health`)
      if (res.ok) return
    } catch {
      // Server is still starting.
    }
    await new Promise(resolveDelay => setTimeout(resolveDelay, 100))
  }
  throw new Error('Backend did not start')
}

test('HTTP API serves queue and accepts demo actions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ackqueue-test-'))
  const port = 18787
  const child = spawn(process.execPath, ['backend/server.mjs'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      ACKQUEUE_DATA_FILE: join(dir, 'data.json'),
      TELEGRAM_BOT_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  try {
    const baseUrl = `http://127.0.0.1:${port}`
    await waitForHealth(baseUrl)
    const queueRes = await fetch(`${baseUrl}/api/queue`)
    const queue = await queueRes.json()
    assert.equal(queue.ok, true)
    assert.ok(queue.cards.length >= 3)

    const first = queue.cards[0]
    const actionRes = await fetch(`${baseUrl}/api/actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cardId: first.id, action: 'claim' }),
    })
    const action = await actionRes.json()
    assert.equal(action.ok, true)
    assert.equal(action.card.status, 'claimed')
    assert.equal(action.outboundText, 'On it.')
  } finally {
    child.kill('SIGTERM')
    rmSync(dir, { recursive: true, force: true })
  }
})
