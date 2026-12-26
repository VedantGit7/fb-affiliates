/**
 * The refer-a-friend widget as HTML (SPEC RAF-1, BEY-15). Pure, so the API service renders the real
 * one and the admin's settings page renders the preview while staff type.
 *
 * Nothing in it comes from a person's record: friends are numbers ("Friend 3"), never names or
 * emails. Everything is escaped, colours and fonts are checked before they reach the CSS.
 */
import {
  DEFAULT_FRIEND_LOOK,
  type FriendLook,
  type FriendPart,
  type FriendRewardTerms,
  type FriendRules,
  type FriendTextKey,
  fill,
  friendText,
  isColour,
  isFontList,
  rewardCostCents,
  type ShareButton,
} from './friends';

export interface WidgetFriend {
  number: number;
  joinedAt: string;
  state: 'joined' | 'bought' | 'refunded';
}
export interface WidgetReward {
  /** Null: the trader's own reward for joining as a friend */
  friend: number | null;
  terms: FriendRewardTerms;
  state: 'waiting' | 'checking' | 'given' | 'taken_back' | 'rejected';
  readyAt: string;
  code: string | null;
  codeUntil: string | null;
  codeUsed: boolean;
}
/** What the widget shows, and what GET /friends/me answers. */
export interface WidgetView {
  status: 'ok' | 'not_yet' | 'not_available' | 'off';
  language: string;
  currency: string;
  link: string;
  code: string;
  /** Percent off a friend's first purchase with the code, if any */
  welcomePercent: number | null;
  waitDays: number;
  /** One row per set of rewards; no names: every (other) product */
  offers: { products: string[]; mine: FriendRewardTerms | null; friend: FriendRewardTerms | null }[];
  totals: { friends: number; bought: number; waiting: number; given: number };
  friends: WidgetFriend[];
  rewards: WidgetReward[];
}

