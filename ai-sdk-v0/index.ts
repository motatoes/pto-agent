import { openai } from "@ai-sdk/openai";
import { App } from "@slack/bolt";
import { generateText, stepCountIs, tool } from "ai";
import { z } from "zod";

process.loadEnvFile(".env");

const {
  GOOGLE_CALENDAR_ID = "primary",
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  GOOGLE_REFRESH_TOKEN,
  SLACK_APP_TOKEN,
  SLACK_BOT_TOKEN,
  TIME_ZONE = "America/Los_Angeles",
} = process.env;

function requiredEnv(name: string, value: string | undefined): string {
  if (!value) {
    throw new Error(`Missing ${name}`);
  }

  return value;
}

const app = new App({
  token: requiredEnv("SLACK_BOT_TOKEN", SLACK_BOT_TOKEN),
  socketMode: true,
  appToken: requiredEnv("SLACK_APP_TOKEN", SLACK_APP_TOKEN),
});

type ConversationMessage = {
  role: "user" | "assistant";
  content: string;
};

const conversations = new Map<string, ConversationMessage[]>();
const maxHistoryMessages = 12;

function stripSlackMentions(text: string): string {
  return text.replace(/<@[A-Z0-9]+>/g, "").trim();
}

function conversationKey(channel: string, threadTs: string): string {
  return `${channel}:${threadTs}`;
}

function renderConversation(messages: ConversationMessage[]): string {
  return messages
    .map((message) => `${message.role === "user" ? "User" : "Assistant"}: ${message.content}`)
    .join("\n");
}

async function getGoogleAccessToken() {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: requiredEnv("GOOGLE_CLIENT_ID", GOOGLE_CLIENT_ID),
      client_secret: requiredEnv("GOOGLE_CLIENT_SECRET", GOOGLE_CLIENT_SECRET),
      refresh_token: requiredEnv("GOOGLE_REFRESH_TOKEN", GOOGLE_REFRESH_TOKEN),
      grant_type: "refresh_token",
    }),
  });

  if (!response.ok) {
    throw new Error(await response.text());
  }

  const body = (await response.json()) as { access_token?: string };

  if (!body.access_token) {
    throw new Error("Google token response did not include access_token");
  }

  return body.access_token;
}

async function createCalendarEvent(input: {
  summary: string;
  startDate: string;
  endDateExclusive: string;
  timeZone?: string;
}) {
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
        summary: input.summary,
        description: "Created by PTO Slack agent.",
        start: {
          date: input.startDate,
          timeZone: input.timeZone || TIME_ZONE,
        },
        end: {
          date: input.endDateExclusive,
          timeZone: input.timeZone || TIME_ZONE,
        },
      }),
    },
  );

  if (!response.ok) {
    throw new Error(await response.text());
  }

  return (await response.json()) as { htmlLink?: string; id?: string };
}

async function handlePtoMessage({
  channel,
  say,
  text,
  threadTs,
}: {
  channel: string;
  say: (message: { text: string; thread_ts: string }) => Promise<unknown>;
  text: string;
  threadTs: string;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const key = conversationKey(channel, threadTs);
  const history = conversations.get(key) ?? [];
  const userText = stripSlackMentions(text);

  history.push({ role: "user", content: userText });

  const result = await generateText({
    model: openai("gpt-4.1"),
    system: `You are a PTO assistant in Slack.
Today is ${today}.
Time zone is ${TIME_ZONE}.

If the user asks for PTO and the dates are clear, call createPtoCalendarEvent.
For all-day Google Calendar events, endDateExclusive must be the day after the final PTO day.
If details are missing, ask one concise clarifying question.
When the calendar event is created, tell the user it is booked and include the returned link if present.`,
    prompt: `Conversation so far:
${renderConversation(history)}

Respond to the latest user message.`,
    tools: {
      createPtoCalendarEvent: tool({
        description:
          "Create an all-day PTO event on the user's Google Calendar after the PTO dates are clear.",
        inputSchema: z.object({
          summary: z.string().default("PTO"),
          startDate: z.string().describe("YYYY-MM-DD"),
          endDateExclusive: z.string().describe("YYYY-MM-DD, exclusive end"),
          timeZone: z.string().optional(),
        }),
        execute: async (input) => {
          const event = await createCalendarEvent(input);

          return {
            ok: true,
            link: event.htmlLink,
            id: event.id,
          };
        },
      }),
    },
    stopWhen: stepCountIs(3),
  });

  const responseText = result.text || "Done.";

  history.push({ role: "assistant", content: responseText });
  conversations.set(key, history.slice(-maxHistoryMessages));

  await say({
    text: responseText,
    thread_ts: threadTs,
  });
}

app.event("app_mention", async ({ event, say }) => {
  if (!("text" in event) || !("channel" in event) || !("ts" in event)) {
    return;
  }

  await handlePtoMessage({
    channel: event.channel,
    say,
    text: event.text,
    threadTs: event.thread_ts ?? event.ts,
  });
});

app.message(async ({ message, say }) => {
  if (
    !("text" in message) ||
    !("channel" in message) ||
    !("thread_ts" in message) ||
    "bot_id" in message
  ) {
    return;
  }

  const key = conversationKey(message.channel, message.thread_ts);

  if (!conversations.has(key)) {
    return;
  }

  await handlePtoMessage({
    channel: message.channel,
    say,
    text: message.text,
    threadTs: message.thread_ts,
  });
});

await app.start();
console.log("PTO Slack agent running in Socket Mode");
