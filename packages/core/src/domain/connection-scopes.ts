/**
 * An OAuth scope in plain words, for the card and the connection page that ask the person to allow more
 * (“change DNS”, “see tunnels”). Services name scopes `<thing>.<action>` or `<thing>:<action>` (Cloudflare's
 * `dns.write`, `argotunnel.read`, `cache.purge`); what isn't known reads as its own words.
 */
import { tCore } from '../i18n/catalog.js';

/** The things a scope is about whose own name isn't plain: each has its words in the catalog (`scope.thing.…`). */
const THINGS = [
  'argotunnel',
  'teams-connector-cloudflared',
  'teams-networks',
  'teams',
  'access',
  'access-acct',
  'zone',
  'zone-settings',
  'zone-dns-settings',
  'page',
  'workers-scripts',
  'workers-tail',
  'workers-r2',
  'registrar-domains',
  'memberships',
  'account-api-tokens',
] as const;
type Thing = (typeof THINGS)[number];
const KNOWN_THINGS: ReadonlySet<string> = new Set(THINGS);

/** Short words written in capitals. */
const CAPITALS = new Set(['dns', 'ssl', 'r2', 'd1', 'kv', 'waf', 'api', 'ai', 'ip', 'bgp', 'dex', 'url']);

/** What each scope action lets Whombat do, by its words in the catalog (`scope.action.…`). */
const ACTIONS: Readonly<Record<string, 'see' | 'change' | 'manage'>> = {
  read: 'see',
  metadata_read: 'see',
  content_read: 'see',
  monitoring: 'see',
  report: 'see',
  write: 'change',
  edit: 'change',
  admin: 'manage',
};

function thingWords(thing: string, locale?: string | null): string {
  if (KNOWN_THINGS.has(thing)) return tCore(locale, `scope.thing.${thing as Thing}`);
  return thing
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => (CAPITALS.has(w) ? w.toUpperCase() : w))
    .join(' ');
}

/** One scope in words, in a locale (English when none is given): `dns.write` → “change DNS”, `cache.purge` → “purge cache”. */
export function scopeWords(scope: string, locale?: string | null): string {
  const cut = Math.max(scope.lastIndexOf('.'), scope.lastIndexOf(':'));
  if (cut <= 0) return thingWords(scope, locale);
  const thing = thingWords(scope.slice(0, cut), locale);
  const action = scope.slice(cut + 1);
  const known = ACTIONS[action];
  return tCore(locale, 'scope.phrase', {
    action: known ? tCore(locale, `scope.action.${known}`) : action.replace(/_/g, ' '),
    thing,
  });
}

/**
 * Several scopes in one line, in a locale (English when none is given): “change DNS, see tunnels and change tunnels”;
 * at most `max` named, then “and 3 more”.
 */
export function scopeListWords(scopes: readonly string[], max = 4, locale?: string | null): string {
  const words = [...new Set(scopes.map((s) => scopeWords(s, locale)))];
  const named = words.slice(0, max);
  const rest = words.length - named.length;
  if (rest > 0) return tCore(locale, 'scope.more', { list: named.join(', '), n: rest });
  if (named.length <= 1) return named[0] ?? '';
  return tCore(locale, 'format.list.conjunction', {
    head: named.slice(0, -1).join(', '),
    last: named[named.length - 1] ?? '',
  });
}
