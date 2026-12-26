import { MAILPIT_URL } from './env';

interface MailpitMessage {
  ID: string;
  Subject: string;
  Created: string;
  To: { Address: string }[];
}

/** Wait for the newest email to `to` received after `since`, and return it. */
export async function waitForEmail(to: string, since: Date, timeoutMs = 10_000): Promise<MailpitMessage> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}&limit=5`);
    const data = (await res.json()) as { messages: MailpitMessage[] };
    const msg = data.messages.find((m) => new Date(m.Created) >= since);
    if (msg) return msg;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`no email to ${to} within ${timeoutMs} ms`);
}

/** True if no email to `to` arrives after `since` within `waitMs`. */
export async function noEmail(to: string, since: Date, waitMs = 2_000): Promise<boolean> {
  try {
    await waitForEmail(to, since, waitMs);
    return false;
  } catch {
    return true;
  }
}

export function codeFromSubject(subject: string): string {
  const m = subject.match(/\b(\d{6})\b/);
  if (!m) throw new Error(`no code in subject: ${subject}`);
  return m[1];
}

/** The first link in an email that contains `needle` (e.g. "/reset-password/"). */
export async function linkFromEmail(msg: MailpitMessage, needle: string): Promise<string> {
  const res = await fetch(`${MAILPIT_URL}/api/v1/message/${msg.ID}`);
  const data = (await res.json()) as { HTML: string; Text: string };
  const links = [...`${data.HTML} ${data.Text}`.matchAll(/https?:\/\/[^\s"'<>]+/g)].map((m) =>
    m[0].replaceAll('&amp;', '&'),
  );
  const link = links.find((l) => l.includes(needle));
  if (!link) throw new Error(`no link containing ${needle} in email ${msg.Subject}`);
  return link;
}
