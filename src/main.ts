import {
  CreateStartUpPageContainer,
  OsEventTypeList,
  RebuildPageContainer,
  TextContainerProperty,
  TextContainerUpgrade,
  waitForEvenAppBridge,
} from '@evenrealities/even_hub_sdk'

type CardStatus = 'open' | 'claimed' | 'done'

interface QueueCard {
  id: string
  chatId: string | number
  messageId: number | null
  chatTitle: string
  sender: string
  text: string
  createdAt: number
  priority: number
  reasons: string[]
  status: CardStatus
  snoozedUntil: number | null
}

interface QueueStats {
  open: number
  claimed: number
  snoozed: number
  done: number
  total: number
}

interface ActionItem {
  label: string
  action: 'claim' | 'reply' | 'snooze' | 'done' | 'back'
  replyText?: string
  snoozeMinutes?: number
}

const ACTIONS: ActionItem[] = [
  { label: 'Claim  -  On it.', action: 'claim' },
  { label: 'Reply  -  Need 10 minutes.', action: 'reply', replyText: 'Need 10 minutes.' },
  { label: 'Reply  -  Please send a photo.', action: 'reply', replyText: 'Please send a photo.' },
  { label: 'Snooze 15 minutes', action: 'snooze', snoozeMinutes: 15 },
  { label: 'Done', action: 'done' },
]

const DEFAULT_API_URL = 'http://127.0.0.1:8787'
const API_URL_KEY = 'ackqueue-api-url'
const TOKEN_KEY = 'ackqueue-pairing-token'

const els = {
  connectionStatus: document.querySelector<HTMLElement>('#connectionStatus')!,
  queueSummary: document.querySelector<HTMLElement>('#queueSummary')!,
  gOpenCount: document.querySelector<HTMLElement>('#gOpenCount')!,
  gCard: document.querySelector<HTMLElement>('#gCard')!,
  gKicker: document.querySelector<HTMLElement>('#gKicker')!,
  gTitle: document.querySelector<HTMLElement>('#gTitle')!,
  gMessage: document.querySelector<HTMLElement>('#gMessage')!,
  gMeta: document.querySelector<HTMLElement>('#gMeta')!,
  gActions: document.querySelector<HTMLElement>('#gActions')!,
  gFooter: document.querySelector<HTMLElement>('#gFooter')!,
  queueList: document.querySelector<HTMLElement>('#queueList')!,
  toast: document.querySelector<HTMLElement>('#toast')!,
  apiUrl: document.querySelector<HTMLInputElement>('#apiUrl')!,
  pairingToken: document.querySelector<HTMLInputElement>('#pairingToken')!,
  demoText: document.querySelector<HTMLTextAreaElement>('#demoText')!,
}

let apiUrl = localStorage.getItem(API_URL_KEY) || import.meta.env.VITE_ACKQUEUE_API_URL || DEFAULT_API_URL
let pairingToken = localStorage.getItem(TOKEN_KEY) || ''
let cards: QueueCard[] = []
let stats: QueueStats = { open: 0, claimed: 0, snoozed: 0, done: 0, total: 0 }
let selectedIndex = 0
let actionIndex = 0
let mode: 'card' | 'actions' = 'card'
let connection: 'connecting' | 'online' | 'offline' = 'connecting'
let toast = ''
let toastUntil = 0
let bridge: Awaited<ReturnType<typeof waitForEvenAppBridge>> | null = null
let glassesReady = false
let lastGlassesSignature = ''

els.apiUrl.value = apiUrl
els.pairingToken.value = pairingToken

