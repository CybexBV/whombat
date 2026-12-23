/**
 * Whether a question a person types on a connector's page holds something that has to stay at home. It looks at what is in it,
 * not at which words it uses: “Where do I make the key?” is what help is for, “the key is k3J9x…” isn't.
 *
 * It goes over the question a piece at a time, and takes out what is fine as it goes (a public link, a port, a year, a version), so
 * nothing later stumbles over it. Three things are refused, and the sentence for each says what to leave out:
 * - `address`: an address on the network in any form, a name that only works at home, an email address.
 * - `secret`: a value given for a password, key or login.
 * - `code`: a long mix of letters and digits, a pairing code, or four digits or more that stand alone.
 */
export type HelpHolds = 'address' | 'secret' | 'code';

/** Full-width and invisible characters, and the marks a phone's keyboard makes of a point or a dash. */
const plain = (question: string) =>
  question
    .normalize('NFKC')
    .replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, '')
    .replace(/[。․‧·]/g, '.')
    .replace(/[‐‑‒–—−]/g, '-');

/* Addresses -------------------------------------------------------------------------------------------------------- */

/** Names that only work in someone's own home, or that lead to it. */
const AT_HOME =
  /^(?:[a-z\d_-]+\.)+(?:local|lan|internal|intranet|localdomain|home\.arpa|duckdns\.org|dyndns\.org|ddns\.net|no-ip\.(?:org|com|biz)|synology\.me|myqnapcloud\.com|myfritz\.net|nabu\.casa|ui\.direct|ts\.net|hopto\.org|zapto\.org)$/i;
const isPrivate = ([a, b]: readonly number[]) =>
  a === 10 ||
  (a === 192 && b === 168) ||
  (a === 172 && b !== undefined && b > 15 && b < 32) ||
  (a === 169 && b === 254) ||
  (a === 100 && b !== undefined && b > 63 && b < 128);
/** 1, 2, 3, 4: someone counts. */
const counts = (n: readonly number[]) => n.every((x, i) => i === 0 || x === (n[i - 1] as number) + 1);
const VERSION_WORD = /^(?:v|version|versie|firmware|software|release|build|update|os|protect|network)$/i;

/** One host, without its port: an address, or a name that only means something at home. */
function hostAtHome(host: string): boolean {
  const name = host.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (/^\d+(?:\.\d+){3}$/.test(name) || name.includes(':') || /^(?:0x)?[\da-f]{8}$/i.test(name)) return true;
  return AT_HOME.test(name) || (!name.includes('.') && name.toLowerCase() !== 'localhost');
}

