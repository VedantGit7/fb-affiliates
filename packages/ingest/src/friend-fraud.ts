/**
 * The fraud rules of refer a friend (SPEC RAF, BEY-15): people who invite themselves, and rings of
 * accounts that invite each other. They only look at the traders involved, never at partners, and
 * compare the same keyed hashes the partner rules use (payload.event.fraud); nothing raw is kept.
 */
import type { Prisma } from '@fb/db';
import type { EventFraudFacts } from '@fb/engine';
import type { RiskReason } from '@fb/shared/fraud';
import { FRIEND_FRAUD_RULES, type FriendFraud, type FriendFraudRule } from '@fb/shared/friends';

type Tx = Prisma.TransactionClient;
const DAY = 86_400_000;
/** Friends and accounts of a chain looked at, so one very busy trader does not slow a purchase down */
const MAX_PEOPLE = 200;

interface Facts {
  email: Set<string>;
  device: Set<string>;
  payment: Set<string>;
  name: Set<string>;
  ip: { hash: string; at: number }[];
}

/** What the events of these traders carried, newest first. */
async function factsOf(tx: Tx, traderIds: string[]): Promise<Map<string, Facts>> {
  const out = new Map<string, Facts>(
    traderIds.map((id) => [
      id,
      { email: new Set(), device: new Set(), payment: new Set(), name: new Set(), ip: [] },
    ]),
  );
  const [traders, events] = await Promise.all([
    tx.trader.findMany({ where: { id: { in: traderIds } }, select: { id: true, emailHash: true } }),
    tx.platformEvent.findMany({
      where: { traderId: { in: traderIds } },
      orderBy: { occurredAt: 'desc' },
      select: { traderId: true, occurredAt: true, payload: true },
      take: 20 * MAX_PEOPLE,
    }),
  ]);
  for (const t of traders) if (t.emailHash) out.get(t.id)?.email.add(t.emailHash);
  for (const e of events) {
    const f = (e.payload as { event?: { fraud?: EventFraudFacts } } | null)?.event?.fraud;
    const row = e.traderId && out.get(e.traderId);
    if (!f || !row) continue;
    if (f.emailAlias) row.email.add(f.emailAlias);
    if (f.device) row.device.add(f.device);
    if (f.payment) row.payment.add(f.payment);
    if (f.name) row.name.add(f.name);
    if (f.ip) row.ip.push({ hash: f.ip, at: e.occurredAt.getTime() });
  }
  return out;
}

const meet = (a: Set<string>, b: Set<string>) => [...a].some((x) => b.has(x));
const meetIp = (a: Facts, b: Facts, within: number) =>
  a.ip.some((x) => b.ip.some((y) => x.hash === y.hash && Math.abs(x.at - y.at) <= within));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Everybody further up the chain than the trader who invited, and everybody below the friend. */
async function chain(tx: Tx, inviterId: string, friendId: string, levels: number): Promise<string[]> {
  const seen = new Set([inviterId, friendId]);
  const out: string[] = [];
  let at: string | null = inviterId;
  for (let i = 0; i < levels && at; i++) {
    const up: { member: { traderId: string } } | null = await tx.friendReferral.findFirst({
      where: { traderId: at, status: 'JOINED' },
      select: { member: { select: { traderId: true } } },
    });
    at = up && !seen.has(up.member.traderId) ? up.member.traderId : null;
    if (at) {
      seen.add(at);
      out.push(at);
    }
  }
  let below = [friendId];
  for (let i = 0; i < levels && below.length && out.length < MAX_PEOPLE; i++) {
    const rows = await tx.friendReferral.findMany({
      where: { status: 'JOINED', member: { traderId: { in: below } } },
      select: { traderId: true },
      take: MAX_PEOPLE,
    });
    below = rows.map((r) => r.traderId).filter((id) => !seen.has(id));
    for (const id of below) seen.add(id);
    out.push(...below);
  }
  return out.slice(0, MAX_PEOPLE);
}

export interface FriendPurchase {
  memberId: string;
  /** The trader who invited */
  inviterId: string;
  friendId: string;
  joinedAt: Date;
}

