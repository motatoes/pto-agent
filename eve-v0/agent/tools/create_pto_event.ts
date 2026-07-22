import { defineTool } from "eve/tools";
import { z } from "zod";

const TIME_ZONE = process.env.TIME_ZONE ?? "America/Los_Angeles";

function requiredEnv(name: string): string {
  const value = process.env[name];

  if (!value) {
    throw new Error(`Missing ${name}`);
  }

  return value;
}

async function getGoogleAccessToken(): Promise<string> {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: requiredEnv("GOOGLE_CLIENT_ID"),
      client_secret: requiredEnv("GOOGLE_CLIENT_SECRET"),
      refresh_token: requiredEnv("GOOGLE_REFRESH_TOKEN"),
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

export default defineTool({
  description: "Create an all-day PTO event on the user's Google Calendar.",
  inputSchema: z.object({
    summary: z.string().default("PTO"),
    startDate: z.string().describe("All-day event start date in YYYY-MM-DD format."),
    endDateExclusive: z
      .string()
      .describe("Exclusive all-day event end date in YYYY-MM-DD format."),
    timeZone: z.string().optional(),
  }),
  async execute(input) {
    const accessToken = await getGoogleAccessToken();
    const calendarId = encodeURIComponent(process.env.GOOGLE_CALENDAR_ID ?? "primary");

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
          description: "Created by PTO Eve agent.",
          start: {
            date: input.startDate,
            timeZone: input.timeZone ?? TIME_ZONE,
          },
          end: {
            date: input.endDateExclusive,
            timeZone: input.timeZone ?? TIME_ZONE,
          },
        }),
      },
    );

    if (!response.ok) {
      throw new Error(`Failed to create Google Calendar event: ${await response.text()}`);
    }

    const event = (await response.json()) as { htmlLink?: string; id?: string };

    return {
      ok: true,
      id: event.id,
      link: event.htmlLink,
    };
  },
});