/** What a link holds. Null: it is public, and may go along. */
function linkHolds(link: string): HelpHolds | null {
  const [, authority = '', rest = ''] = /^[a-z][a-z\d+.-]*:\/\/([^/?#]*)(.*)$/i.exec(link) ?? [];
  if (authority.includes('@')) return 'secret';
  const host = authority.startsWith('[') ? authority : authority.replace(/:\d*$/, '');
  if (!host || hostAtHome(host)) return 'address';
  return /[?&#;][^=&#]*(?:key|token|secret|pass|auth|sig|code|session)[^=&#]*=[^&#]/i.test(rest)
    ? 'secret'
    : null;
}

function holdsAddress(text: string): boolean {
  if (/[^\s@,;:<>()"']+@[^\s@,;:<>()"']+/.test(text)) return true;
  // Four numbers with points, commas or spaces between them. Without points only one that is an address at home for sure.
  for (const m of text.matchAll(
    /(\S*\s+)?(\d{1,3})(\s?[.,]\s?|\[\.\]| )(\d{1,3})\3(\d{1,3})\3(\d{1,3})(?![\d])/g,
  )) {
    const [all, before = '', a, mark = '', b, c, d] = m;
    const at = (m.index ?? 0) + all.length - `${a}${mark}${b}${mark}${c}${mark}${d}`.length;
    if (/[\d.]/.test(text[at - 1] ?? '')) continue;
    const n = [a, b, c, d].map(Number);
    // A subnet mask is the same in every home.
    if (n.some((x) => x > 255) || n[0] === 255) continue;
    if (isPrivate(n)) {
      if (mark.includes('.') || !counts(n)) return true;
    } else if (mark.includes('.') && !VERSION_WORD.test(before.trim())) return true;
  }
  if (/(?:^|[^\d.])192[.,/_-]168(?:[.,/_-]\d{1,3})?(?:[.,][x*])?(?![\d.]*\d)/i.test(text)) return true;
  for (const raw of text.split(/[\s,;()"'“”‘’<>]+/)) {
    const word = raw.replace(/[.!?]+$/, '');
    // MAC, also as a switch writes it, and IPv6.
    if (/^(?:[\da-f]{2}([:-]))(?:[\da-f]{2}\1){4}[\da-f]{2}$/i.test(word)) return true;
    if (/^[\da-f]{4}\.[\da-f]{4}\.[\da-f]{4}$/i.test(word) && /[a-f]/i.test(word)) return true;
    const six = word.replace(/^\[|\](?::\d+)?$/g, '').replace(/[%/].*$/, '');
    if (/^[\da-f:]+$/i.test(six) && ((six.includes('::') && six.length > 2) || six.split(':').length > 4))
      return true;
    if (AT_HOME.test(word.replace(/[:/].*$/, ''))) return true;
  }
  return false;
}

/* A value given for a secret --------------------------------------------------------------------------------------- */

const SECRET =
  '(?:pass(?:word|wd|phrase|code)?|pwd?|psk|secrets?|tokens?|login|log-in|inlog|username|user|credentials?|gebruikersnaam|ww|geheim|pin|[\\p{L}-]*(?:wachtwoord|password|sleutel|key)|(?:pin|pairing|setup|set-up|koppel|toegangs|inlog|access|login|security|beveiligings|activation|activerings|homekit|matter|wifi|wi-fi)?[ -]?code)';
const IS =
  '(?:\\s*(?:[:=]|=>|->)+\\s*|\\s+(?:is|was|are|wordt|werd|became|heet|luidt)\\s+|\\s+(?:changed|set|reset|veranderd|gewijzigd|aangepast|ingesteld)\\s+(?:to|as|naar|in|op|als)\\s+)';
const STILL =
  '(?:(?:still|now|just|only|really|simply|probably|nog|nu|steeds|gewoon|alleen|echt|altijd|always|set to|this|dit|deze)[:,]?\\s+)*';
/** Not a value though it is in quotes: what the page or the device said about it. */
const SAID =
  /^(?:wrong|refused|invalid|incorrect|not .*|read.?only|expired|missing|required|denied|unknown|empty|full|view.?only|fout|onjuist|ongeldig|geweigerd|verlopen|niet .*|alleen .*|onbekend|leeg|verplicht|admin|administrator|root|viewer|guest|user|home|beheerder|gebruiker|gast)$/i;
/** Names people write with a capital inside, and words with a digit that are no password. */
const NAMES =
  /^(?:unifi|homekit|homewizard|esphome|wifi|wi-fi|smartthings|fritz!?box|fritz!?os|homeassistant|pjlink|mqtt5?|macos|ios|ipados|iphone|ipad|oauth2?|2fa|mfa|2-?(?:step|factor|staps|traps|fa).*|youtube|github|duckdns|myuplink|nibegw|setapp|zigbee2mqtt|wpa[23]?|ipv[46]|http[s2]?|sha-?256|tls1?\.?\d*|aes-?\d+|base64|utf-?8|mp4|h26[45]|x\.?509)$/i;
const UNIT =
  /^(?:characters?|chars?|digits?|letters?|bits?|bytes?|tekens?|cijfers?|karakters?|long|lang|times?|keer|days?|dagen|hours?|uur|minutes?|minuten|years?|jaar|of|van|options?)\b/i;

/** Whether this one word looks like a password, a key or a code, and not like an ordinary word. */
function isValue(raw: string, next: string): boolean {
  const word = raw
    .replace(/^[([{<]+/, '')
    .replace(/[)\]}>.,!?;:…]+$/, '')
    .replace(/['’]s$/, '');
  if (!word || NAMES.test(word)) return false;
  // “47 11”.
  if (/^\d{1,3}$/.test(word) && /^\d/.test(next)) return true;
  // “12 characters”, “64 tekens”, version 5.0.
  if (/^\d{1,4}$/.test(word) && UNIT.test(next)) return false;
  if (/^\d{1,2}$/.test(word) || /^v?\d+(?:\.\d+)+$/i.test(word) || /^v\d+$/i.test(word)) return false;
  if (/\d/.test(word)) return true;
  // Within the word: an exclamation mark at its end is how people write, and so is a stroke between two words.
  if (/[!@#$%^&*_+=~|\\?€£§]/.test(word)) return true;
  return /\p{Ll}\p{Lu}/u.test(word);
}
/** Stronger than that: at least three of small letters, capitals, digits and signs, so it needs no “is” before it. */
function isStrong(raw: string): boolean {
  const word = raw.replace(/^[([{<"'“‘]+/, '').replace(/[)\]}>"'”’.,;:…]+$/, '');
  if (word.length < 6 || NAMES.test(word)) return false;
  const kinds = [/\p{Ll}/u, /\p{Lu}/u, /\d/, /[!@#$%^&*_+=~|\\?€£§]/].filter((k) => k.test(word));
  return kinds.length > 2;
}

const START = '(?:^|[^\\p{L}\\p{N}])';
const GIVEN = new RegExp(`${START}(${SECRET})${IS}${STILL}(\\S+)(?:\\s+(\\S+))?`, 'giu');
/** “I set the password to …”, “ik wijzig de sleutel in …”. */
const CHANGED = new RegExp(
  `${START}(?:chang|set|reset|ma[dk]|zet|wijzig|verander)[\\p{L}]*\\s+(?:[\\p{L}]+\\s+){0,2}?${SECRET}\\s+(?:to|as|naar|in|op)\\s+(\\S+)(?:\\s+(\\S+))?`,
  'giu',
);
const QUOTED = new RegExp(
  `${START}${SECRET}(?:${IS}${STILL}|\\s+)(["'“”„‘«\`])([^"'“”’»\`]{2,80})["'”“’»\`]`,
  'giu',
);
const BESIDE = new RegExp(`${START}${SECRET}\\s+(\\S+)`, 'giu');
const TURNED = new RegExp(
  `(\\S+)\\s+(?:is|was|as|als)\\s+(?:my|our|the|its|mijn|m'n|ons|onze|het|de)\\s+(?:[\\p{L}-]+\\s+){0,2}?${SECRET}(?![\\p{L}\\p{N}])`,
  'giu',
);
/** “Password hunter2”, and the second half of “my login is jan / Kaas12”. */
const TYPED = new RegExp(
  `${START}(?:(?:pass(?:word|wd|phrase|code)?|pwd?|psk|ww|[\\p{L}-]*(?:wachtwoord|password))\\s+|(?:log-?in|inlog|account|user|username|gebruiker)${IS}\\S+\\s*[/|+&]\\s*)(\\S+)`,
  'giu',
);
/** “Error code: E42”, “landcode: 31”. */
const OTHER_CODE =
  /(?:error|status|http|fout|fault|storings?|country|land|post|bar|qr|bron|source|exit)[ -]?$/i;

function holdsSecret(text: string): boolean {
  for (const { 2: said } of text.matchAll(QUOTED)) if (said && !SAID.test(said.trim())) return true;
  for (const m of text.matchAll(GIVEN)) {
    const [all, word = '', value = '', next = ''] = m;
    const at = (m.index ?? 0) + all.indexOf(word);
    if (/^code$/i.test(word) && OTHER_CODE.test(text.slice(0, at))) continue;
    if (isValue(value, next)) return true;
  }
  for (const { 1: value = '', 2: next = '' } of text.matchAll(CHANGED))
    if (!YEAR.test(value.replace(/\W+$/, '')) && isValue(value, next)) return true;
  for (const { 1: value = '' } of text.matchAll(BESIDE)) if (isStrong(value)) return true;
  for (const { 1: value = '' } of text.matchAll(TYPED))
    if (/\p{L}.*\d|\d.*\p{L}/u.test(value) && value.length > 4 && isValue(value, '')) return true;
  for (const { 1: value = '' } of text.matchAll(TURNED)) if (isValue(value, '')) return true;
  return false;
}

/* Codes ------------------------------------------------------------------------------------------------------------- */

/** How often a word goes from letters to digits or back. A model name does so a few times, a key all the time. */
function turns(word: string): number {
  let n = 0;
  const kind = (c: string) => (/\d/.test(c) ? 1 : /[a-z]/i.test(c) ? 2 : 0);
  let was = 0;
  for (const c of word) {
    const now = kind(c);
    if (now && was && now !== was) n++;
    if (now) was = now;
  }
  return n;
}
const MODEL =
  /^(?:fritz!?box|denon|marantz|nibe|nad|yamaha|onkyo|pioneer|epson|sony|benq|optoma|samsung|lg|reolink|dahua|hikvision|amcrest|axis|tapo|ubiquiti|unifi|victron|multiplus|quattro|menerga|modbus|model|type|series?|registers?|coils?|avr-?[xsc]?|sr|x|s|f|dreambox)$/i;
const PORT_WORD = /^(?:ports?|poort(?:en)?|tcp|udp|poortnummer|port-?number)$/i;
const OTHER_NUMBER =
  /^(?:error|fout|foutcode|storing|storingscode|storingen|status|http|fault|alarm|menu|paragraph|line|regel|page|pagina|step|stap)$/i;
const AMOUNT =
  /^(?:k?w|k?wh|watts?|kilowatts?|k?va|volts?|v|ma?h?|k|kelvin|lumens?|lux|rpm|ppm|euros?|eur|dollars?|liters?|litres?|m[²³23]?|meters?|metres?|mm|cm|km|kb|mb|gb|tb|mbit|kbit|mbps|baud|hz|khz|mhz|ghz|ms|seconds?|seconden|minutes?|minuten|hours?|uur|days?|dagen|px|pixels?|bytes?|bits?|devices?|apparaten|sensors?|sensoren|events?|messages?|berichten|times|keer|x)$/i;
/** What the devices Home connects listen on, and how fast a serial line goes. Someone who asks which one to use gives nothing away. */
const PORTS: ReadonlySet<string> = new Set(
  '1255 1883 1984 3671 4352 5000 5683 6053 6052 7443 8080 8123 8443 8554 8555 8883 8971 9001 10500 11443 9600 19200 38400 57600 115200'.split(
    ' ',
  ),
);
const YEAR = /^(?:19[5-9]\d|20[0-4]\d)$/;

/** Matter's and HomeKit's own QR texts, and how well-known keys begin. */
const QR =
  /(?:^|[^\w])(?:MT:[\w.-]{8,}|X-HM:|(?:sk|pk|pat|rk)[-_][\w-]{6,}|gh[opsu]_\w{6,}|xox[abp]-|eyJ[\w-]{8,}|AKIA\w{8,})/i;

function holdsCode(text: string): boolean {
  const words = text.split(/\s+/).filter(Boolean);
  const bare = words.map((w) => w.replace(/^[("'“‘[]+/, '').replace(/[)"'”’\].,!?;…]+$/, ''));
  let row: string[] = [];
  let listing = false;
  const rowHolds = () => {
    const digits = row.join('');
    const single = row.length > 3 && row.every((r) => r.length === 1);
    return (single || (row.length > 1 && digits.length > 7)) && !counts(row.map(Number));
  };
  for (const [i, word] of bare.entries()) {
    const before = bare[i - 1] ?? '';
    const after = bare[i + 1] ?? '';
    if (/^\d{1,4}$/.test(word) && !YEAR.test(word) && !PORTS.has(word) && !listing && !PORT_WORD.test(before))
      row.push(word);
    else {
      if (rowHolds()) return true;
      row = [];
    }
    if (/^[\w+/=-]+$/.test(word)) {
      const runs = word.split(/[^a-z\d]+/i);
      if (runs.some((r) => (r.length > 9 && turns(r) > 2) || (r.length > 15 && turns(r) > 0))) return true;
      if (word.length > 19 && turns(word) > 3) return true;
      // Encoded, though it happens to have no digit: it ends in “=”, or goes from small to capital and back all the time.
      if (word.length > 15 && (/=$/.test(word) || (word.match(/[a-z][A-Z]/g)?.length ?? 0) > 5)) return true;
    }
    // A port, and those named after it: “port 5000 or 8971”, “:11443”, “unifi.ui.com:443”.
    listing =
      PORT_WORD.test(before) ||
      PORT_WORD.test(word) ||
      (listing && /^(?:is|number|nummer|and|en|or|of|to|tot|naar|\/|-|\d{2,5})$/i.test(word));
    if (listing && /^:?\d{1,5}(?:[/,-]\d{1,5})*$/.test(word)) continue;
    if (/^[a-z\d.-]*:\d{2,5}$/i.test(word) && !/^\d+:/.test(word)) continue;
    // A date, a time, a resolution or a fraction.
    if (/^\d{4}-\d{1,2}-\d{1,2}(?:t.*)?$|^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}$|^\d{4}[-/]\d{2,4}$/i.test(word))
      continue;
    const digits = word.replace(/[-]/g, '');
    if (/^\d+(?:-\d+)*$/.test(word) && digits.length > 3) {
      if (YEAR.test(word) || PORTS.has(word)) continue;
      const known =
        !word.includes('-') && (MODEL.test(before) || OTHER_NUMBER.test(before) || AMOUNT.test(after));
      if (!known) return true;
    }
    if (/^[#]?\d{4,}[:#*]\d*$|^[#*]\d{4,}$/.test(word)) return true;
  }
  return rowHolds();
}

/** What of these words has to stay at home, or null when they may go. */
export function helpQuestionHolds(question: string): HelpHolds | null {
  let text = plain(question);
  if (QR.test(text)) return 'code';
  for (const [link] of text.matchAll(/[a-z][a-z\d+.-]{1,14}:\/\/[^\s"'“”<>]+/gi)) {
    const holds = linkHolds(link.replace(/[).,!?;]+$/, ''));
    if (holds) return holds;
    text = text.replace(link, ' ');
  }
  if (holdsAddress(text)) return 'address';
  if (holdsSecret(text)) return 'secret';
  return holdsCode(text) ? 'code' : null;
}

/** As long as any question from Home may be. */
export const HELP_QUESTION_MAX = 400;
/** The words as they go: one line, as every question from Home. */
export const helpWords = (question: string) => question.replace(/\s+/g, ' ').trim();
export const helpQuestionMayGo = (question: string): boolean => {
  const text = helpWords(question);
  return text.length > 0 && text.length <= HELP_QUESTION_MAX && !helpQuestionHolds(text);
};
