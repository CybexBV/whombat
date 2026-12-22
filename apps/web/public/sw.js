/**
 * Web push service worker. Registered by the app shell (`navigator.serviceWorker.register('/sw.js')` +
 * subscribing with the `devices.vapidKey` public key and posting the subscription to `POST /devices`).
 * This file only needs to exist at `/sw.js` and handle two events: showing a push notification, and
 * focusing/opening its deep link on click.
 *
 * A direct push carries its burrow and Inbox row id. Its tag replaces a previous push for the same
 * notification. Older pushes still showing may have only a path.
 *
 * A managed Whombat's push comes from control (MA-18, CL-120) as `{title, body, kind, ref, tag?, clear?}`. `title`
 * and `body` are the appliance's preview (who wrote and where, the start of the message; CT-286), or control's fixed
 * “Whombat” / “Whombat needs you” when there is none, which is shown as one line per kind instead (the same words
 * as `PUSH_TEXT` in `@whombat/client/managed`, checked by `sw.test.ts`). Notifications with the same `tag` (a thread,
 * an approval; else the ref) replace each other quietly; `clear` closes the one with that tag and shows nothing. A
 * click opens `/?push=<kind>&ref=<ref>`, which the app resolves through its session.
 *
 * A push says whether it carries a preview (`preview: false` or `generic: true` means it doesn't); older pushes are
 * recognised by control's fixed text. The lines without a preview are in the person's language: the page registers the
 * worker as `/sw.js?lang=nl` and sends `{type: 'locale', lang}` when it changes, which the worker keeps in its own
 * cache (a worker has no `localStorage`). The page also sends `{type: 'whombats', names, icons}`, each box's name and
 * picture by the code its pushes carry (with more than one box), and `{type: 'homes', homes, names?}`, which codes are
 * homes'. Home's own pages can refresh just their names, without opening any Whombat.
 *
 * One origin holds two products, Whombat and Whombat Home, each installable as its own app, and this one worker (scope
 * `/`) with this browser's one subscription serves both. A home's push shows the house and Home's badge, and its tap
 * opens Home's pages (`/homebox?push=…`); a tap goes to a window of its own product (an installed Home or Whombat, or a
 * tab on its pages), never into the other product's window, and opens one when there is none.
 */

const GENERIC_TEXT = {
  message: 'New message',
  mention: 'You were mentioned',
  approval: 'Something is waiting for your approval',
  run: 'An agent has news about a run',
  update: 'Your Whombat has an update',
  backup: 'Your Whombat’s backups need a look',
  security: 'A security change on your Whombat',
  generic: 'Whombat needs you',
};

const GENERIC_TEXT_NL = {
  message: 'Nieuw bericht',
  mention: 'Je bent genoemd',
  approval: 'Er wacht iets op jouw goedkeuring',
  run: 'Een assistent heeft nieuws over een uitvoering',
  update: 'Er is een update voor je Whombat',
  backup: 'De back-ups van je Whombat vragen aandacht',
  security: 'Een beveiligingswijziging op je Whombat',
  generic: 'Whombat heeft je nodig',
};

/** The lines per language; a language without its own lines falls back to English. */
const GENERIC_BY_LANG = { en: GENERIC_TEXT, nl: GENERIC_TEXT_NL };

function linesFor(language) {
  return Object.hasOwn(GENERIC_BY_LANG, language) ? GENERIC_BY_LANG[language] : GENERIC_TEXT;
}

/**
 * A home's lines when its push has no preview (its own backups, updates and box problems never carry one): a home is
 * never “your Whombat”. The same words as `homePushText` in `@whombat/client/managed`, checked by `sw.test.ts`.
 */
const HOME_TEXT = {
  title: 'Whombat Home',
  run: 'An automation at home sent a message',
  update: 'An update of your home needs a look',
  backup: 'Your home’s backups need a look',
  security: 'Your home needs a look',
  generic: 'Something at home needs a look',
};

const HOME_TEXT_NL = {
  title: 'Whombat Home',
  run: 'Een automatisering thuis stuurde een bericht',
  update: 'Een update van je huis vraagt aandacht',
  backup: 'De back-ups van je huis vragen aandacht',
  security: 'Je huis vraagt aandacht',
  generic: 'Er vraagt iets thuis aandacht',
};

