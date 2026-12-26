/**
 * Compares the texts in the code with the translation files.
 *
 *   pnpm --filter @fb/i18n extract              what is missing or no longer used, per language
 *   pnpm --filter @fb/i18n extract --missing es   the missing texts as JSON, ready to translate
 *
 * Texts come from tr('…'), tr.rich('…'), tr(… ?? '…') and msg('…') in the portal, and, for texts the
 * server sends ready-made (labels of reports, reasons, errors), from the files in SERVER_TEXTS.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type MessageFormatElement, parse, TYPE } from '@formatjs/icu-messageformat-parser';
import ts from 'typescript';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const web = 'apps/web/src';

/** Screens partners see; the back office stays English */
const PORTAL = [
  `${web}/app/affiliate`,
  `${web}/app/not-found.tsx`,
  `${web}/app/login`,
  `${web}/app/register`,
  `${web}/app/forgot-password`,
  `${web}/app/reset-password`,
  `${web}/app/unsubscribe`,
  `${web}/app/account`,
  `${web}/components`,
];
const NOT_PORTAL = [`${web}/components/admin`];
/** Emails, notifications and the Telegram bot */
const MAIL = [
  'packages/mail/src',
  'apps/connector/src',
  'packages/ingest/src/reviews.ts',
  `${web}/lib/telegram-bot.ts`,
];
/** Where the server's ready-made texts for partners are written */
const SERVER_TEXTS = [
  `${web}/app/api/affiliate`,
  `${web}/app/api/auth`,
  `${web}/app/api/notifications`,
  `${web}/app/api/unsubscribe`,
  `${web}/lib`,
  'packages/api-contract/src',
  'packages/engine/src',
  'packages/identity/src',
  'packages/ingest/src',
  'packages/payouts/src',
  'packages/platforms/src',
  'packages/shared/src',
  'packages/stats/src',
];

export interface Found {
  /** text → first place it was found */
  portal: Map<string, string>;
  mail: Map<string, string>;
  /** Every string in the server's files; sentences with values as `At most {} campaigns` */
  server: Set<string>;
  /** What partner routes answer in so many words: these must be translated */
  answers: Map<string, string>;
}

function files(dir: string): string[] {
  const full = join(root, dir);
  if (/\.tsx?$/.test(dir)) return [full];
  if (!statSync(full, { throwIfNoEntry: false })) return [];
  return readdirSync(full, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f) && !/\.(test|d)\.tsx?$|node_modules|generated/.test(f))
    .map((f) => join(full, f));
}

/** Only for the logs: logger(...).error('…') */
const inLog = (n: ts.Node) =>
  ts.isCallExpression(n.parent) && /^log\.(debug|info|warn|error)$/.test(n.parent.expression.getText());

const isString = (n: ts.Node): n is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral =>
  ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);

function eachNode(file: string, visit: (n: ts.Node, sf: ts.SourceFile) => void) {
  const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const walk = (n: ts.Node) => {
    visit(n, sf);
    ts.forEachChild(n, walk);
  };
  walk(sf);
}

/** `At most ${MAX} campaigns` → "At most {} campaigns" */
const shape = (n: ts.TemplateExpression) =>
  n.head.text + n.templateSpans.map((s) => `{}${s.literal.text}`).join('');
/** Whether the words of a server text are still written somewhere in the server's files */
function stillWritten(key: string, server: Set<string>): boolean {
  if (server.has(key)) return true;
  const words = key.replace(/\{\w+\}/g, ' ').match(/\p{L}{4,}/gu) ?? [];
  const all = [...server];
  return words.every((w) => all.some((s) => s.includes(w)));
}
/** In the partner routes but not for partners: logs, retired endpoints, API-only answers */
const ANSWER_NOT =
  /API error|[Ff]ailed to|endpoint|Logged out|Referral code|Affiliate profile|role required|Invalid or expired token/;

function marked(dirs: string[], not: string[] = []): Map<string, string> {
  const found = new Map<string, string>();
  const skip = not.map((d) => join(root, d));
  for (const f of dirs.flatMap(files)) {
    if (skip.some((s) => f.startsWith(s))) continue;
    eachNode(f, (n, sf) => {
      if (!ts.isCallExpression(n) || !/^(tr|t|msg|tr\.rich)$/.test(n.expression.getText())) return;
      const collect = (a: ts.Node | undefined) => {
        if (!a) return;
        if (isString(a)) {
          const at = `${relative(root, f).replace(/\\/g, '/')}:${sf.getLineAndCharacterOfPosition(a.getStart()).line + 1}`;
          if (!found.has(a.text)) found.set(a.text, at);
        } else if (ts.isConditionalExpression(a)) {
          collect(a.whenTrue);
          collect(a.whenFalse);
        } else if (ts.isBinaryExpression(a)) {
          collect(a.left);
          collect(a.right);
        } else if (ts.isParenthesizedExpression(a)) collect(a.expression);
      };
      collect(n.arguments[0]);
    });
  }
  return found;
}

