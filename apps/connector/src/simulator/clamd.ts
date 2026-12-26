/**
 * A stand-in for ClamAV's clamd (virus scanning of uploads, OPEN-ITEMS 4.6) for development and
 * tests: it speaks the clamd TCP protocol the web app uses (zPING, zVERSION, zINSTREAM with
 * length-prefixed chunks) and reports the EICAR test file as infected. It does not scan for real
 * viruses. Production runs ClamAV itself (docker-compose `clamav`).
 */
import { createServer, type Server } from 'node:net';

export const EICAR_MARK = 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE';
export const SIM_CLAMD_VERSION = 'ClamAV 1.4.1-simulator/27000/Thu Dec 11 2026';

export interface ClamdSimState {
  /** Close every connection without answering, as a scanner that is down */
  down: boolean;
  scans: { bytes: number; result: string }[];
}

export function createClamdSimulator(state: ClamdSimState = { down: false, scans: [] }): {
  server: Server;
  state: ClamdSimState;
} {
  const server = createServer((sock) => {
    if (state.down) {
      sock.destroy();
      return;
    }
    let buf = Buffer.alloc(0);
    let command: string | null = null;
    const chunks: Buffer[] = [];
    const reply = (text: string, end = '\0') => {
      sock.end(`${text}${end}`);
    };
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (command === null) {
        const end = buf.findIndex((b) => b === 0 || b === 10);
        if (end < 0) return;
        command = buf.subarray(0, end).toString('ascii');
        buf = buf.subarray(end + 1);
        const nl = command.startsWith('n') ? '\n' : '\0';
        const name = command.slice(1);
        if (name === 'PING') return reply('PONG', nl);
        if (name === 'VERSION') return reply(SIM_CLAMD_VERSION, nl);
        if (name !== 'INSTREAM') return reply('UNKNOWN COMMAND', nl);
      }
      // INSTREAM: <4-byte big-endian length><data>... ended by a zero length
      while (buf.length >= 4) {
        const len = buf.readUInt32BE(0);
        if (len === 0) {
          const all = Buffer.concat(chunks);
          const result = all.includes(EICAR_MARK) ? 'stream: Eicar-Test-Signature FOUND' : 'stream: OK';
          state.scans.push({ bytes: all.length, result });
          return reply(result, command?.startsWith('n') ? '\n' : '\0');
        }
        if (buf.length < 4 + len) return;
        chunks.push(buf.subarray(4, 4 + len));
        buf = buf.subarray(4 + len);
      }
    });
    sock.on('error', () => {});
  });
  return { server, state };
}