const HOME_BY_LANG = { en: HOME_TEXT, nl: HOME_TEXT_NL };

function homeLinesFor(language) {
  return Object.hasOwn(HOME_BY_LANG, language) ? HOME_BY_LANG[language] : HOME_TEXT;
}

/** A home's pushes carry the house (the page's `HOME_PUSH_ICON`). */
const HOME_ICON = '/home-icon-192.png';

/**
 * The small mark in the status bar: Whombat's face, or for a home's push Home's (the roof over the face, the same file
 * as Home's Android notification icon). White on transparent; the browser uses its shape only.
 */
const BADGE = '/badge-96.png';
const HOME_BADGE = '/home-badge-96.png';

/**
 * Home's pages on this origin: its start page and its homes (`/homebox…`), its invitation and its own sign-in pages. The
 * same paths as the page's `HOME_WEB_PAGES` and Home's app links (`APP_LINK_PATHS.home`), checked by `sw.test.ts`.
 */
const HOME_START = '/homebox';
const HOME_PAGES = ['/homebox', '/home/join', '/home/auth/verify', '/home/auth/phone'];

/** The product a page of this origin belongs to: Home's pages, else Whombat's. */
function productOfPath(pathname) {
  return HOME_PAGES.includes(pathname) || pathname.startsWith(`${HOME_START}/`) ? 'home' : 'whombat';
}

/** Control's text when the appliance sent no preview (control `GENERIC_ALERT`). */
const CONTROL_GENERIC = { title: 'Whombat', body: 'Whombat needs you' };

/** Where the worker keeps the page's language and Whombat labels between starts. */
const LOCALE_CACHE = 'whombat-sw-locale';
const LOCALE_ENTRY = '/__whombat-locale';
const WHOMBATS_ENTRY = '/__whombat-whombats';
const ICONS_ENTRY = '/__whombat-whombat-icons';
const HOMES_ENTRY = '/__whombat-homes';

function cleanLanguage(value) {
  if (typeof value !== 'string') return null;
  const primary = value.trim().toLowerCase().split(/[-_]/)[0];
  return Object.hasOwn(GENERIC_BY_LANG, primary) ? primary : null;
}

/** The language from the worker's own address (`/sw.js?lang=nl`). */
function scriptLanguage() {
  try {
    return cleanLanguage(new URL(self.location.href).searchParams.get('lang'));
  } catch {
    return null;
  }
}

let knownLanguage = null;
let knownWhombats = null;
let knownIcons = null;
let knownHomes = null;
// Route on the latest codes immediately. Until their names are ready, the previous codes
// still identify which names in the shared list belong to Home.
let pendingHomes = null;
let labelWrites = Promise.resolve();

const MAX_WHOMBAT_LABELS = 64;
const MAX_WHOMBAT_LABEL_LEN = 120;
const FROM_CODE_RE = /^[A-Za-z0-9_-]{16,43}$/;

function cleanWhombats(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return {};
  const out = {};
  let count = 0;
  for (const [key, label] of Object.entries(value)) {
    if (count >= MAX_WHOMBAT_LABELS) break;
    if (!FROM_CODE_RE.test(key) || typeof label !== 'string') continue;
    const trimmed = label.trim().slice(0, MAX_WHOMBAT_LABEL_LEN);
    if (!trimmed) continue;
    out[key] = trimmed;
    count++;
  }
  return out;
}

// A personal mark is a small, locally drawn PNG. Never fetch a path supplied by a page or
// a push, including old assistant pictures in the cache. Home keeps its fixed product icon.
const MARK_PNG = /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/;

function cleanIcons(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return {};
  const out = {};
  let count = 0;
  for (const [key, path] of Object.entries(value)) {
    if (count >= MAX_WHOMBAT_LABELS) break;
    if (!FROM_CODE_RE.test(key) || typeof path !== 'string') continue;
    if (path !== HOME_ICON && (path.length > 32768 || !MARK_PNG.test(path))) continue;
    out[key] = path;
    count++;
  }
  return out;
}

async function storedIcons() {
  if (knownIcons) return knownIcons;
  try {
    if (typeof caches === 'undefined') return {};
    const cache = await caches.open(LOCALE_CACHE);
    const hit = await cache.match(ICONS_ENTRY);
    if (!hit) return {};
    const saved = cleanIcons(await hit.json());
    knownIcons ??= saved;
    return knownIcons;
  } catch {
    return {};
  }
}

