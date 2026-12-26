/**
 * What people write to the partners' Telegram bot (BEY-16). Telegram proves itself with the key we
 * gave it when the bot was saved; our reply goes in the answer. Always 200 to Telegram, also when
 * there is nothing to say, so it does not send the same message again for a day.
 */

import { readTelegramBot } from '@fb/mail';
import { logger } from '@fb/telemetry/log';
import { NextResponse } from 'next/server';
import { limitByIp } from '@/lib/limits';
import { prisma } from '@/lib/prisma';
import { answerTelegram, isTelegrams } from '@/lib/telegram-bot';

const log = logger('telegram');

const MAX_BODY = 64 * 1024;

export async function POST(request: Request) {
  const bot = await readTelegramBot(prisma);
  if (!bot || !isTelegrams(bot, request.headers)) {
    const limited = await limitByIp(request, 'telegramRefused');
    return limited ?? NextResponse.json({ error: 'Not accepted' }, { status: 401 });
  }
  if (!bot.enabled) return NextResponse.json({});
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY) return NextResponse.json({});
    return NextResponse.json((await answerTelegram(request, JSON.parse(raw))) ?? {});
  } catch (e) {
    log.error('update failed', e instanceof Error ? e.message : e);
    return NextResponse.json({});
  }
}
