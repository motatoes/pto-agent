import { connectSession, OpenComputer, type Event } from "@opencomputer/sdk";

try {
  process.loadEnvFile(".env");
} catch (error) {
  const maybeFileError = error as { code?: string };

  if (maybeFileError.code !== "ENOENT") {
    throw error;
  }
}

const {
  GOOGLE_ACCESS_TOKEN,
  GOOGLE_CALENDAR_ID = "primary",
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  GOOGLE_REFRESH_TOKEN,
  OPENAI_API_KEY,
  OPENCOMPUTER_API_KEY,
  TIME_ZONE = "America/Los_Angeles",
} = process.env;

function requiredEnv(name: string, value: string | undefined): string {
  if (!value) {
    throw new Error(`Missing ${name}`);
  }

  return value;
}

const oc = new OpenComputer({
  apiKey: requiredEnv("OPENCOMPUTER_API_KEY", OPENCOMPUTER_API_KEY),
});

const today = new Date().toISOString().slice(0, 10);

const agentConfig = {
  name: "pto-agent2",
  runtime: "codex",
  model: "openai/gpt-5",
  prompt: `You are a PTO agent. Users request time off from you.

You do not directly access Google Calendar. Instead, decide whether the request is clear enough.
If details are missing, ask one concise question.

If the request is clear enough to book, emit exactly one JSON object and no prose:
{
  "action": "create_pto_event",
  "summary": "PTO",
  "startDate": "YYYY-MM-DD",
  "endDateExclusive": "YYYY-MM-DD",
  "timeZone": "${TIME_ZONE}"
}

For all-day PTO, Google Calendar uses an exclusive end date. For example, PTO on Thursday and Friday starts Thursday and ends Saturday.
Today is ${today}. The user's time zone is ${TIME_ZONE}.`,
  key: requiredEnv("OPENAI_API_KEY", OPENAI_API_KEY),
  limits: { turns: 4, turnSeconds: 600 },
} as const;

async function findAgentByName(name: string) {
  let cursor: string | undefined;

  do {
    const page = await oc.agents.list({ cursor });
    const agent = page.data.find((item) => item.name === name);

    if (agent) {
      return agent;
    }

    cursor = page.nextCursor ?? undefined;
  } while (cursor);

  return undefined;
}

const existingAgent = await findAgentByName(agentConfig.name);

if (existingAgent && existingAgent.runtime !== agentConfig.runtime) {
  throw new Error(
    `Agent "${agentConfig.name}" already exists with runtime "${existingAgent.runtime}". ` +
      `Runtime cannot be updated to "${agentConfig.runtime}"; use a new agent name.`,
  );
}

const agent = existingAgent
  ? await oc.agents.update(existingAgent.id, {
      prompt: agentConfig.prompt,
      model: agentConfig.model,
      key: agentConfig.key,
      limits: agentConfig.limits,
    })
  : await oc.agents.create(agentConfig);

console.log(
  `${existingAgent ? "Updated" : "Created"} agent: ${agent.name} (${agent.id})`,
);

const session = await oc.sessions.create({
  agent: agent.id,
  input: "Please book some time off for me on thursday and friday",
});

type PtoCalendarAction = {
  action: "create_pto_event";
  summary: string;
  startDate: string;
  endDateExclusive: string;
  timeZone?: string;
};

function isPtoCalendarAction(value: unknown): value is PtoCalendarAction {
  if (!value || typeof value !== "object") {
    return false;
  }

  const candidate = value as Record<string, unknown>;

  return (
    candidate.action === "create_pto_event" &&
    typeof candidate.summary === "string" &&
    typeof candidate.startDate === "string" &&
    typeof candidate.endDateExclusive === "string" &&
    (candidate.timeZone === undefined || typeof candidate.timeZone === "string")
  );
}

function parseCalendarAction(text: string): PtoCalendarAction | undefined {
  const fencedJson = /```json\s*([\s\S]*?)\s*```/.exec(text)?.[1];
  const candidate = fencedJson ?? text;

  try {
    const parsed = JSON.parse(candidate);
    return isPtoCalendarAction(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

async function getGoogleAccessToken(): Promise<string> {
  if (GOOGLE_ACCESS_TOKEN) {
    return GOOGLE_ACCESS_TOKEN;
  }

  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_REFRESH_TOKEN) {
    throw new Error(
      "Missing Google credentials. Set GOOGLE_ACCESS_TOKEN, or set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REFRESH_TOKEN.",
    );
  }

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET,
      refresh_token: GOOGLE_REFRESH_TOKEN,
      grant_type: "refresh_token",
    }),
  });

  if (!response.ok) {
    throw new Error(`Failed to refresh Google access token: ${await response.text()}`);
  }

  const body = (await response.json()) as { access_token?: string };

  if (!body.access_token) {
    throw new Error("Google token response did not include access_token");
  }

  return body.access_token;
}

async function createGoogleCalendarEvent(action: PtoCalendarAction): Promise<string> {
  const accessToken = await getGoogleAccessToken();
  const calendarId = encodeURIComponent(GOOGLE_CALENDAR_ID);

  const response = await fetch(
    `https://www.googleapis.com/calendar/v3/calendars/${calendarId}/events`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        summary: action.summary,
        description: "Created by pto-agent.",
        start: {
          date: action.startDate,
          timeZone: action.timeZone ?? TIME_ZONE,
        },
        end: {
          date: action.endDateExclusive,
          timeZone: action.timeZone ?? TIME_ZONE,
        },
        transparency: "opaque",
      }),
    },
  );

  if (!response.ok) {
    throw new Error(`Failed to create Google Calendar event: ${await response.text()}`);
  }

  const body = (await response.json()) as { htmlLink?: string; id?: string };
  return body.htmlLink ?? body.id ?? "created";
}

function render(event: Event): void {
  switch (event.type) {
    case "agent.message":
      console.log(`Agent: ${event.body.text}`);
      break;

    case "user.message":
      console.log(`User: ${event.body.text}`);
      break;

    case "tool.call":
      console.log(`Tool call: ${event.body.tool}`);
      break;

    case "exec.completed":
      console.log(
        `Command completed (${event.body.exitCode}): ${event.body.command}`,
      );
      break;

    case "turn.started":
      console.log(`Turn started: ${event.body.turnId}`);
      break;

    case "turn.completed":
      console.log(`Turn completed: ${event.body.yieldReason}`);
      break;

    case "preview.url":
      console.log(`Preview URL: ${event.body.url}`);
      break;

    default:
      console.log(event.type, event.body);
  }
}

const live = await connectSession({
  sessionId: session.id,
  clientToken: session.clientToken,
});

let calendarAction: PtoCalendarAction | undefined;

for await (const event of live.events({ level: "progress" })) {
  render(event); // reconnects from the last seq automatically

  if (event.type === "agent.message") {
    calendarAction = parseCalendarAction(event.body.text) ?? calendarAction;
  }

  if (event.type === "turn.completed") {
    if (event.body.yieldReason === "completed" && calendarAction) {
      const calendarEvent = await createGoogleCalendarEvent(calendarAction);
      console.log(`Calendar event created: ${calendarEvent}`);
    }

    break;
  }
}
