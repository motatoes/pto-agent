# Eve PTO Agent

PTO booking experiment using the Eve filesystem-first agent framework.

## Structure

```text
agent/
  agent.ts
  instructions.md
  channels/slack.ts
  tools/create_pto_event.ts
```

The agent behavior lives in `agent/instructions.md`. The Google Calendar side effect lives in the typed Eve tool at `agent/tools/create_pto_event.ts`.

## Setup

```bash
npm install
cp .env.example .env
```

Fill in `.env` with OpenAI, Slack, and Google Calendar credentials.

## Run

```bash
npm run dev
```

Useful Eve commands:

```bash
npm run info
npm run build
npm start
```

## Notes

- The Slack channel is declared in `agent/channels/slack.ts` using Eve's built-in `slackChannel`.
- The Calendar tool uses `GOOGLE_REFRESH_TOKEN` to mint short-lived access tokens server-side.
- `GOOGLE_CALENDAR_ID=primary` targets the authenticated user's primary calendar.
