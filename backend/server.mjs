import { createServer } from 'node:http'
import * as fs from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AckQueueStore, demoMessages, outboundForAction } from './core.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const port = Number(process.env.PORT ?? 8787)
const host = process.env.HOST ?? '127.0.0.1'
const botToken = process.env.TELEGRAM_BOT_TOKEN ?? ''
const pairingToken = process.env.ACKQUEUE_PAIRING_TOKEN ?? ''
const allowedChatIds = new Set(
  String(process.env.TELEGRAM_ALLOWED_CHAT_IDS ?? '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean),
)
const customKeywords = String(process.env.ACKQUEUE_KEYWORDS ?? '')
  .split(',')
  .map(value => value.trim())
  .filter(Boolean)
const dataFile = resolve(process.env.ACKQUEUE_DATA_FILE ?? `${here}/data.json`)
const demoMode = !botToken

const store = new AckQueueStore({ dataFile, fs })
let botUsername = process.env.TELEGRAM_BOT_USERNAME ?? ''
let telegramReady = false
let telegramError = null

if (demoMode && store.stats().total === 0) {
  for (const message of demoMessages()) store.ingestMessage(message, { customKeywords })
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-AckQueue-Token',
    'Access-Control-Max-Age': '86400',
  }
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders() })
  res.end(JSON.stringify(payload))
}

async function readJson(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  if (chunks.length === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function authorized(req) {
  if (!pairingToken) return true
  return req.headers['x-ackqueue-token'] === pairingToken
}

async function telegramApi(method, body = {}) {
  const res = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const payload = await res.json()
  if (!res.ok || !payload.ok) throw new Error(payload.description ?? `Telegram HTTP ${res.status}`)
  return payload.result
}

async function sendTelegramReply(card, text) {
  if (demoMode) return { demo: true }
  return telegramApi('sendMessage', {
    chat_id: card.chatId,
    text,
    reply_to_message_id: card.messageId,
    allow_sending_without_reply: true,
  })
}

async function pollTelegram() {
  if (demoMode) return
  try {
    const me = await telegramApi('getMe')
    botUsername = me.username ?? botUsername
    telegramReady = true
    telegramError = null
  } catch (error) {
    telegramError = error.message
    setTimeout(pollTelegram, 5000)
    return
  }

  while (true) {
    try {
      const updates = await telegramApi('getUpdates', {
        offset: store.offset,
        timeout: 25,
        allowed_updates: ['message'],
      })
      for (const update of updates) {
        store.offset = Math.max(store.offset, update.update_id + 1)
        const message = update.message
        if (!message) continue
        if (allowedChatIds.size > 0 && !allowedChatIds.has(String(message.chat?.id))) continue
        store.ingestMessage(message, { botUsername, customKeywords })
      }
      store.save()
      telegramReady = true
      telegramError = null
    } catch (error) {
      telegramReady = false
      telegramError = error.message
      await new Promise(resolveDelay => setTimeout(resolveDelay, 3000))
    }
  }
}

const server = createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders())
      res.end()
      return
    }

    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)

    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        service: 'ackqueue',
        demoMode,
        telegramReady: demoMode ? false : telegramReady,
        telegramError,
        botUsername: botUsername || null,
        stats: store.stats(),
      })
      return
    }

    if (!authorized(req)) {
      sendJson(res, 401, { ok: false, error: 'Pairing token required' })
      return
    }

    if (req.method === 'GET' && url.pathname === '/api/queue') {
      sendJson(res, 200, { ok: true, cards: store.listQueue(), stats: store.stats(), demoMode })
      return
    }

    if (req.method === 'GET' && url.pathname === '/api/stats') {
      sendJson(res, 200, { ok: true, stats: store.stats(), demoMode })
      return
    }

    if (req.method === 'POST' && url.pathname === '/api/actions') {
      const body = await readJson(req)
      const card = store.getCard(String(body.cardId ?? ''))
      if (!card) {
        sendJson(res, 404, { ok: false, error: 'Card not found' })
        return
      }
      const outboundText = outboundForAction(String(body.action ?? ''), body)
      if (outboundText) await sendTelegramReply(card, outboundText)
      const result = store.applyAction(card.id, String(body.action), body)
      sendJson(res, 200, { ok: true, card: result.card, outboundText: result.outboundText, stats: store.stats() })
      return
    }

    if (req.method === 'POST' && url.pathname === '/api/demo/messages') {
      if (!demoMode) {
        sendJson(res, 403, { ok: false, error: 'Demo injection is disabled when a Telegram token is configured' })
        return
      }
      const body = await readJson(req)
      const message = {
        message_id: Math.floor(Date.now() / 1000),
        date: Math.floor(Date.now() / 1000),
        chat: { id: -1001, title: String(body.chatTitle ?? 'Maintenance Team'), type: 'supergroup' },
        from: { first_name: String(body.sender ?? 'Demo User') },
        text: String(body.text ?? ''),
      }
      const card = store.ingestMessage(message, { customKeywords })
      sendJson(res, card ? 201 : 200, { ok: true, card, filtered: !card, stats: store.stats() })
      return
    }

    sendJson(res, 404, { ok: false, error: 'Not found' })
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error.message })
  }
})

server.listen(port, host, () => {
  console.log(`AckQueue backend listening on http://${host}:${port} (${demoMode ? 'demo mode' : 'Telegram mode'})`)
  void pollTelegram()
})