const esc = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Black or white, whichever reads better on a colour (WCAG contrast). */
export function readableOn(colour: string): '#000000' | '#FFFFFF' {
  const part = (i: number) => {
    const c = Number.parseInt(colour.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const light = 0.2126 * part(1) + 0.7152 * part(3) + 0.0722 * part(5);
  return (light + 0.05) / 0.05 > 1.05 / (light + 0.05) ? '#000000' : '#FFFFFF';
}

/** What the offers of a set of rules are, with product names. */
export function offersOf(rules: FriendRules, names: ReadonlyMap<string, string>): WidgetView['offers'] {
  return rules.rewards
    .filter((r) => r.referrer || r.friend)
    .map((r) => ({
      products: r.productIds.map((id) => names.get(id)).filter((n): n is string => !!n),
      all: r.productIds.length === 0,
      mine: r.referrer,
      friend: r.friend,
    }))
    .filter((r) => r.all || r.products.length)
    .map(({ all: _all, ...r }) => r);
}

export function widgetWords(view: WidgetView, look: FriendLook) {
  const lang = view.language;
  const locale = lang === 'en' ? 'en-GB' : lang;
  const money = (cents: number) =>
    new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: view.currency,
      currencyDisplay: 'narrowSymbol',
      minimumFractionDigits: cents % 100 ? 2 : 0,
    }).format(cents / 100);
  const day = (iso: string) =>
    new Date(iso).toLocaleDateString(locale, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
  const raw = (k: FriendTextKey) => friendText(look, k, lang);
  const reward = (r: FriendRewardTerms | null): string =>
    !r
      ? raw('offer_none')
      : r.kind === 'DISCOUNT'
        ? fill(raw('reward_discount'), { percent: r.percent })
        : fill(raw(r.kind === 'CREDIT' ? 'reward_credit' : 'reward_cash'), { amount: money(r.cents) });
  /** The best of the offers, as "up to …" when they differ */
  const best = (side: 'mine' | 'friend'): string => {
    const all = view.offers.map((o) => o[side]).filter((r): r is FriendRewardTerms => !!r);
    // Compared on a typical challenge, so a percentage and an amount can be put in order
    const top = [...all].sort((a, b) => rewardCostCents(b, 30_000) - rewardCostCents(a, 30_000))[0];
    if (!top) return raw('offer_none');
    const differ = view.offers.some((o) => JSON.stringify(o[side]) !== JSON.stringify(top));
    return differ ? fill(raw('reward_up_to'), { reward: reward(top) }) : reward(top);
  };
  const shared = {
    my_reward: best('mine'),
    friend_reward: best('friend'),
    days: view.waitDays,
    link: view.link,
    code: view.code,
    ...(view.welcomePercent && { percent: view.welcomePercent }),
  };
  const text = (k: FriendTextKey, values: Record<string, string | number> = {}) =>
    fill(raw(k), { ...shared, ...values });
  return { text, reward, day };
}

function shareUrl(b: ShareButton, link: string, message: string, title: string): string {
  const q = encodeURIComponent;
  switch (b) {
    case 'whatsapp':
      return `https://wa.me/?text=${q(message)}`;
    case 'telegram':
      return `https://t.me/share/url?url=${q(link)}&text=${q(message.replace(link, '').trim())}`;
    case 'x':
      return `https://twitter.com/intent/tweet?text=${q(message)}`;
    case 'facebook':
      return `https://www.facebook.com/sharer/sharer.php?u=${q(link)}`;
    case 'email':
      return `mailto:?subject=${q(title)}&body=${q(message)}`;
  }
}
const SHARE_NAME: Record<Exclude<ShareButton, 'email'>, string> = {
  whatsapp: 'WhatsApp',
  telegram: 'Telegram',
  x: 'X',
  facebook: 'Facebook',
};

/** The widget's contents; the page around it only copies and measures (see apps/api friends.ts). */
export function renderFriendWidget(view: WidgetView, look: FriendLook): string {
  const { text, reward, day } = widgetWords(view, look);
  const h = (v: string) => esc(v);
  const copyRow = (label: string, value: string, id: string, help = '') =>
    `<div class="b"><label for="fbw-${id}">${h(label)}</label><div class="row"><input id="fbw-${id}" readonly value="${h(
      value,
    )}"><button type="button" data-copy="fbw-${id}" data-done="${h(text('copied'))}">${h(text('copy'))}</button></div>${help}</div>`;
  const list = (title: string, empty: string, rows: string[]) =>
    `<section><h3>${h(title)}</h3>${rows.length ? `<ul>${rows.join('')}</ul>` : `<p class="m">${h(empty)}</p>`}</section>`;

  const parts: Record<FriendPart, () => string> = {
    intro: () => `<h2>${h(text('title'))}</h2><p>${h(text('intro'))}</p>`,
    link: () => copyRow(text('link_label'), view.link, 'link'),
    code: () =>
      view.code &&
      copyRow(
        text('code_label'),
        view.code,
        'code',
        `<p class="m">${h(
          [text('code_help'), view.welcomePercent ? text('code_welcome') : ''].filter(Boolean).join(' '),
        )}</p>`,
      ),
    share: () =>
      look.share.length
        ? `<div class="b"><span class="l">${h(text('share_label'))}</span><div class="row wrap">${look.share
            .map(
              (b) =>
                `<a class="s" target="_blank" rel="noopener noreferrer" href="${h(
                  shareUrl(b, view.link, text('share_message'), text('title')),
                )}">${h(b === 'email' ? text('share_email') : SHARE_NAME[b])}</a>`,
            )
            .join('')}</div></div>`
        : '',
    steps: () =>
      `<section><h3>${h(text('steps_title'))}</h3><ol>${(['step_1', 'step_2', 'step_3'] as const)
        .map((k) => `<li>${h(text(k))}</li>`)
        .join('')}</ol></section>`,
    offer: () =>
      view.offers.length
        ? `<section><h3>${h(text('offer_title'))}</h3><div class="x"><table><thead><tr><th>${h(
            text('offer_product'),
          )}</th><th>${h(text('offer_mine'))}</th><th>${h(text('offer_friend'))}</th></tr></thead><tbody>${view.offers
            .map(
              (o) =>
                `<tr><td>${h(
                  o.products.length
                    ? o.products.join(', ')
                    : text(view.offers.length > 1 ? 'offer_others' : 'offer_every'),
                )}</td><td>${h(reward(o.mine))}</td><td>${h(reward(o.friend))}</td></tr>`,
            )
            .join('')}</tbody></table></div></section>`
        : '',
    totals: () =>
      `<dl>${(
        [
          ['totals_friends', view.totals.friends],
          ['totals_bought', view.totals.bought],
          ['totals_waiting', view.totals.waiting],
          ['totals_given', view.totals.given],
        ] as const
      )
        .map(([k, n]) => `<div><dt>${h(text(k))}</dt><dd>${n}</dd></div>`)
        .join('')}</dl>`,
    friends: () =>
      list(
        text('friends_title'),
        text('friends_empty'),
        view.friends.map(
          (f) =>
            `<li><span><b>${h(text('friend_name', { n: f.number }))}</b><br><span class="m">${h(
              text('friend_joined', { date: day(f.joinedAt) }),
            )}</span></span><span class="t">${h(text(`friend_state_${f.state}`))}</span></li>`,
        ),
      ),
    rewards: () =>
      list(
        text('rewards_title'),
        text('rewards_empty'),
        view.rewards.map((r) => {
          const code = r.code
            ? `<br><span class="c">${h(text('reward_code', { code: r.code }))}</span> <span class="m">${h(
                r.codeUsed
                  ? text('reward_code_used')
                  : r.codeUntil
                    ? text('reward_code_until', { date: day(r.codeUntil) })
                    : '',
              )}</span>`
            : '';
          return `<li><span><b>${h(reward(r.terms))}</b><br><span class="m">${h(
            r.friend ? text('reward_for_friend', { n: r.friend }) : text('reward_as_friend'),
          )}</span>${code}</span><span class="t">${h(
            text(`reward_${r.state}`, { date: day(r.readyAt) }),
          )}</span></li>`;
        }),
      ),
    terms: () => `<p class="m">${h(text('terms'))}</p>`,
  };
  // Who cannot invite (any more) still sees the rewards they have
  if (view.status !== 'ok')
    return `<div class="fbw"><h2>${h(text('title'))}</h2><p class="m">${h(text(view.status))}</p>${
      view.rewards.length ? parts.rewards() : ''
    }</div>`;
  return `<div class="fbw">${look.parts
    .filter((x) => x.on)
    .map((x) => parts[x.key]())
    .join('')}</div>`;
}

/** One sentence in the widget's place. */
export const renderMessage = (text: string): string => `<div class="fbw"><p>${esc(text)}</p></div>`;

/** The style sheet for a look. Values that are not a colour or font fall back to the example's. */
export function friendWidgetCss(look: FriendLook): string {
  const d = DEFAULT_FRIEND_LOOK;
  const c = (k: 'accent' | 'background' | 'card' | 'text') => (isColour(look[k]) ? look[k] : d[k]);
  const r = `${Math.min(40, Math.max(0, Math.round(Number(look.corners)) || 0))}px`;
  const font = isFontList(look.font) ? look.font : d.font;
  return `*{box-sizing:border-box}body{margin:0;background:${c('background')}}
