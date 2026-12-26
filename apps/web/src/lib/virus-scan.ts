/**
 * Virus scanning of uploads (partners' documents, creatives) with ClamAV's clamd, over its TCP
 * protocol (zINSTREAM with length-prefixed chunks). Switched on with UPLOAD_SCAN=clamav; then
 * CLAMAV_HOST (default 127.0.0.1) and CLAMAV_PORT (default 3310). When it is on, a file is kept
 * only if the scanner says it is clean: a scanner that cannot be reached refuses the upload
 * ("try again later") rather than letting files through unchecked.
 */

import { connect } from 'node:net';
import { logger } from '@fb/telemetry/log';

const log = logger('virus-scan');

export type ScanResult =
  | { clean: true; engine: string | null }
  | { clean: false; threat: string }
  | { skipped: true };

export class ScannerUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScannerUnavailable';
  }
}

export function scanningOn(): boolean {
  const v = (process.env.UPLOAD_SCAN || 'off').toLowerCase();
  if (v !== 'off' && v !== 'clamav') throw new Error(`UPLOAD_SCAN must be off or clamav, not ${v}`);
  return v === 'clamav';
}

const CHUNK = 64 * 1024;

/** Sends one clamd command (and optionally a stream) and returns its answer without the ending. */
function clamd(command: 'zVERSION' | 'zINSTREAM', data?: Uint8Array): Promise<string> {
  const host = process.env.CLAMAV_HOST || '127.0.0.1';
  const port = Number(process.env.CLAMAV_PORT || 3310);
  const timeout = Number(process.env.UPLOAD_SCAN_TIMEOUT_MS || 30_000);
  return new Promise((resolve, reject) => {
    const sock = connect({ host, port });
    let out = '';
    let done = false;
    const finish = (err: Error | null) => {
      if (done) return;
      done = true;
      sock.destroy();
      if (err) reject(new ScannerUnavailable(err.message));
      else resolve(out.replace(/\0$/, '').trim());
    };
    sock.setTimeout(timeout, () => finish(new Error('the virus scanner did not answer in time')));
    sock.on('error', (e) => finish(e));
    sock.on('data', (d) => {
      out += d.toString('utf8');
    });
    sock.on('close', () =>
      out ? finish(null) : finish(new Error('the virus scanner closed the connection')),
    );
    sock.on('connect', () => {
      sock.write(`${command}\0`);
      if (data) {
        for (let i = 0; i < data.length; i += CHUNK) {
          const part = data.subarray(i, i + CHUNK);
          const len = Buffer.alloc(4);
          len.writeUInt32BE(part.length);
          sock.write(len);
          sock.write(part);
        }
        sock.write(Buffer.alloc(4));
      }
    });
  });
}

let version: string | null = null;

/** Scans bytes, or says it was skipped (UPLOAD_SCAN off). Throws ScannerUnavailable. */
export async function scanUpload(data: Uint8Array): Promise<ScanResult> {
  if (!scanningOn()) return { skipped: true };
  const answer = await clamd('zINSTREAM', data);
  // "stream: OK", "stream: Eicar-Test-Signature FOUND", "INSTREAM size limit exceeded. ERROR"
  if (/^stream: OK$/.test(answer)) {
    version ??= await clamd('zVERSION')
      .then((v) => v.split('/')[0]?.slice(0, 60) ?? null)
      .catch(() => null);
    return { clean: true, engine: version };
  }
  const found = answer.match(/^stream: (.+) FOUND$/);
  if (found) return { clean: false, threat: (found[1] as string).slice(0, 120) };
  throw new ScannerUnavailable(`the virus scanner answered: ${answer.slice(0, 120)}`);
}

/** What the partner or staff member is told. */
export const SCAN_REFUSED = 'This file did not pass our virus check, so it was not kept.';
export const SCAN_UNAVAILABLE =
  'We can’t check files for viruses right now. Please try again in a few minutes.';

/**
 * Scans an upload and returns who passed it (null when scanning is off), or throws the caller's
 * error: 422 for an infected file, 503 when the scanner cannot be reached.
 */
export async function requireClean(
  data: Uint8Array,
  fail: (message: string, status: number) => Error,
  what: string,
): Promise<{ scannedWith: string | null; scannedAt: Date | null }> {
  let r: ScanResult;
  try {
    r = await scanUpload(data);
  } catch (e) {
    log.error(`${what}: ${(e as Error).message}`);
    throw fail(SCAN_UNAVAILABLE, 503);
  }
  if ('skipped' in r) return { scannedWith: null, scannedAt: null };
  if (!r.clean) {
    log.warn(`${what} refused: ${r.threat}`);
    throw fail(SCAN_REFUSED, 422);
  }
  return { scannedWith: r.engine ?? 'ClamAV', scannedAt: new Date() };
}
