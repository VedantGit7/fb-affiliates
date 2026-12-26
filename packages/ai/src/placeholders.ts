/**
 * What the AI may not see (SPEC AI-1): partner names and codes, sub-IDs, managers and email
 * addresses are replaced with placeholders such as {{PARTNER_1}} before anything is sent, and put
 * back in the answer. A placeholder the AI made up (one we never sent) fails the answer.
 */

export type PlaceholderKind = 'PARTNER' | 'SUB' | 'MANAGER' | 'EMAIL';

const TOKEN = /\{\{([A-Z]+)_(\d+)\}\}/g;
const EMAIL = /[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+\.[a-z]{2,}/gi;

export class Placeholders {
  private byValue = new Map<string, string>();
  private byToken = new Map<string, string>();
  private counts = new Map<PlaceholderKind, number>();

  /** The placeholder for a value (the same value always gets the same one). */
  add(kind: PlaceholderKind, value: string): string {
    const key = `${kind}\u0000${value}`;
    const known = this.byValue.get(key);
    if (known) return known;
    const n = (this.counts.get(kind) ?? 0) + 1;
    this.counts.set(kind, n);
    const token = `{{${kind}_${n}}}`;
    this.byValue.set(key, token);
    this.byToken.set(token, value);
    return token;
  }

  /** A label with any email address in it replaced. */
  scrub(text: string): string {
    return text.replace(EMAIL, (m) => this.add('EMAIL', m));
  }

  /** The real values behind the placeholders (to look for them in what is sent). */
  values(): string[] {
    return [...this.byToken.values()];
  }

  /** The answer with the real values put back; `unknown` lists placeholders we never sent. */
  restore(text: string): { text: string; unknown: string[] } {
    const unknown: string[] = [];
    const out = text.replace(TOKEN, (m) => {
      const v = this.byToken.get(m);
      if (v === undefined) {
        unknown.push(m);
        return m;
      }
      return v;
    });
    return { text: out, unknown };
  }
}

/** Placeholders and row citations taken out, so their digits are not read as figures. */
export function withoutTokens(text: string): string {
  return text.replace(TOKEN, ' ').replace(/\[R\d+\]/g, ' ');
}

/** The rows an answer cites, such as [R2] → 2. */
export function citedRows(text: string): number[] {
  return [...new Set([...text.matchAll(/\[R(\d+)\]/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
}

/** Email addresses in a text. */
export function emailsIn(text: string): string[] {
  return text.match(EMAIL) ?? [];
}