.fbw{display:grid;grid-template-columns:minmax(0,1fr);gap:16px;padding:16px;background:${c('background')};color:${c('text')};font:15px/1.5 ${font};overflow-wrap:break-word}
.fbw h2{margin:0;font-size:20px;line-height:1.3}.fbw h3{margin:0 0 8px;font-size:16px}.fbw p{margin:0}
.fbw h2+p{margin-top:-8px}
.fbw .m{opacity:.78;font-size:13px}.fbw .b{display:grid;gap:6px}.fbw label,.fbw .l{font-weight:600;font-size:13px}
.fbw .row{display:flex;gap:8px}.fbw .wrap{flex-wrap:wrap}
.fbw input{flex:1;min-width:0;padding:9px 12px;border:1px solid ${c('text')}40;border-radius:${r};background:${c('card')};color:inherit;font:inherit}
.fbw button,.fbw .s{padding:9px 14px;border:0;border-radius:${r};background:${c('accent')};color:${readableOn(c('accent'))};font:inherit;font-weight:600;cursor:pointer;text-decoration:none;white-space:nowrap}
.fbw .s{background:${c('card')};color:${c('text')};border:1px solid ${c('text')}40;font-weight:500}
.fbw button:focus-visible,.fbw .s:focus-visible,.fbw input:focus-visible{outline:3px solid ${c('accent')};outline-offset:2px}
.fbw section,.fbw dl>div{background:${c('card')};border-radius:${r};padding:14px}
.fbw ol{margin:0;padding-left:20px;display:grid;gap:4px}.fbw ul{margin:0;padding:0;list-style:none;display:grid;gap:10px}
.fbw li>.t{font-size:13px;text-align:right;flex:none;max-width:45%}.fbw ul li{display:flex;justify-content:space-between;gap:12px}
.fbw .c{font-weight:600}.fbw .x{overflow-x:auto}.fbw table{border-collapse:collapse;width:100%;font-size:14px}
.fbw th{font-weight:600;font-size:13px}.fbw th,.fbw td{text-align:left;vertical-align:top;padding:6px 12px 6px 0}
.fbw dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin:0}.fbw dt{font-size:13px;opacity:.78}.fbw dd{margin:0;font-size:22px;font-weight:700}`;
}

/** Made-up numbers for the preview on the settings page. */
export function sampleWidgetView(a: {
  rules: FriendRules;
  names: ReadonlyMap<string, string>;
  language: string;
  currency: string;
  code: string;
  link: string;
  now: Date;
}): WidgetView {
  const at = (days: number) => new Date(a.now.getTime() + days * 86_400_000).toISOString();
  const offers = offersOf(a.rules, a.names);
  const mine = offers.find((o) => o.mine)?.mine ?? null;
  const row = (r: Partial<WidgetReward>): WidgetReward[] =>
    mine
      ? [
          {
            friend: 1,
            terms: mine,
            state: 'waiting',
            readyAt: at(a.rules.waitDays - 3),
            code: null,
            codeUntil: null,
            codeUsed: false,
            ...r,
          },
        ]
      : [];
  return {
    status: 'ok',
    language: a.language,
    currency: a.currency,
    link: a.link,
    code: a.code,
    welcomePercent: a.rules.welcomePercent,
    waitDays: a.rules.waitDays,
    offers,
    totals: { friends: 3, bought: 2, waiting: mine ? 1 : 0, given: mine ? 1 : 0 },
    friends: [
      { number: 3, joinedAt: at(-1), state: 'joined' },
      { number: 2, joinedAt: at(-4), state: 'bought' },
      { number: 1, joinedAt: at(-40), state: 'bought' },
    ],
    rewards: [
      ...row({ friend: 2 }),
      ...row({
        friend: 1,
        state: 'given',
        readyAt: at(-20),
        ...(mine?.kind !== 'CASH' && {
          code: 'THANKS-7KQ2M9RA',
          codeUntil: a.rules.codeDays ? at(a.rules.codeDays - 20) : null,
        }),
      }),
    ],
  };
}
