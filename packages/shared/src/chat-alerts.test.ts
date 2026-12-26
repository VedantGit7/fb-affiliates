import { describe, expect, it } from 'vitest';
import {
  ALERT_CATEGORIES,
  alertUrlProblem,
  discordBody,
  slackBody,
  TELEGRAM_TOKEN,
  telegramHtml,
} from './chat-alerts';

describe('alert addresses', () => {
  it.each([
    ['SLACK', 'https://hooks.slack.com/services/T000/B000/abcDEF', true],
    ['SLACK', 'https://discord.com/api/webhooks/1/a', false],
    ['SLACK', 'http://hooks.slack.com/services/T000/B000/abc', false],
    ['SLACK', 'https://hooks.slack.com.evil.example/services/T/B/a', false],
    ['SLACK', 'https://x@hooks.slack.com/services/T/B/a', false],
    ['SLACK', 'https://hooks.slack.com:8443/services/T/B/a', false],
    ['DISCORD', 'https://discord.com/api/webhooks/123/ab-c_D', true],
    ['DISCORD', 'https://discord.com/api/v10/webhooks/123/ab', true],
    ['DISCORD', 'https://discord.com/api/users/@me', false],
    ['DISCORD', 'http://127.0.0.1:4010/discord', false],
    ['DISCORD', 'nonsense', false],
  ] as const)('%s %s: %s', (kind, url, ok) => {
    expect(alertUrlProblem(kind, url, {}) === null).toBe(ok);
  });
  it('takes a local stand-in only when it is listed', () => {
    const env = { ALERT_EXTRA_HOSTS: '127.0.0.1:4010' };
    expect(alertUrlProblem('SLACK', 'http://127.0.0.1:4010/chat/slack/a', env)).toBeNull();
    expect(alertUrlProblem('SLACK', 'http://127.0.0.1:5432/', env)).not.toBeNull();
  });
  it('leaves personal reminders out', () => {
    expect(ALERT_CATEGORIES).toContain('fraud');
    expect(ALERT_CATEGORIES).not.toContain('tasks');
    expect(ALERT_CATEGORIES).not.toContain('new_commission');
  });
});

describe('formats cannot be abused by what people typed', () => {
  const evil = {
    title: 'New <!channel> *partner*\n@everyone',
    body: '<https://evil.example|click> [a](https://evil.example) & `x`',
    link: 'https://partners.example/admin/partners/1',
  };
  it('Slack', () => {
    const { text } = slackBody(evil) as { text: string };
    expect(text).not.toContain('<!channel>');
    expect(text).not.toContain('<https://evil');
    expect(text.match(/<[^>]*>/g)).toEqual(['<https://partners.example/admin/partners/1|Open>']);
    expect(text.split('\n')[0]).toContain('@everyone');
  });
  it('Discord', () => {
    const b = discordBody(evil) as { content: string; allowed_mentions: unknown };
    expect(b.allowed_mentions).toEqual({ parse: [] });
    expect(b.content).toContain('\\<\\!channel'.replace('\\!', '!'));
    expect(b.content).not.toMatch(/(^|[^\\])\[a\]/);
    expect((discordBody({ title: 'x'.repeat(5000) }).content as string).length).toBe(2000);
  });
  it('Telegram', () => {
    expect(telegramHtml({ ...evil, title: '<a href="x">' })).toBe(
      '<b>&lt;a href="x"&gt;</b>\n&lt;https://evil.example|click&gt; [a](https://evil.example) &amp; `x`\n<a href="https://partners.example/admin/partners/1">Open in the portal</a>',
    );
  });
});

it('knows a bot token', () => {
  expect(TELEGRAM_TOKEN.test(`123456789:${'A'.repeat(35)}`)).toBe(true);
  expect(TELEGRAM_TOKEN.test('123456789/../x')).toBe(false);
});