function sanitizeForGlasses(value: string, maxLength = 220): string {
  const cleaned = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, '-')
    .replace(/[^\x20-\x7E\n]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 3).trim()}...` : cleaned
}

function ageLabel(createdAt: number): string {
  const minutes = Math.max(0, Math.floor((Date.now() - createdAt) / 60_000))
  if (minutes < 1) return 'JUST NOW'
  if (minutes === 1) return '1 MIN AGO'
  if (minutes < 60) return `${minutes} MIN AGO`
  const hours = Math.floor(minutes / 60)
  return hours === 1 ? '1 HOUR AGO' : `${hours} HOURS AGO`
}

function priorityLabel(card: QueueCard): string {
  if (card.status === 'claimed') return 'CLAIMED'
  if (card.priority >= 3) return 'URGENT'
  if (card.priority === 2) return 'NEEDS REPLY'
  return 'ACTION'
}

function currentCard(): QueueCard | null {
  if (cards.length === 0) return null
  selectedIndex = Math.min(Math.max(selectedIndex, 0), cards.length - 1)
  return cards[selectedIndex]
}

function cardLines(card: QueueCard | null): { kicker: string; title: string; message: string; meta: string } {
  if (connection === 'offline' && !card) {
    return {
      kicker: 'OFFLINE',
      title: 'Backend unavailable',
      message: 'AckQueue will keep retrying. Check the phone setup and backend URL.',
      meta: 'No message was lost on the backend.',
    }
  }
  if (!card) {
    return {
      kicker: 'ALL CLEAR',
      title: 'No action needed',
      message: 'New Telegram messages that need a reply will appear here.',
      meta: 'Tap refreshes. 2x tap exits.',
    }
  }
  return {
    kicker: `${priorityLabel(card)}  |  ${ageLabel(card.createdAt)}`,
    title: sanitizeForGlasses(card.chatTitle, 42),
    message: sanitizeForGlasses(card.text, 165),
    meta: `From ${sanitizeForGlasses(card.sender, 28)}  |  Card ${selectedIndex + 1} of ${cards.length}`,
  }
}

function renderDom(): void {
  const card = currentCard()
  const lines = cardLines(card)
  els.connectionStatus.textContent = connection === 'online' ? 'Backend online' : connection === 'offline' ? 'Backend offline' : 'Connecting'
  els.queueSummary.textContent = cards.length === 1 ? '1 card waiting' : `${cards.length} cards waiting`
  els.gOpenCount.textContent = `${stats.open + stats.claimed} ACTIVE`
  els.gKicker.textContent = lines.kicker
  els.gTitle.textContent = lines.title
  els.gMessage.textContent = lines.message
  els.gMeta.textContent = lines.meta
  els.gCard.style.display = mode === 'card' ? 'block' : 'none'
  els.gActions.classList.toggle('is-open', mode === 'actions')
  els.gActions.innerHTML = ACTIONS.map(
    (item, index) => `<div class="g-action ${index === actionIndex ? 'is-selected' : ''}">${index === actionIndex ? '&gt; ' : '&nbsp;&nbsp;'}${item.label}</div>`,
  ).join('')
  els.gFooter.textContent =
    Date.now() < toastUntil && toast
      ? toast
      : mode === 'actions'
        ? 'Scroll: choose  ·  Tap: send  ·  2x tap: back'
        : 'Scroll: next  ·  Tap: actions  ·  2x tap: exit'
  els.queueList.innerHTML = cards
    .map(
      (item, index) => `<div class="queue-item"><strong>${index + 1}. ${sanitizeForGlasses(item.chatTitle, 48)} · ${priorityLabel(item)}</strong><span>${sanitizeForGlasses(item.text, 150)}</span></div>`,
    )
    .join('')
  els.toast.textContent = toast
}

function glassesContainers() {
  const card = currentCard()
  const lines = cardLines(card)
  const openCount = stats.open + stats.claimed
  const statusText = connection === 'offline' ? 'OFFLINE' : `${openCount} ACTIVE`
  const footerText =
    Date.now() < toastUntil && toast
      ? sanitizeForGlasses(toast, 72)
      : mode === 'actions'
        ? 'Scroll choose   Tap send   2x back'
        : 'Scroll next   Tap actions   2x exit'

  const header = new TextContainerProperty({
    xPosition: 16,
    yPosition: 10,
    width: 544,
    height: 42,
    borderWidth: 1,
    borderColor: 9,
    borderRadius: 8,
    paddingLength: 8,
    containerID: 1,
    containerName: 'header',
    content: 'ACKQUEUE',
    textColor: 4,
    zOrderIndex: 1,
    isEventCapture: 0,
  })
  const status = new TextContainerProperty({
    xPosition: 410,
    yPosition: 18,
    width: 126,
    height: 26,
    borderWidth: 0,
    borderColor: 0,
    paddingLength: 2,
    containerID: 2,
    containerName: 'status',
    content: statusText,
    textColor: 3,
    zOrderIndex: 2,
    isEventCapture: 0,
  })
  const main = new TextContainerProperty({
    xPosition: 16,
    yPosition: 64,
    width: 544,
    height: 168,
    borderWidth: 2,
    borderColor: 12,
    borderRadius: 10,
    paddingLength: 14,
    containerID: 3,
    containerName: 'card',
    content:
      mode === 'actions'
        ? ACTIONS.map((item, index) => `${index === actionIndex ? '> ' : '  '}${item.label}`).join('\n')
        : `${lines.kicker}\n${lines.title}\n${lines.message}${lines.message.length > 52 ? '\n' : '\n\n'}${lines.meta}`,
    textColor: 4,
    zOrderIndex: 3,
    isEventCapture: 1,
  })
  const footer = new TextContainerProperty({
    xPosition: 16,
    yPosition: 242,
    width: 544,
    height: 32,
    borderWidth: 1,
    borderColor: 7,
    borderRadius: 8,
    paddingLength: 6,
    containerID: 4,
    containerName: 'footer',
    content: footerText,
    textColor: 2,
    zOrderIndex: 4,
    isEventCapture: 0,
  })
  return [header, status, main, footer]
}

async function renderGlasses(transition = false): Promise<void> {
  if (!bridge || !glassesReady) return
  const containers = glassesContainers()
  const signature = JSON.stringify(containers.map(item => [item.containerID, item.content, item.textColor]))
  if (signature === lastGlassesSignature) return
  lastGlassesSignature = signature

  if (transition) {
    const main = containers[2]
    await bridge.textContainerUpgrade(
      new TextContainerUpgrade({ containerID: 3, containerName: 'card', content: main.content, textColor: 2 }),
    )
    await new Promise(resolveDelay => setTimeout(resolveDelay, 70))
  }
  await bridge.rebuildPageContainer(new RebuildPageContainer({ containerTotalNum: containers.length, textObject: containers }))
}

async function renderAll(transition = false): Promise<void> {
  els.gCard.classList.toggle('is-changing', transition)
  renderDom()
  await renderGlasses(transition)
  if (transition) setTimeout(() => els.gCard.classList.remove('is-changing'), 190)
}

function headers(): HeadersInit {
  return pairingToken ? { 'Content-Type': 'application/json', 'X-AckQueue-Token': pairingToken } : { 'Content-Type': 'application/json' }
}

async function refreshQueue(): Promise<void> {
  try {
    const res = await fetch(`${apiUrl.replace(/\/$/, '')}/api/queue`, { headers: headers() })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const payload = (await res.json()) as { cards: QueueCard[]; stats: QueueStats }
    const previousId = currentCard()?.id
    cards = payload.cards
    stats = payload.stats
    connection = 'online'
    const nextIndex = previousId ? cards.findIndex(card => card.id === previousId) : -1
    selectedIndex = nextIndex >= 0 ? nextIndex : Math.min(selectedIndex, Math.max(cards.length - 1, 0))
  } catch {
    connection = 'offline'
  }
  await renderAll()
}

async function sendAction(item: ActionItem): Promise<void> {
  const card = currentCard()
  if (!card || item.action === 'back') {
    mode = 'card'
    await renderAll(true)
    return
  }
  try {
    const res = await fetch(`${apiUrl.replace(/\/$/, '')}/api/actions`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        cardId: card.id,
        action: item.action,
        replyText: item.replyText,
        snoozeMinutes: item.snoozeMinutes,
      }),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    toast =
      item.action === 'claim'
        ? 'Claimed. Sent: On it.'
        : item.action === 'reply'
          ? `Sent: ${item.replyText}`
          : item.action === 'snooze'
            ? 'Snoozed for 15 minutes.'
            : 'Done.'
    toastUntil = Date.now() + 1800
    mode = 'card'
    await refreshQueue()
    await renderAll(true)
  } catch {
    toast = 'Action failed. Backend offline.'
    toastUntil = Date.now() + 2200
    connection = 'offline'
    await renderAll(true)
  }
}

async function onScroll(direction: 1 | -1): Promise<void> {
  if (mode === 'actions') {
    actionIndex = (actionIndex + direction + ACTIONS.length) % ACTIONS.length
  } else if (cards.length > 0) {
    selectedIndex = (selectedIndex + direction + cards.length) % cards.length
  }
  await renderAll(true)
}

async function onTap(): Promise<void> {
  if (mode === 'card') {
    if (!currentCard()) {
      await refreshQueue()
      return
    }
    mode = 'actions'
    actionIndex = 0
    await renderAll(true)
    return
  }
  await sendAction(ACTIONS[actionIndex])
}

async function onDoubleTap(): Promise<void> {
  if (mode === 'actions') {
    mode = 'card'
    await renderAll(true)
    return
  }
  if (bridge) await bridge.shutDownPageContainer(1)
}

async function onLongPress(): Promise<void> {
  if (mode === 'card' && currentCard()) await sendAction(ACTIONS[0])
}

function eventTypeOf(envelope?: { eventType?: OsEventTypeList }): OsEventTypeList | null {
  if (!envelope) return null
  return envelope.eventType ?? OsEventTypeList.CLICK_EVENT
}

async function initBridge(): Promise<void> {
  try {
    bridge = await Promise.race([
      waitForEvenAppBridge(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Bridge timeout')), 1800)),
    ])
    const containers = glassesContainers()
    const result = await bridge.createStartUpPageContainer(
      new CreateStartUpPageContainer({ containerTotalNum: containers.length, textObject: containers }),
    )
    glassesReady = result === 0
    if (!glassesReady) {
      glassesReady = await bridge.rebuildPageContainer(
        new RebuildPageContainer({ containerTotalNum: containers.length, textObject: containers }),
      )
    }
    console.log('AckQueue page created:', glassesReady ? 'success' : `failed (${result})`)
    if (!glassesReady) return
    lastGlassesSignature = JSON.stringify(containers.map(item => [item.containerID, item.content, item.textColor]))
    const unsubscribe = bridge.onEvenHubEvent(event => {
      const types = [eventTypeOf(event.sysEvent), eventTypeOf(event.textEvent), eventTypeOf(event.listEvent)]
      if (types.includes(OsEventTypeList.DOUBLE_CLICK_EVENT)) void onDoubleTap()
      else if (types.includes(OsEventTypeList.LONG_PRESS_EVENT)) void onLongPress()
      else if (types.includes(OsEventTypeList.SCROLL_BOTTOM_EVENT)) void onScroll(1)
      else if (types.includes(OsEventTypeList.SCROLL_TOP_EVENT)) void onScroll(-1)
      else if (types.includes(OsEventTypeList.CLICK_EVENT)) void onTap()
      else if (types.includes(OsEventTypeList.SYSTEM_EXIT_EVENT) || types.includes(OsEventTypeList.ABNORMAL_EXIT_EVENT)) unsubscribe()
    })
  } catch {
    bridge = null
    glassesReady = false
    console.log('AckQueue running in browser preview mode')
  }
}

document.querySelector('#prevBtn')!.addEventListener('click', () => void onScroll(-1))
document.querySelector('#nextBtn')!.addEventListener('click', () => void onScroll(1))
document.querySelector('#tapBtn')!.addEventListener('click', () => void onTap())
document.querySelector('#doubleBtn')!.addEventListener('click', () => void onDoubleTap())
document.querySelector('#claimBtn')!.addEventListener('click', () => void onLongPress())

document.querySelector('#setupForm')!.addEventListener('submit', event => {
  event.preventDefault()
  apiUrl = els.apiUrl.value.trim() || DEFAULT_API_URL
  pairingToken = els.pairingToken.value.trim()
  localStorage.setItem(API_URL_KEY, apiUrl)
  localStorage.setItem(TOKEN_KEY, pairingToken)
  toast = 'Setup saved.'
  toastUntil = Date.now() + 1600
  void refreshQueue()
})

document.querySelector('#demoForm')!.addEventListener('submit', async event => {
  event.preventDefault()
  try {
    const res = await fetch(`${apiUrl.replace(/\/$/, '')}/api/demo/messages`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ text: els.demoText.value, sender: 'Demo User', chatTitle: 'Maintenance Team' }),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    toast = 'Demo message sent.'
    toastUntil = Date.now() + 1600
    await refreshQueue()
  } catch {
    toast = 'Demo message failed. Is the backend running?'
    toastUntil = Date.now() + 2200
    await renderAll()
  }
})

window.addEventListener('keydown', event => {
  if (event.key === 'ArrowDown' || event.key === 'ArrowRight') void onScroll(1)
  if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') void onScroll(-1)
  if (event.key === 'Enter' || event.key === ' ') void onTap()
  if (event.key === 'Escape') void onDoubleTap()
})

async function main(): Promise<void> {
  await renderAll()
  await initBridge()
  await refreshQueue()
  setInterval(() => void refreshQueue(), 3000)
}

void main()