/**
 * Which of the codes a push may carry are homes': the page sends them whenever the homes this browser takes messages
 * from change, with one box too, so a home's push without a preview says a home's words. Codes only, no names.
 */
function cleanHomes(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const code of value) {
    if (out.length >= MAX_WHOMBAT_LABELS) break;
    if (typeof code === 'string' && FROM_CODE_RE.test(code) && !out.includes(code)) out.push(code);
  }
  return out;
}

async function committedHomes() {
  if (knownHomes) return knownHomes;
  try {
    if (typeof caches === 'undefined') return [];
    const cache = await caches.open(LOCALE_CACHE);
    const hit = await cache.match(HOMES_ENTRY);
    if (!hit) return [];
    const saved = cleanHomes(await hit.json());
    knownHomes ??= saved;
    return knownHomes;
  } catch {
    return [];
  }
}

async function storedHomes() {
  if (!pendingHomes && !knownHomes) await committedHomes();
  return pendingHomes ?? knownHomes ?? [];
}

async function rememberHomes(codes, labels) {
  const next = cleanHomes(codes);
  pendingHomes = next;
  if (!labels) return commitLabels();

  // Each tab can finish its own reads. Another Home update replaces this list, and a
  // complete list or sign-out commits the codes itself. Neither waits for these reads.
  const [before, names, icons] = await Promise.all([committedHomes(), storedWhombats(), storedIcons()]);
  if (pendingHomes !== next) return;
  const homes = cleanWhombats(labels);
  // Older caches can have names without icons.
  const keep = ([code]) => !before.includes(code) && !next.includes(code) && icons[code] !== HOME_ICON;
  const nextNames = Object.fromEntries(Object.entries(names).filter(keep));
  const nextIcons = Object.fromEntries(Object.entries(icons).filter(keep));
  const named = next.filter((code) => homes[code]);
  // Only a mixed list with Whombat push off can have sent a single named home.
  // A refresh from that home alone doesn't change how many Whombats the person has.
  const mixed = before.length === 1 && names[before[0]];
  if (named.length + Object.keys(nextNames).length > 1 || mixed) {
    for (const code of named) {
      nextNames[code] = homes[code];
      nextIcons[code] = HOME_ICON;
    }
  }
  return commitLabels(nextNames, nextIcons);
}

async function storedWhombats() {
  if (knownWhombats) return knownWhombats;
  try {
    if (typeof caches === 'undefined') return {};
    const cache = await caches.open(LOCALE_CACHE);
    const hit = await cache.match(WHOMBATS_ENTRY);
    if (!hit) return {};
    const saved = cleanWhombats(await hit.json());
    knownWhombats ??= saved;
    return knownWhombats;
  } catch {
    return {};
  }
}

function commitLabels(names, icons) {
  const entries = [];
  if (pendingHomes) {
    knownHomes = pendingHomes;
    pendingHomes = null;
    entries.push([HOMES_ENTRY, knownHomes]);
  }
  if (names) {
    knownWhombats = cleanWhombats(names);
    knownIcons = cleanIcons(icons);
    entries.push([WHOMBATS_ENTRY, knownWhombats], [ICONS_ENTRY, knownIcons]);
  }
  // Only writes wait their turn, so an older write can't finish over a newer list or sign-out.
  labelWrites = labelWrites.then(async () => {
    try {
      if (typeof caches === 'undefined') return;
      const cache = await caches.open(LOCALE_CACHE);
      await Promise.allSettled(
        entries.map(([key, value]) => cache.put(key, new Response(JSON.stringify(value)))),
      );
    } catch {
      // The worker still has the current list in memory.
    }
  });
  return labelWrites;
}

async function storedLanguage() {
  try {
    if (typeof caches === 'undefined') return null;
    const cache = await caches.open(LOCALE_CACHE);
    const hit = await cache.match(LOCALE_ENTRY);
    return hit ? cleanLanguage(await hit.text()) : null;
  } catch {
    return null;
  }
}