export function findTexts(): Found {
  const server = new Set<string>();
  const answers = new Map<string, string>();
  const isAnswer = new RegExp(
    `^${web}/app/api/(affiliate|notifications|unsubscribe|auth/(register|join|application))/`,
  );
  for (const f of SERVER_TEXTS.flatMap(files)) {
    const where = relative(root, f).replace(/\\/g, '/');
    eachNode(f, (n) => {
      if (isString(n)) {
        server.add(n.text);
        // A sentence or a phrase of words, not a name, a log line or a header
        if (
          isAnswer.test(where) &&
          /^[A-Z][^:]*[a-z] [^:]+[a-z.]$/.test(n.text) &&
          !ANSWER_NOT.test(n.text) &&
          !inLog(n)
        )
          answers.set(n.text, where);
      } else if (ts.isTemplateExpression(n)) server.add(shape(n));
    });
  }
  // And what the server's files mark for partners themselves, with msg('…')
  for (const [text, where] of marked(SERVER_TEXTS, MAIL)) if (!answers.has(text)) answers.set(text, where);
  return { portal: marked(PORTAL, NOT_PORTAL), mail: marked(MAIL), server, answers };
}

export function readMessages(lang: string, file: 'portal' | 'server' | 'mail'): Record<string, string> {
  return JSON.parse(readFileSync(join(root, 'packages/i18n/messages', lang, `${file}.json`), 'utf8'));
}

/** {placeholders} and <tags> a text has; a translation must have the same ones */
export function slots(text: string): string {
  const names = new Set<string>();
  const walk = (parts: MessageFormatElement[]) => {
    for (const p of parts) {
      if (p.type === TYPE.literal || p.type === TYPE.pound) continue;
      names.add(p.type === TYPE.tag ? `<${p.value}>` : p.value);
      if (p.type === TYPE.tag) walk(p.children);
      else if ('options' in p) for (const o of Object.values(p.options)) walk(o.value);
    }
  };
  if (/\{ /.test(text)) return 'not ICU'; // braces that are part of the sentence
  try {
    walk(parse(text));
  } catch {
    return 'not ICU'; // a text used as it is, with braces of its own
  }
  return [...names].sort().join(' ');
}

/** What is wrong with one language's files; also what the test checks */
export function check(lang: string, found: Found) {
  const server = readMessages(lang, 'server');
  const portal = readMessages(lang, 'portal');
  const mail = readMessages(lang, 'mail');
  const missing = (texts: Map<string, string>, ...have: Record<string, string>[]) =>
    [...texts].filter(([k]) => !have.some((h) => Object.hasOwn(h, k)));
  const all = [...Object.entries(portal), ...Object.entries(server), ...Object.entries(mail)];
  return {
    missing: [
      ...missing(found.portal, portal, server),
      ...missing(found.answers, server, portal),
      ...missing(found.mail, mail, portal, server),
    ],
    unused: [
      ...Object.keys(portal).filter((k) => !found.portal.has(k)),
      ...Object.keys(server).filter((k) => !stillWritten(k, found.server)),
      ...Object.keys(mail).filter((k) => !found.mail.has(k)),
    ],
    wrong: all.filter(([k, v]) => !v.trim() || slots(k) !== slots(v)).map(([k]) => k),
    count: all.length,
  };
}

function report(lang: string, found: Found): number {
  const r = check(lang, found);
  console.log(
    `${lang}: ${r.count} translated, ${r.missing.length} missing, ${r.unused.length} no longer used, ${r.wrong.length} with other placeholders`,
  );
  for (const [k, where] of r.missing) console.log(`  missing  ${JSON.stringify(k)}  (${where})`);
  for (const k of r.unused) console.log(`  unused   ${JSON.stringify(k)}`);
  for (const k of r.wrong) console.log(`  differs  ${JSON.stringify(k)}`);
  return r.missing.length + r.wrong.length;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const found = findTexts();
  const at = process.argv.indexOf('--missing');
  const langs = readdirSync(join(root, 'packages/i18n/messages'));
  if (at > 0) {
    const lang = process.argv[at + 1] as string;
    const out: Record<string, Record<string, string>> = {};
    const server = readMessages(lang, 'server');
    for (const [file, texts] of [
      ['portal', found.portal],
      ['mail', found.mail],
      ['server', found.answers],
    ] as const) {
      const have = { ...readMessages(lang, file), ...(file === 'mail' ? {} : server) };
      out[file] = Object.fromEntries([...texts].filter(([k]) => !Object.hasOwn(have, k)));
    }
    console.log(JSON.stringify(out, null, 2));
  } else {
    const bad = langs.reduce((n, l) => n + report(l, found), 0);
    process.exitCode = bad ? 1 : 0;
  }
}
