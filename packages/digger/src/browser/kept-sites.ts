/**
 * `browser_keep_site`: asks the runner (over the logins socket bound to the turn's attempt
 * reference) to keep a website signed in between chats, forget a kept site, or list kept sites.
 * The tool never reads or returns cookie values.
 */
import {
  exchangeLoginsSocket,
  KEPT_SITES_TIMEOUT_MS,
  type LoginsSocketOptions,
  LoginUnavailableError,
} from './logins-client.js';

export const KEEP_SITE_DEFAULT_HOURS = 4;
export const KEEP_SITE_MAX_HOURS = 24;
export const KEEP_SITE_MAX_ORIGINS = 10;

class SiteInputError extends Error {}

/** Normalizes an https address or bare host to `https://host[:port]` (lowercased, default 443 omitted). */
export function normalizeKeptOrigin(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new SiteInputError('Name the site by its https address, like https://accounts.example.com.');
  }
  let text = value.trim();
  if (!text.includes('://')) text = `https://${text}`;
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    throw new SiteInputError(`${value.slice(0, 100)} isn’t a web address.`);
  }
  if (parsed.protocol !== 'https:') {
    throw new SiteInputError('Only https sites are kept signed in.');
  }
  if (parsed.username || parsed.password) {
    throw new SiteInputError('Give the site’s address without a username or password in it.');
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || /[^a-z0-9.-]/.test(host) || host.includes('..')) {
    throw new SiteInputError(`${value.slice(0, 100)} isn’t a web address.`);
  }
  const port = parsed.port && parsed.port !== '443' ? `:${parsed.port}` : '';
  return `https://${host}${port}`;
}

export function keptOriginsOf(site: unknown, also: unknown): string[] {
  const more = Array.isArray(also) ? also : typeof also === 'string' && also ? [also] : [];
  const out: string[] = [];
  for (const item of [site, ...more]) {
    const origin = normalizeKeptOrigin(item);
    if (!out.includes(origin)) out.push(origin);
  }
  if (out.length > KEEP_SITE_MAX_ORIGINS) {
    throw new SiteInputError(`At most ${KEEP_SITE_MAX_ORIGINS} addresses for one site.`);
  }
  return out;
}

export function keptHoursOf(value: unknown): number {
  if (value === undefined || value === null || value === '') return KEEP_SITE_DEFAULT_HOURS;
  if (typeof value === 'boolean') {
    throw new SiteInputError(`Hours are a whole number from 1 to ${KEEP_SITE_MAX_HOURS}.`);
  }
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(n) || n < 1 || n > KEEP_SITE_MAX_HOURS) {
    throw new SiteInputError(`Hours are a whole number from 1 to ${KEEP_SITE_MAX_HOURS}.`);
  }
  return n;
}

function shownSite(raw: unknown): { site: string; origins: string[]; until: string } {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const origins = Array.isArray(obj.origins)
    ? obj.origins.filter((o): o is string => typeof o === 'string').map((o) => o.slice(0, 300))
    : [];
  return {
    site: String(obj.site ?? '').slice(0, 253),
    origins,
    until: String(obj.expiresAt ?? '').slice(0, 40),
  };
}

function hoursNote(hours: number): string {
  const unit = hours === 1 ? 'hour' : 'hours';
  return `Signed in stays for ${hours} ${unit} from its last use; the next fresh browser starts signed in. Forget it when the work is done.`;
}

export async function runKeepSite(
  input: Record<string, unknown>,
  options: LoginsSocketOptions,
): Promise<{ ok: boolean; payload: Record<string, unknown> }> {
  const action = String(input.action ?? '')
    .trim()
    .toLowerCase();
  if (action !== 'keep' && action !== 'forget' && action !== 'list') {
    return { ok: false, payload: { success: false, error: 'action is keep, forget or list.' } };
  }

  let request: Record<string, unknown>;
  try {
    if (action === 'list') {
      request = { kept: 'list' };
    } else {
      if (!input.site) {
        return {
          ok: false,
          payload: {
            success: false,
            error: 'Name the site: its https address, like https://accounts.example.com.',
          },
        };
      }
      const origins = keptOriginsOf(input.site, input.also);
      if (action === 'keep') {
        const hours = keptHoursOf(input.hours);
        request = { keep: { origins, hours } };
      } else {
        request = { forget: { origins } };
      }
    }
  } catch (err) {
    const msg = err instanceof SiteInputError ? err.message : 'Invalid site address.';
    return { ok: false, payload: { success: false, error: msg.slice(0, 300) } };
  }

  let answer: Record<string, unknown>;
  try {
    answer = await exchangeLoginsSocket(request, {
      ...options,
      timeoutMs: options.timeoutMs ?? KEPT_SITES_TIMEOUT_MS,
    });
  } catch (err) {
    if (err instanceof LoginUnavailableError && err.cancelled) {
      return { ok: false, payload: { success: false, error: 'Cancelled.' } };
    }
    return {
      ok: false,
      payload: { success: false, error: 'Whombat can’t keep websites signed in in this chat.' },
    };
  }

  if (answer.ok !== true) {
    const error = String(answer.error || 'Whombat couldn’t do that right now.').slice(0, 300);
    return { ok: false, payload: { success: false, error } };
  }

  if (action === 'keep') {
    const shown = shownSite(answer.site);
    const rawHours =
      answer.site && typeof answer.site === 'object'
        ? (answer.site as Record<string, unknown>).hours
        : undefined;
    const hours =
      typeof rawHours === 'number' && Number.isInteger(rawHours) ? rawHours : KEEP_SITE_DEFAULT_HOURS;
    return {
      ok: true,
      payload: {
        success: true,
        kept: shown.site,
        origins: shown.origins,
        until: shown.until,
        note: hoursNote(hours),
      },
    };
  }

  if (action === 'forget') {
    const forgotten = Array.isArray(answer.forgotten) ? answer.forgotten.map((s) => shownSite(s).site) : [];
    const note = forgotten.length
      ? 'Not kept any more: the browser is signed out of it, and the next chat signs in again.'
      : 'That site wasn’t kept.';
    return { ok: true, payload: { success: true, forgotten, note } };
  }

  const sites = Array.isArray(answer.sites) ? answer.sites.map((s) => shownSite(s)) : [];
  return {
    ok: true,
    payload: {
      success: true,
      sites,
      ...(sites.length ? {} : { note: 'No website is kept signed in.' }),
    },
  };
}