async function rememberLanguage(language) {
  knownLanguage = language;
  try {
    if (typeof caches === 'undefined') return;
    const cache = await caches.open(LOCALE_CACHE);
    await cache.put(LOCALE_ENTRY, new Response(language));
  } catch {
    // The address still carries it.
  }
}

/** The language for lines without a preview: what the page said last, else the worker's address, else English. */
async function currentLanguage() {
  if (knownLanguage) return knownLanguage;
  const language = (await storedLanguage()) || scriptLanguage() || 'en';
  knownLanguage = language;
  return language;
}

/** Whether a push carries no preview: its own flag, else control's fixed text from before the flag. */
function withoutPreview(payload, title, body) {
  if (!title || payload.preview === false || payload.generic === true) return true;
  if (payload.preview === true) return false;
  // Older senders used either one fixed fallback or the fixed English line for that kind.
  return (
    title === CONTROL_GENERIC.title &&
    (body === CONTROL_GENERIC.body ||
      (Object.hasOwn(GENERIC_TEXT, payload.kind) && body === GENERIC_TEXT[payload.kind]))
  );
}

/** What a managed push says: its preview, else “Whombat” and the kind's line. */
function managedText(payload, kind, language) {
  const lines = linesFor(language);
  const title = typeof payload.title === 'string' ? payload.title : '';
  const body = typeof payload.body === 'string' ? payload.body : '';
  if (withoutPreview(payload, title, body)) return { title: 'Whombat', body: lines[kind] };
  return { title, body: body || lines[kind] };
}

/** A refresh already has the routing codes. Don't wait for its reads or show the old labels. */
async function loadSender(from, preview) {
  const home = (await storedHomes()).includes(from);
  if (pendingHomes || (!home && !preview)) return;
  const names = await storedWhombats();
  if (!pendingHomes && !home && typeof names[from] === 'string') await storedIcons();
}

async function showManaged(payload) {
  const tag = typeof payload.tag === 'string' && payload.tag ? payload.tag : payload.ref;
  if (payload.clear === true || payload.clear === '1' || payload.clear === 'true') {
    for (const shown of await self.registration.getNotifications({ tag })) shown.close();
    return;
  }
  const kind = Object.hasOwn(GENERIC_TEXT, payload.kind) ? payload.kind : 'generic';
  const language = await currentLanguage();
  const text = managedText(payload, kind, language);
  const from =
    typeof payload.from === 'string' && /^[A-Za-z0-9_-]{16,43}$/.test(payload.from) ? payload.from : null;
  let title = text.title;
  let body = text.body;
  const rawTitle = typeof payload.title === 'string' ? payload.title : '';
  const rawBody = typeof payload.body === 'string' ? payload.body : '';
  const preview = !withoutPreview(payload, rawTitle, rawBody);
  if (from) await loadSender(from, preview);
  // Read the current list together. A sign-out or a new list can arrive during an icon lookup.
  const home = from !== null && (pendingHomes ?? knownHomes ?? []).includes(from);
  const name = from && !pendingHomes ? knownWhombats?.[from] : '';
  const boxName = typeof name === 'string' ? name.trim() : '';
  // A home's push is Home's, with its house; everything else is Whombat's, with its face.
  let icon = home ? HOME_ICON : '/icon-192.png';
  if (home && !preview) {
    // A home's own backups, updates and box problems come without a preview and hold nothing private: its name (with
    // more than one box) or “Whombat Home”, a home's line for the kind, and the house.
    const lines = homeLinesFor(language);
    title = boxName || lines.title;
    body = kind !== 'title' && Object.hasOwn(lines, kind) ? lines[kind] : lines.generic;
  }
  // Only a preview may show the Whombat name and personal mark.
  if (preview && boxName) {
    if (!title.startsWith(`${boxName} · `)) title = `${boxName} · ${title}`;
    if (!home && typeof knownIcons?.[from] === 'string') icon = knownIcons[from];
  }
  // A malformed sender mustn't look like an older push without a sender.
  const sender = from ? `&from=${from}` : payload.from === undefined ? '' : '&from=';
  const query = `push=${encodeURIComponent(kind)}&ref=${encodeURIComponent(payload.ref)}${sender}`;
  // A home's tap opens Home's pages, which open the home by its code; a Whombat's opens Whombat's start.
  const product = home ? 'home' : 'whombat';
  await self.registration.showNotification(title, {
    body,
    tag,
    renotify: false,
    data: { path: `${home ? HOME_START : '/'}?${query}`, product },
    icon,
    badge: home ? HOME_BADGE : BADGE,
  });
  // The open pages count what waits on each box from what shows: something new does. The ref tells a page that sent a
  // test that its own message came.
  if (from) {
    try {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) client.postMessage({ type: 'shown', ref: payload.ref });
    } catch {
      // They count again when they come to the front.
    }
  }
}

