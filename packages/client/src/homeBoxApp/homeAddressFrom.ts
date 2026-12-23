/**
 * An address on the home network out of what people paste: a link from the browser's bar with its port and path, an
 * address with spaces or commas in it, a line such as “IP: 192.168.1.20”. When it can't be one, it says why in words.
 *
 * Only the address and its port come out. A name and password in a link are dropped here and never shown or kept.
 *
 *   homeAddressFrom(' https://192.168.20.10:443/protect/dashboard ')   // { address: '192.168.20.10', port: 443 }
 *   homeAddressFrom('unvr.local')                                      // { problem: 'name' }
 *   homeAddressProblemText('name', 'nl')                               // the sentence under the field
 */
import { HomeNetworkAddress } from '@whombat/home-api/v2';
import { clientTree } from '../i18n/catalog';
import { HOME_CONNECTOR_PAGE_WORDS } from '../i18n/messages/homeConnectorPage';

/**
 * `empty`: nothing typed. `name`: a name instead of numbers. `public`: an address on the internet. `itself`: it means
 * “this device”. `ipv6`: the longer kind, which Home doesn't use here. `several`: more than one address. `unclear`: none.
 */
export type HomeAddressProblem = 'empty' | 'name' | 'public' | 'itself' | 'ipv6' | 'several' | 'unclear';
export type HomeAddressFrom = { address: string; port: number | null } | { problem: HomeAddressProblem };

/** Addresses of cloud machines that hand out logins. The box refuses them too. */
const NEVER: ReadonlySet<string> = new Set(['169.254.169.254', '169.254.170.2']);
const FOUR = /(?<![\d.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\d]|\.\d)(?::(\d{1,5}))?/g;

/** What a link points at, without the login before it and the path after it. Null when the text is no link. */
function hostOf(text: string): string | null {
  const link = /^[a-z][a-z\d+.-]*:\/\/(.*)$/i.exec(text);
  if (!link) return null;
  const place = (link[1] as string).split(/[/?#\s]/, 1)[0] as string;
  return place.slice(place.lastIndexOf('@') + 1);
}

export function homeAddressFrom(typed: string | null | undefined): HomeAddressFrom {
  let text = (typed ?? '')
    .normalize('NFKC')
    .replace(/[\u200b-\u200f\u2060\ufeff]/g, '')
    .trim()
    .replace(/^[<("'“‘]+|[>)"'”’]+$/g, '')
    // A copied address can break around its dots.
    .replace(/(\d)\s*\.\s*(?=\d)/g, '$1.');
  // A phone's number pad may only have a comma.
  if (/^\d{1,3}(?:,\d{1,3}){3}$/.test(text)) text = text.replaceAll(',', '.');
  if (!text) return { problem: 'empty' };
  const where = hostOf(text) ?? text;
  // A whole network. A device's own address may well end in .0 or .255 where the network is bigger than 256.
  if (/\.0\/\d{1,2}$/.test(where)) return { problem: 'unclear' };
  if (/^\[?[\da-f]{0,4}(?::[\da-f]{0,4}){2,7}(?:%\w+)?(?:\](?::\d+)?)?$/i.test(where))
    return { problem: 'ipv6' };

  const found = new Map<string, number | null>();
  for (const [, a, b, c, d, port] of where.matchAll(FOUR)) {
    // Some screens fill up the numbers: 192.168.001.020.
    const parts = [a, b, c, d].map(Number);
    if (parts.some((n) => n > 255)) continue;
    const address = parts.join('.');
    const at = port ? Number(port) : null;
    found.set(address, at && at <= 65_535 ? at : (found.get(address) ?? null));
  }
  if (found.size > 1) return { problem: 'several' };
  const [one] = found;
  if (!one)
    return { problem: /^localhost\b/i.test(where) ? 'itself' : /\p{L}/u.test(where) ? 'name' : 'unclear' };
  const [address, port] = one;
  if (address.startsWith('127.') || address === '0.0.0.0') return { problem: 'itself' };
  if (NEVER.has(address)) return { problem: 'unclear' };
  if (!HomeNetworkAddress.safeParse(address).success) return { problem: 'public' };
  return { address, port };
}

export function homeAddressProblemText(problem: HomeAddressProblem, locale?: string | null): string {
  return clientTree(locale, HOME_CONNECTOR_PAGE_WORDS).address.problem[problem];
}