/** The rules that fire on a friend's purchase, and their points together (at most 100). */
export async function assessFriend(
  tx: Tx,
  p: FriendPurchase,
  fraud: FriendFraud,
): Promise<{ score: number; reasons: RiskReason[] }> {
  const on = new Map<string, FriendFraudRule>(
    fraud.rules.filter((r) => r.enabled && r.weight > 0).map((r) => [r.key, r]),
  );
  const reasons: RiskReason[] = [];
  const fire = (key: string, detail: string) => {
    const r = on.get(key);
    const label = FRIEND_FRAUD_RULES.find((d) => d.key === key)?.label ?? key;
    if (r) reasons.push({ key, label, points: r.weight, detail });
  };
  const param = (key: string, name: string) => on.get(key)?.params[name] ?? 0;

  const others = on.has('shared_between_friends')
    ? await tx.friendReferral.findMany({
        where: {
          memberId: p.memberId,
          status: 'JOINED',
          traderId: { notIn: [p.friendId, p.inviterId] },
        },
        orderBy: { joinedAt: 'desc' },
        select: { traderId: true, number: true },
        take: MAX_PEOPLE,
      })
    : [];
  const linked = on.has('ring') ? await chain(tx, p.inviterId, p.friendId, param('ring', 'levels')) : [];
  const facts = await factsOf(tx, [
    ...new Set([p.inviterId, p.friendId, ...others.map((o) => o.traderId), ...linked]),
  ]);
  const [inviter, friend] = [facts.get(p.inviterId) as Facts, facts.get(p.friendId) as Facts];

  if (meet(inviter.payment, friend.payment))
    fire('same_payment', 'Both paid with the same card, wallet or account');
  if (meet(inviter.email, friend.email))
    fire('same_email', 'Both use the same email (dots and +tags ignored)');
  if (meet(inviter.device, friend.device)) fire('same_device', 'Both were seen on the same device');
  if (meet(inviter.name, friend.name)) fire('same_name', 'Both bought under the same name');
  const days = param('same_ip', 'days');
  if (days && meetIp(inviter, friend, days * DAY))
    fire('same_ip', `Both were seen on the same internet address within ${plural(days, 'day')}`);

  const sharing = others.filter((o) => {
    const f = facts.get(o.traderId) as Facts;
    return meet(f.payment, friend.payment) || meet(f.device, friend.device) || meetIp(f, friend, 30 * DAY);
  });
  if (sharing.length && sharing.length >= param('shared_between_friends', 'friends'))
    fire(
      'shared_between_friends',
      `Shares a device, payment details or internet address with ${sharing
        .slice(0, 5)
        .map((o) => `friend ${o.number}`)
        .join(', ')}${sharing.length > 5 ? ' and others' : ''}`,
    );
  const ring = linked.filter((id) => {
    const f = facts.get(id) as Facts;
    return meet(f.payment, friend.payment) || meet(f.device, friend.device);
  });
  if (ring.length)
    fire(
      'ring',
      `Shares a device or payment details with ${plural(ring.length, 'other account')} in the chain`,
    );

  const burst = on.get('burst');
  if (burst) {
    const { friends = 0, hours = 0 } = burst.params;
    const n = await tx.friendReferral.count({
      where: {
        memberId: p.memberId,
        status: 'JOINED',
        joinedAt: { gt: new Date(p.joinedAt.getTime() - hours * 3_600_000), lte: p.joinedAt },
      },
    });
    if (n >= friends) fire('burst', `${plural(n, 'friend')} joined within ${plural(hours, 'hour')}`);
  }
  const refunds = on.get('refunds');
  if (refunds) {
    const earlier = await tx.friendReward.findMany({
      where: { memberId: p.memberId, referral: { traderId: { not: p.friendId } } },
      distinct: ['eventId'],
      select: { status: true },
    });
    const back = earlier.filter((r) => r.status === 'TAKEN_BACK').length;
    const percent = earlier.length ? Math.round((back * 100) / earlier.length) : 0;
    if (earlier.length >= (refunds.params.purchases ?? 0) && percent >= (refunds.params.percent ?? 100))
      fire(
        'refunds',
        `${back} of ${earlier.length} purchases of earlier friends were refunded (${percent}%)`,
      );
  }
  return {
    score: Math.min(
      100,
      reasons.reduce((s, r) => s + r.points, 0),
    ),
    reasons,
  };
}
