/**
 * What a Victron EV Charging Station says on its own web page without a sign-in (docs/decisions/victron.md VIC-20): its
 * firmware and the newer firmware it found online itself, its Wi-Fi signal and how long it has run. One GET of
 * `/commonDataRead` on port 80 of the station's host, under the connection's destination rule. Whombat never signs in
 * there and never asks the station to look for, download or install firmware, or to restart: those need its password
 * and are the person's, on the station's own page.
 */
import { z } from 'zod';
import { connectionFetch, jsonOf } from '../connections/http';
import type { Services } from '../services';

export interface EvcsWeb {
  /** Its firmware as its page says it (`2.05`), or null. */
  firmware: string | null;
  /** Newer firmware the station found online (`2.10`), or null when there is none or it is the one it runs. */
  available: string | null;
  /** It is updating its firmware now (its own or its display's). */
  updating: boolean;
  /** Its Wi-Fi signal in dBm (−73), or null when it doesn't say one (on a cable, or not connected). */
  wifiDbm: number | null;
  /** How long it has run since it last started, in seconds, or null. */
  uptimeS: number | null;
}

const WEB_MS = 4000;

/** Loose: a field the station's firmware doesn't have is left out, not a failed read. */
const CommonData = z
  .object({
    fw: z.string().max(40).optional(),
    fwUpdOnlV: z.string().max(40).optional(),
    fwUpdActive: z.number().optional(),
    dFwUpdActive: z.number().optional(),
    wp: z.union([z.string().max(10), z.number()]).optional(),
    ut: z.string().max(40).optional(),
  })
  .passthrough();

/** `v2.05` → `2.05`; anything that isn't a version → null. */
export function evcsWebVersion(raw: string | undefined): string | null {
  const m = /^\s*v?(\d+(?:\.\d+){1,3}(?:~\d+)?)\s*$/i.exec(raw ?? '');
  return m?.[1] ?? null;
}

/** A version's numbers (`2.10~3` → [2, 10, 3]); a release counts as after its test builds. */
function versionParts(v: string): number[] {
  const [main = '', beta] = v.split('~');
  return [...main.split('.').map((p) => Number.parseInt(p, 10)), beta === undefined ? 1e9 : Number(beta)];
}

/** Whether `a` is a newer version than `b`. */
export function newerVersion(a: string, b: string): boolean {
  const x = versionParts(a);
  const y = versionParts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return false;
}

/** The station's uptime as its page says it: `00:07:26`, or `3 days, 04:05:06`; null when it isn't one. */
export function evcsUptime(raw: string | undefined): number | null {
  const m = /^\s*(?:(\d+)\D*,\s*)?(\d+):(\d{2}):(\d{2})\s*$/.exec(raw ?? '');
  if (!m) return null;
  const [, days = '0', h = '0', min = '0', s = '0'] = m;
  return Number(days) * 86_400 + Number(h) * 3600 + Number(min) * 60 + Number(s);
}

/** The page's answer in Whombat's terms, or null when it isn't the station's. */
export function parseEvcsWeb(json: unknown): EvcsWeb | null {
  const parsed = CommonData.safeParse(json);
  if (!parsed.success) return null;
  const d = parsed.data;
  const firmware = evcsWebVersion(d.fw);
  const online = evcsWebVersion(d.fwUpdOnlV);
  const dbm = typeof d.wp === 'number' ? d.wp : Number.parseInt(d.wp ?? '', 10);
  return {
    firmware,
    available: online && (!firmware || newerVersion(online, firmware)) ? online : null,
    updating: d.fwUpdActive === 1 || d.dFwUpdActive === 1,
    // A signal is below 0 dBm; 0 or nothing is a station on a cable or without Wi-Fi.
    wifiDbm: Number.isFinite(dbm) && dbm < 0 && dbm >= -120 ? dbm : null,
    uptimeS: evcsUptime(d.ut),
  };
}

/** The station's own web page (port 80 on its host), for a person to open. */
export function evcsPageUrl(baseUrl: string): string | null {
  try {
    const host = new URL(baseUrl).hostname;
    return host ? `http://${host}/` : null;
  } catch {
    return null;
  }
}

/** Reads the station's page; null when it doesn't answer as one (an older firmware, the port not allowed). */
export async function readEvcsWeb(services: Services, baseUrl: string): Promise<EvcsWeb | null> {
  const page = evcsPageUrl(baseUrl);
  if (!page) return null;
  try {
    const res = await connectionFetch(
      services,
      `${page}commonDataRead`,
      { method: 'GET', headers: { accept: 'application/json' } },
      { deadlineMs: WEB_MS, maxBytes: 16 * 1024, effect: 'things.read' },
    );
    if (res.status !== 200) return null;
    return parseEvcsWeb(jsonOf(res));
  } catch {
    return null;
  }
}