/**
 * The line a box's own push (one with a `path`) shows when it carries no preview, by its kind: the same grouping as the
 * box's own previews and the Android app.
 */
const ROUTED_KIND = {
  needs_you: 'approval',
  approval_updated: 'approval',
  mention: 'mention',
  reply: 'message',
  direct: 'message',
  agent_update: 'message',
  run_progress: 'run',
};

/** A box's own push: its title and body, unless it says it carries no preview, then “Whombat” and the kind's line. */
async function showRouted(payload) {
  let title = payload.title || 'Whombat';
  let body = payload.body || '';
  if (payload.preview === false || payload.generic === true) {
    const lines = linesFor(await currentLanguage());
    const kind = Object.hasOwn(ROUTED_KIND, payload.kind) ? ROUTED_KIND[payload.kind] : 'generic';
    title = 'Whombat';
    body = lines[kind];
  }
  // A direct box knows the exact Inbox id. Its linkPath can omit the reply id or name another
  // origin. Read that row in the signed-in session instead of replaying the notification's URL.
  const path =
    typeof payload.notificationId === 'string' &&
    typeof payload.burrow === 'string' &&
    /^ntf_[\w-]{1,64}$/.test(payload.notificationId) &&
    /^[a-z0-9][a-z0-9-]{0,62}$/.test(payload.burrow)
      ? `/?push=direct&ref=${payload.notificationId}&burrow=${payload.burrow}`
      : payload.path || '/';
  await self.registration.showNotification(title, {
    body,
    tag: payload.notificationId || payload.path || undefined,
    data: { path },
    icon: '/icon-192.png',
    badge: BADGE,
  });
}

self.addEventListener('push', (event) => {
  if (!event.data) return;
  let payload;
  try {
    payload = event.data.json();
  } catch {
    return;
  }
  if (typeof payload.kind === 'string' && typeof payload.ref === 'string' && !payload.path) {
    event.waitUntil(showManaged(payload));
    return;
  }
  event.waitUntil(showRouted(payload));
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (data?.type === 'locale') {
    const language = cleanLanguage(data.lang);
    if (!language) return;
    const done = rememberLanguage(language);
    if (typeof event.waitUntil === 'function') event.waitUntil(done);
    return;
  }
  if (data?.type === 'homes') {
    const done = rememberHomes(data.homes, data.names);
    if (typeof event.waitUntil === 'function') event.waitUntil(done);
    return;
  }
  if (data?.type === 'whombats' && data.names && typeof data.names === 'object') {
    // A page from before the pictures sends none: the app's own icon then.
    const done = commitLabels(data.names, data.icons);
    if (typeof event.waitUntil === 'function') event.waitUntil(done);
  }
});

/**
 * Which product a tapped notification is: what it says, else its address, else (one shown before products) whether the
 * code it carries is a home's.
 */
async function tapProduct(data, url) {
  if (data?.product === 'home' || productOfPath(url.pathname) === 'home') return 'home';
  const from = url.searchParams.get('from');
  return from && (await storedHomes()).includes(from) ? 'home' : 'whombat';
}

