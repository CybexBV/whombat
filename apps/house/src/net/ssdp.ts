// Lightweight SSDP M-SEARCH discovery helper built on `node:dgram` (no native modules).
import { createSocket } from 'node:dgram';
import type { SsdpReply } from '../integrations/integration.js';

const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;

/** Builds an SSDP M-SEARCH datagram for `searchTarget`. */
export function buildSsdpSearch(searchTarget: string, mxSeconds: number): Buffer {
  const mx = Math.max(1, Math.min(5, Math.floor(mxSeconds)));
  const payload = [
    'M-SEARCH * HTTP/1.1',
    `HOST: ${SSDP_ADDR}:${SSDP_PORT}`,
    'MAN: "ssdp:discover"',
    `MX: ${mx}`,
    `ST: ${searchTarget}`,
    '',
    '',
  ].join('\r\n');
  return Buffer.from(payload, 'utf8');
}

/** Parses one HTTP-style SSDP UDP reply into `SsdpReply`, or null if incomplete/non-200. */
export function parseSsdpReply(raw: string, remoteAddress: string): SsdpReply | null {
  const lines = raw.split(/\r?\n/);
  const statusLine = lines[0]?.trim() ?? '';
  if (!/^HTTP\/1\.[01]\s+200\b/i.test(statusLine)) return null;

  const headers: Record<string, string> = {};
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (key) headers[key] = val;
  }

  const location = headers.location;
  const usn = headers.usn;
  const st = headers.st;
  if (!location || !usn || !st) return null;

  return {
    location,
    usn,
    st,
    server: headers.server ?? null,
    address: remoteAddress,
  };
}

/** Sends an SSDP M-SEARCH for `searchTarget` and collects deduplicated replies for `waitMs`. */
export async function searchSsdp(
  searchTarget: string,
  waitMs: number,
  signal: AbortSignal,
): Promise<SsdpReply[]> {
  if (signal.aborted) return [];
  const trimmed = searchTarget.trim();
  if (!trimmed) return [];

  const replies = new Map<string, SsdpReply>();
  const socket = createSocket({ type: 'udp4', reuseAddr: true });

  return new Promise<SsdpReply[]>((resolve) => {
    let done = false;
    let timer: NodeJS.Timeout | null = null;
    const finish = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      try {
        socket.close();
      } catch {
        // Ignore already-closed socket.
      }
      resolve([...replies.values()]);
    };

    signal.addEventListener('abort', finish, { once: true });
    socket.on('error', () => finish());
    socket.on('message', (msg, rinfo) => {
      const parsed = parseSsdpReply(msg.toString('utf8'), rinfo.address);
      if (!parsed) return;
      const key = `${parsed.usn}|${parsed.location}`;
      if (!replies.has(key)) replies.set(key, parsed);
    });

    socket.bind(0, () => {
      if (done) return;
      const mx = Math.max(1, Math.min(5, Math.ceil(waitMs / 1000)));
      const packet = buildSsdpSearch(trimmed, mx);
      socket.send(packet, SSDP_PORT, SSDP_ADDR, (err) => {
        if (err) finish();
      });
      timer = setTimeout(finish, Math.max(50, waitMs));
      timer.unref?.();
    });
  });
}
