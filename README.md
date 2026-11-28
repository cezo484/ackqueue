# AckQueue for Telegram

AckQueue turns actionable Telegram team messages into one calm card on Even Realities G2 glasses. It is built for the Heads Up: Even Realities Hackathon, track **01 · Messaging & News**, with Best Telegram integration as a secondary goal.

The glasses do not show a full Telegram inbox. AckQueue filters for messages that need a person to act: questions, mentions, and keywords such as `urgent`, `down`, `broken`, `error`, `help`, `asap`, and `today`. The user can claim the task, send a short prepared reply, snooze the card, or mark it done from the glasses.

## Demo flow

1. A teammate writes in a Telegram group: “Pump 3 is down. Can someone check it today?”
2. The AckQueue backend classifies the message as actionable and places it in the queue.
3. The G2 app shows one card with priority, chat name, message, sender, age, and queue position.
4. The user taps to open actions and chooses **Claim**.
5. The bot replies “On it.” in Telegram and the card becomes claimed.
6. The user can later choose **Done** to remove the card.

## Run locally

Requirements: Node.js 20 or newer.

```bash
npm install
npm run dev:all
```

This starts:

- Backend: `http://127.0.0.1:8787`
- Even web app and phone preview: `http://127.0.0.1:5173`

Without a Telegram token, the backend runs in demo mode with seeded messages. The phone preview includes a demo-message form and buttons that mirror glasses input.

Run the Even simulator in another terminal:

```bash
npm run simulate
```

On a headless Linux machine:

```bash
npm run simulate:headless
```

The simulator needs the system WebKitGTK library on Linux. On Ubuntu:

```bash
sudo apt-get update
sudo apt-get install -y libwebkit2gtk-4.1-0
```

## Connect a real Telegram bot

1. Create a bot with BotFather.
2. Add the bot to a private demo group.
3. If the bot must see ordinary group messages, turn off privacy mode for the bot or give it the group permission your setup requires.
4. Start the backend with the token in the environment, never in source code:

```bash
TELEGRAM_BOT_TOKEN="..." TELEGRAM_ALLOWED_CHAT_IDS="-1001234567890" npm run backend
```

Optional environment variables are listed in `.env.example`. `ACKQUEUE_PAIRING_TOKEN` protects the queue and action endpoints when the backend is exposed beyond localhost.

## Controls

- Scroll: previous or next card; in the action menu, scroll chooses an action.
- Tap: open actions; in the action menu, tap sends the selected action.
- Double tap: back from actions; on the card screen, open the system exit confirmation.
- Long press: quick Claim from the card screen.

## Architecture

```text
Telegram group
  -> Bot API getUpdates
  -> AckQueue backend (Node.js)
  -> GET /api/queue and POST /api/actions
  -> Even G2 web app (Vite + TypeScript + Even Hub SDK)
  -> Even simulator or G2 glasses
```

Backend endpoints:

- `GET /health`
- `GET /api/queue`
- `POST /api/actions`
- `GET /api/stats`
- `POST /api/demo/messages` in demo mode only

## Privacy boundary

Telegram Bot API does not read a user's personal Telegram chats. AckQueue only works in chats where the bot is present and allowed to see messages. The demo uses a private group. This limit is intentional and is stated here rather than hidden.

The Telegram bot token stays in the backend environment. It is not included in the frontend bundle or the `.ehpk` package.

## Design notes

The G2 display is a 576x288 monochrome green canvas. AckQueue uses a quiet header, one bordered action card, and a short footer hint. Secondary text uses lower brightness, the active card uses the brightest text, and card changes use a short brightness transition so the display feels responsive without visual noise. The phone preview mirrors the same card hierarchy with a dark green glass style.

## Tests

```bash
npm test
npm run build
```

The test suite covers message classification, queue ordering, claim/snooze/done behavior, demo seeding, and the HTTP API.

## Package

```bash
npm run pack
```

This builds the web app and creates `ackqueue.ehpk`. Before packaging for a physical phone and glasses, deploy the backend behind HTTPS and replace the localhost entries in `app.json` with that backend origin. The Even network whitelist and the app backend URL must match.

## What existed before the build period

AckQueue application code in `src/`, `backend/`, and `test/` was written during the hackathon build period. It uses public libraries and platform SDKs that existed before the build: Vite, TypeScript, Even Hub SDK, Even Hub CLI, Even Hub simulator, Node.js, and Telegram Bot API. No pre-existing AckQueue product code was reused.
