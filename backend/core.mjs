export const DEFAULT_KEYWORDS = [
  'urgent',
  'help',
  'error',
  'down',
  'broken',
  'asap',
  'today',
  'outage',
  'failed',
  'blocked',
]

export const HIGH_PRIORITY_KEYWORDS = ['urgent', 'asap', 'down', 'broken', 'error', 'outage', 'failed']
export const ALLOWED_REPLIES = ['On it.', 'Need 10 minutes.', 'Please send a photo.']

const QUESTION_STARTERS = [
  'who',
  'what',
  'when',
  'where',
  'why',
  'how',
  'can',
  'could',
  'is',
  'are',
  'do',
  'does',
  'did',
  'will',
  'would',
]

function normalize(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

function words(text) {
  return normalize(text).match(/[a-z0-9@_]+/g) ?? []
}

function includesKeyword(textWords, keyword) {
  const parts = words(keyword)
  if (parts.length === 0) return false
  if (parts.length === 1) return textWords.includes(parts[0])
  return textWords.join(' ').includes(parts.join(' '))
}

export function classifyTelegramMessage(message, options = {}) {
  const text = String(message?.text ?? message?.caption ?? '').trim()
  if (!text) return { actionable: false, priority: 0, reasons: [] }

  const textWords = words(text)
  const reasons = []
  let priority = 0

  const botUsername = normalize(options.botUsername ?? '').replace(/^@/, '')
  const mentionNames = new Set((options.mentionNames ?? []).map(name => normalize(name).replace(/^@/, '')))
  if (botUsername) mentionNames.add(botUsername)

  const entityMentions = (message.entities ?? [])
    .filter(entity => entity.type === 'mention')
    .map(entity => normalize(text.slice(entity.offset, entity.offset + entity.length)).replace(/^@/, ''))
  const mentioned = [...mentionNames].some(name => entityMentions.includes(name) || textWords.includes(`@${name}`))
  if (mentioned) {
    reasons.push('mention')
    priority = Math.max(priority, 2)
  }

  const firstWord = textWords[0] ?? ''
  if (text.includes('?') || QUESTION_STARTERS.includes(firstWord)) {
    reasons.push('question')
    priority = Math.max(priority, 2)
  }

  const keywords = [...DEFAULT_KEYWORDS, ...(options.customKeywords ?? [])]
  const matched = keywords.filter(keyword => includesKeyword(textWords, keyword))
  if (matched.length > 0) {
    reasons.push(...matched.map(keyword => `keyword:${keyword}`))
    priority = Math.max(priority, matched.some(keyword => HIGH_PRIORITY_KEYWORDS.includes(normalize(keyword))) ? 3 : 1)
  }

  return { actionable: reasons.length > 0, priority, reasons }
}

function senderName(message) {
  const from = message?.from ?? {}
  return [from.first_name, from.last_name].filter(Boolean).join(' ') || from.username || 'Unknown sender'
}

export function telegramMessageToCard(message, options = {}) {
  const classification = classifyTelegramMessage(message, options)
  if (!classification.actionable) return null
  const chat = message.chat ?? {}
  const createdAt = Number.isFinite(message.date) ? message.date * 1000 : Date.now()
  return {
    id: `${chat.id ?? 'demo'}:${message.message_id ?? createdAt}`,
    chatId: chat.id ?? 'demo',
    messageId: message.message_id ?? null,
    chatTitle: chat.title ?? chat.username ?? 'Telegram chat',
    sender: senderName(message),
    text: String(message.text ?? message.caption ?? '').trim(),
    createdAt,
    priority: classification.priority,
    reasons: classification.reasons,
    status: 'open',
    snoozedUntil: null,
    claimedAt: null,
    lastAction: null,
  }
}

export function outboundForAction(action, payload = {}) {
  if (action === 'claim') return 'On it.'
  if (action === 'reply') {
    const reply = String(payload.replyText ?? '').trim()
    if (!ALLOWED_REPLIES.includes(reply)) throw new Error('Reply is not in the allowed list')
    return reply
  }
  return null
}

export class AckQueueStore {
  constructor(options = {}) {
    this.now = options.now ?? (() => Date.now())
    this.cards = new Map()
    this.offset = 0
    this.outbound = []
    this.dataFile = options.dataFile ?? null
    this.fs = options.fs ?? null
    if (this.dataFile && this.fs) this.load()
  }

  load() {
    try {
      const raw = this.fs.readFileSync(this.dataFile, 'utf8')
      const parsed = JSON.parse(raw)
      this.offset = Number(parsed.offset ?? 0)
      this.outbound = Array.isArray(parsed.outbound) ? parsed.outbound : []
      for (const card of parsed.cards ?? []) this.cards.set(card.id, card)
    } catch {
      // Missing or corrupt state starts empty; the next save rewrites it.
    }
  }

  save() {
    if (!this.dataFile || !this.fs) return
    const payload = JSON.stringify(
      { offset: this.offset, outbound: this.outbound.slice(-100), cards: [...this.cards.values()] },
      null,
      2,
    )
    this.fs.mkdirSync(new URL('.', `file://${this.dataFile}`).pathname, { recursive: true })
    this.fs.writeFileSync(this.dataFile, payload)
  }

  ingestMessage(message, options = {}) {
    const card = telegramMessageToCard(message, options)
    if (!card) return null
    if (!this.cards.has(card.id)) {
      this.cards.set(card.id, card)
      this.save()
    }
    return this.cards.get(card.id)
  }

  listQueue(at = this.now()) {
    return [...this.cards.values()]
      .filter(card => card.status === 'open' || card.status === 'claimed')
      .filter(card => !card.snoozedUntil || card.snoozedUntil <= at)
      .sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt)
  }

  getCard(id) {
    return this.cards.get(id) ?? null
  }

  applyAction(id, action, payload = {}) {
    const card = this.getCard(id)
    if (!card) throw new Error('Card not found')
    const outboundText = outboundForAction(action, payload)
    const at = this.now()

    if (action === 'claim') {
      card.status = 'claimed'
      card.claimedAt = at
      card.snoozedUntil = null
    } else if (action === 'reply') {
      card.status = card.status === 'claimed' ? 'claimed' : 'open'
    } else if (action === 'snooze') {
      const minutes = Math.min(120, Math.max(1, Number(payload.snoozeMinutes ?? 15)))
      card.snoozedUntil = at + minutes * 60_000
      card.status = 'open'
    } else if (action === 'done') {
      card.status = 'done'
      card.snoozedUntil = null
    } else {
      throw new Error('Unknown action')
    }

    card.lastAction = { action, at, outboundText }
    if (outboundText) this.outbound.push({ cardId: card.id, text: outboundText, at })
    this.save()
    return { card, outboundText }
  }

  stats(at = this.now()) {
    const cards = [...this.cards.values()]
    return {
      open: cards.filter(card => card.status === 'open' && (!card.snoozedUntil || card.snoozedUntil <= at)).length,
      claimed: cards.filter(card => card.status === 'claimed').length,
      snoozed: cards.filter(card => card.snoozedUntil && card.snoozedUntil > at && card.status !== 'done').length,
      done: cards.filter(card => card.status === 'done').length,
      total: cards.length,
    }
  }
}

export function demoMessages(now = Date.now()) {
  return [
    {
      message_id: 101,
      date: Math.floor((now - 2 * 60_000) / 1000),
      chat: { id: -1001, title: 'Maintenance Team', type: 'supergroup' },
      from: { first_name: 'Deniz' },
      text: 'Pump 3 is down. Can someone check it today?',
    },
    {
      message_id: 102,
      date: Math.floor((now - 9 * 60_000) / 1000),
      chat: { id: -1001, title: 'Maintenance Team', type: 'supergroup' },
      from: { first_name: 'Mert' },
      text: 'The gate sensor shows an error again. Please send a photo if you are nearby.',
    },
    {
      message_id: 103,
      date: Math.floor((now - 18 * 60_000) / 1000),
      chat: { id: -1002, title: 'Support Desk', type: 'supergroup' },
      from: { first_name: 'Elif' },
      text: 'Who can review the urgent invoice before noon?',
    },
    {
      message_id: 104,
      date: Math.floor((now - 24 * 60_000) / 1000),
      chat: { id: -1002, title: 'Support Desk', type: 'supergroup' },
      from: { first_name: 'Can' },
      text: 'Lunch is ready in the break room.',
    },
  ]
}
