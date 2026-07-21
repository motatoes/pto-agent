# PTO Agent

Prototype PTO booking agent using OpenComputer Agent Sessions and Google Calendar.

The agent interprets a PTO request, emits a structured calendar action, and the local Node script creates the Google Calendar event with host-side OAuth credentials.

## Setup

```bash
npm install
cp .env.example .env
```

Fill in `.env`:

```bash
OPENCOMPUTER_API_KEY=
OPENAI_API_KEY=

GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_REFRESH_TOKEN=
GOOGLE_CALENDAR_ID=primary
TIME_ZONE=America/Los_Angeles
```

## Run

```bash
npm start
```

The script creates or updates the OpenComputer agent named `pto-agent2`, starts a session, streams progress events, and creates a Google Calendar event when the agent returns a `create_pto_event` action.
