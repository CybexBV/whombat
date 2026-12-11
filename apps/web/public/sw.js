/**
 * Web push service worker. Registered by the app shell (`navigator.serviceWorker.register('/sw.js')` +
 * subscribing with the `devices.vapidKey` public key and posting the subscription to `POST /devices`).
 * This file only needs to exist at `/sw.js` and handle two events: showing a push notification, and
 * focusing/opening its deep link on click.
 *
 * The payload is `PushPayload` (packages/core/src/contracts/notifications.ts) as JSON: `title`, `body`,
 * `path` (the app route to open), and `notificationId` (used as the notification tag so a re-push of the
 * same notification replaces rather than stacks).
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
 * cache (a worker has no `localStorage`).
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

/** Control's text when the appliance sent no preview (control `GENERIC_ALERT`). */
const CONTROL_GENERIC = { title: 'Whombat', body: 'Whombat needs you' };

/** Where the worker keeps the page's language and Whombat labels between starts. */
const LOCALE_CACHE = 'whombat-sw-locale';
const LOCALE_ENTRY = '/__whombat-locale';
const WHOMBATS_ENTRY = '/__whombat-whombats';
const ICONS_ENTRY = '/__whombat-whombat-icons';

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

/**
 * Each Whombat's agent's picture for its notifications (`{ [from]: path }`), so someone with several Whombats sees whose
 * a notification is: only a picture of this page's own (one path on this origin, a `.webp` or `.png`).
 */
const MAX_ICON_PATH_LEN = 300;
const ICON_PATH_RE = /^\/[A-Za-z0-9._~/@-]+\.(?:webp|png)$/;

function cleanIcons(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return {};
  const out = {};
  let count = 0;
  for (const [key, path] of Object.entries(value)) {
    if (count >= MAX_WHOMBAT_LABELS) break;
    if (!FROM_CODE_RE.test(key) || typeof path !== 'string') continue;
    if (path.length > MAX_ICON_PATH_LEN || !ICON_PATH_RE.test(path)) continue;
    if (path.includes('..') || path.includes('//')) continue;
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
    knownIcons = cleanIcons(await hit.json());
    return knownIcons;
  } catch {
    return {};
  }
}

async function rememberIcons(icons) {
  knownIcons = cleanIcons(icons);
  try {
    if (typeof caches === 'undefined') return;
    const cache = await caches.open(LOCALE_CACHE);
    await cache.put(ICONS_ENTRY, new Response(JSON.stringify(knownIcons)));
  } catch {
    // Non-fatal: the app's own icon shows instead.
  }
}

async function storedWhombats() {
  if (knownWhombats) return knownWhombats;
  try {
    if (typeof caches === 'undefined') return {};
    const cache = await caches.open(LOCALE_CACHE);
    const hit = await cache.match(WHOMBATS_ENTRY);
    if (!hit) return {};
    knownWhombats = cleanWhombats(await hit.json());
    return knownWhombats;
  } catch {
    return {};
  }
}

async function rememberWhombats(names) {
  knownWhombats = cleanWhombats(names);
  try {
    if (typeof caches === 'undefined') return;
    const cache = await caches.open(LOCALE_CACHE);
    await cache.put(WHOMBATS_ENTRY, new Response(JSON.stringify(knownWhombats)));
  } catch {
    // Non-fatal: notifications still route via `from`.
  }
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
  if (payload.preview === false || payload.generic === true) return true;
  return !title || (title === CONTROL_GENERIC.title && body === CONTROL_GENERIC.body);
}

/** What a managed push says: its preview, else “Whombat” and the kind's line. */
function managedText(payload, kind, language) {
  const lines = linesFor(language);
  const title = typeof payload.title === 'string' ? payload.title : '';
  const body = typeof payload.body === 'string' ? payload.body : '';
  if (withoutPreview(payload, title, body)) return { title: 'Whombat', body: lines[kind] };
  return { title, body: body || lines[kind] };
}

async function showManaged(payload) {
  const tag = typeof payload.tag === 'string' && payload.tag ? payload.tag : payload.ref;
  if (payload.clear === true || payload.clear === '1' || payload.clear === 'true') {
    for (const shown of await self.registration.getNotifications({ tag })) shown.close();
    return;
  }
  const kind = Object.hasOwn(GENERIC_TEXT, payload.kind) ? payload.kind : 'generic';
  const text = managedText(payload, kind, await currentLanguage());
  const from =
    typeof payload.from === 'string' && /^[A-Za-z0-9_-]{16,43}$/.test(payload.from) ? payload.from : null;
  let title = text.title;
  let icon = '/icon-192.png';
  const rawTitle = typeof payload.title === 'string' ? payload.title : '';
  const rawBody = typeof payload.body === 'string' ? payload.body : '';
  // Which box it is from (a Whombat: its name and agent's picture; a home: its name and the house) only where previews
  // show: without one, nothing says it.
  if (from && !withoutPreview(payload, rawTitle, rawBody)) {
    const names = await storedWhombats();
    const boxName = typeof names[from] === 'string' ? names[from].trim() : '';
    if (boxName && !title.startsWith(`${boxName} · `)) {
      title = `${boxName} · ${title}`;
    }
    const icons = await storedIcons();
    if (typeof icons[from] === 'string') icon = icons[from];
  }
  const query = `push=${encodeURIComponent(kind)}&ref=${encodeURIComponent(payload.ref)}${from ? `&from=${encodeURIComponent(from)}` : ''}`;
  await self.registration.showNotification(title, {
    body: text.body,
    tag,
    renotify: false,
    data: { path: `/?${query}` },
    icon,
    badge: '/badge-96.png',
  });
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
  await self.registration.showNotification(title, {
    body,
    tag: payload.notificationId || payload.path || undefined,
    data: { path: payload.path || '/' },
    icon: '/icon-192.png',
    badge: '/badge-96.png',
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
  if (data?.type === 'whombats' && data.names && typeof data.names === 'object') {
    // A page from before the pictures sends none: the app's own icon then.
    const done = Promise.all([rememberWhombats(data.names), rememberIcons(data.icons)]);
    if (typeof event.waitUntil === 'function') event.waitUntil(done);
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const path = event.notification.data?.path || '/';
  event.waitUntil(
    (async () => {
      const clientsList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clientsList) {
        const url = new URL(client.url);
        if (url.origin === self.location.origin && 'focus' in client) {
          await client.focus();
          if ('navigate' in client) await client.navigate(path);
          return;
        }
      }
      await self.clients.openWindow(path);
    })(),
  );
});