/** Where a tap opens: a page of this origin only, and a home's on Home's pages. */
function tapPath(product, url) {
  const start = product === 'home' ? HOME_START : '/';
  if (url.origin !== self.location.origin || url.username || url.password || url.pathname.startsWith('//'))
    return start;
  const query = url.searchParams;
  if (query.has('push')) {
    for (const key of [...query.keys()])
      if (!['push', 'ref', 'from'].includes(key) && !(key === 'burrow' && query.get('push') === 'direct'))
        query.delete(key);
    return `${start}?${query}`;
  }
  // Direct pushes carry linkPath(), sometimes with the burrow as the first segment. Only open
  // content pages, never a sign-in callback, enrolment or a supplied destination.
  if (
    product === 'home' ||
    /^\/(?:auth|join|add-device|connect|link|login|signup|claim|migrate)(?:\/|$)/.test(url.pathname) ||
    /%(?!3a)/i.test(url.pathname) ||
    !/^\/(?:[\w-]+\/)?(?:chat|feedback|chats|channels|c|pr|runs|automation-runs|reports|things|log|canvases|needs-you|inbox|settings|work|search)(?:\/[\w.:%-]+)?$/.test(
      url.pathname,
    )
  )
    return start;
  for (const key of [...query.keys()]) {
    if (!['approval', 'thread', 'repo', 'item', 'tab', 'section', 'plan', 'step', 'open'].includes(key))
      query.delete(key);
  }
  const hash = /^#msg_[\w-]+$/.test(url.hash) ? url.hash : '';
  return `${url.pathname}${url.search}${hash}`;
}

/** Whether an open window shows `product`'s pages on this origin. */
function windowOf(client, product) {
  try {
    const url = new URL(client.url);
    return url.origin === self.location.origin && productOfPath(url.pathname) === product;
  } catch {
    return false;
  }
}

// Firefox allows about a second after the click to open a window. Share one short wait across
// the cache read, listing tabs, replies and focus. Leave time for an acceptance already in transit.
const TAP_WAIT_MS = 400;
const TAP_REPLY_MS = 50;

/** A live page acknowledges once the tap is in history. A sleeping page ignores an expired offer. */
async function offerTap(client, tap, timeout) {
  const { port1, port2 } = new MessageChannel();
  try {
    const reply = new Promise((resolve) => {
      port1.onmessage = ({ data }) => {
        if (data === 'accepted' || data === 'declined') resolve(data);
      };
    });
    client.postMessage(tap, [port2]);
    return await Promise.race([reply, timeout]);
  } finally {
    port1.close();
  }
}

/** Chromium lets one click focus a tab or open a window. Save that choice until a page accepts. */
async function tryOpenTabs(tap, timeout) {
  const windows = await Promise.race([
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }),
    timeout,
  ]);
  for (const client of windows ?? []) {
    if (Date.now() >= tap.until) break;
    if (!windowOf(client, tap.product) || typeof client.focus !== 'function') continue;
    try {
      const answer = await offerTap(client, tap, timeout);
      if (answer === 'declined') continue;
      if (answer !== 'accepted') return false;
    } catch {
      // Gone, or a page this worker doesn't control yet. Try the next window.
      continue;
    }
    try {
      await Promise.race([client.focus(), timeout]);
    } catch {
      // The tap is already in this page's history. Opening it again would deliver it twice.
    }
    return true;
  }
  return false;
}

async function openTap(notification) {
  const until = Date.now() + TAP_WAIT_MS - TAP_REPLY_MS;
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), TAP_WAIT_MS);
  });
  const data = notification.data;
  let url;
  try {
    url = new URL(typeof data?.path === 'string' ? data.path : '/', self.location.origin);
  } catch {
    url = new URL('/', self.location.origin);
  }
  // If the saved Home codes take too long to read, the start page can recognise the code too.
  const product = await Promise.race([tapProduct(data, url), timeout]);
  const path = tapPath(product ?? 'whombat', url);
  let accepted = false;
  try {
    if (
      product &&
      typeof MessageChannel !== 'undefined' &&
      new URL(path, self.location.origin).searchParams.has('push')
    ) {
      accepted = await tryOpenTabs({ type: 'notification-tap', product, path, until }, timeout);
    }
  } catch {
    // The browser couldn't list its windows.
  } finally {
    clearTimeout(timer);
  }
  if (!accepted) {
    try {
      await self.clients.openWindow(path);
    } catch {
      // Leave the notification for a retry where possible. A tab's last URL can't tell us
      // whether reloading it would lose a draft or interrupt sign-in or pairing.
      return;
    }
  }
  notification.close();
}

self.addEventListener('notificationclick', (event) => {
  event.waitUntil(openTap(event.notification));
});

/**
 * The worker holds no pages or files, so a new one takes over at once (taps then go where this version says) and the
 * pages open now get it as their controller (their messages reach it from the first visit).
 */
self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});
