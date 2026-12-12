/**
 * A home's problems in All Whombats' Inbox (docs/decisions/multi-box.md): at most one calm row per kind per home, from
 * what its own sealed session says of its health. Devices that need a look, people waiting for the owner's yes and, for
 * the owner, backups that are late sit in Needs you; control paused is a heads-up, since someone paused it on purpose. A row only opens the home's page for
 * it; nothing in the Inbox acts on the house. Pure: the web and the phone bring their own sessions.
 */
import { interpolate } from '@whombat/core/i18n';
import type { HomeHealth } from '../boxHealth';
import type { NeedsYouListRow } from '../home/needsYouList';
import { homeHealthWords } from '../homeBox/health';
import type { HomeLiveEvent } from '../homeBox/v2/session';
import { clientTree } from '../i18n/catalog';
import { ALL_WHOMBATS_WORDS } from '../i18n/messages/allWhombats';
import { sinceText } from '../managed/updates';

/** All Whombats' own words, in the page's language. */
export function allWhombatsWords(locale?: string | null) {
  return clientTree(locale, ALL_WHOMBATS_WORDS);
}

/**
 * What the Inbox reads of a home: its health, and the names of the people waiting when the reader knows them (so one
 * waiting reads “Noor is waiting to join”).
 */
export type HomeHealthRead = HomeHealth & { joinNames?: readonly string[] | null };

export type HomeInboxKind = 'devices' | 'joins' | 'backup' | 'paused';

/** One of a home's rows in All Whombats' Inbox. */
export interface HomeInboxRow {
  /** Unique across the Inbox: `home:<box>:<kind>`. */
  key: string;
  box: string;
  /** The home's name, for the tag at the start of its line. */
  home: string;
  kind: HomeInboxKind;
  group: 'you' | 'fyi';
  tone: 'warn' | 'info';
  /** “2 devices need a look”, “Noor is waiting to join”, “Control is paused since 14:02”. */
  title: string;
  /** The second line: the split of the devices, where to say yes, what a pause means. */
  body: string;
  /** Since when, for the order among the Whombats' rows; null when it is as of now. */
  at: string | null;
  /**
   * The home's page it opens: '' its Rooms (the Needs a look card, the pause card), '/people' its People, '/settings'
   * its Settings (its backups and updates).
   */
  path: '' | '/people' | '/settings';
  /** What a screen reader says: the row's words, then on which home. */
  label: string;
  /** Where a tap goes, for a screen reader: “Opens People on Linden”. */
  hint: string;
}

export interface HomeInboxOptions {
  now?: Date;
  timeZone?: string;
  locale?: string | null;
}

const sentence = (s: string) => (/[.?!…]$/.test(s) ? s : `${s}.`);

/**
 * A home's rows in the Inbox, in its order (devices, joins, late backups, then the pause); none while it can't say
 * (`null`). The backups are its owner's, as a Whombat's are. An update that went back is on Manage's row only: the home
 * went back by itself and told its owner once.
 */
export function homeInboxRows(
  home: { box: string; name: string },
  health: HomeHealthRead | null,
  options: HomeInboxOptions = {},
): HomeInboxRow[] {
  if (!health) return [];
  const { locale } = options;
  const w = allWhombatsWords(locale).homes;
  const hw = homeHealthWords(locale);
  const make = (
    kind: HomeInboxKind,
    parts: Pick<HomeInboxRow, 'group' | 'tone' | 'title' | 'body' | 'at' | 'path'>,
  ): HomeInboxRow => {
    const spoken = [parts.title, parts.body].filter(Boolean).map(sentence).join(' ');
    return {
      key: `home:${home.box}:${kind}`,
      box: home.box,
      home: home.name,
      kind,
      ...parts,
      label: interpolate(w.rowOn, { label: spoken, home: home.name }),
      hint: interpolate(
        parts.path === '/people'
          ? w.opensPeople
          : parts.path === '/settings'
            ? w.opensSettings
            : w.opensRooms,
        { home: home.name },
      ),
    };
  };
  const rows: HomeInboxRow[] = [];

  const devices = health.devices;
  const look = devices ? Math.max(0, devices.notResponding) + Math.max(0, devices.batteryLow) : 0;
  if (devices && look > 0)
    rows.push(
      make('devices', {
        group: 'you',
        tone: 'warn',
        title: hw.room.look(look),
        body: [
          devices.notResponding > 0 ? hw.card.notResponding(devices.notResponding) : null,
          devices.batteryLow > 0 ? hw.card.batteryLow(devices.batteryLow) : null,
        ]
          .filter(Boolean)
          .join(' · '),
        at: null,
        path: '',
      }),
    );

  const waiting = Math.max(0, health.joinsWaiting);
  if (waiting > 0) {
    const name = waiting === 1 ? health.joinNames?.[0]?.trim() : null;
    rows.push(
      make('joins', {
        group: 'you',
        tone: 'info',
        title: waiting > 1 ? w.joinsMany(waiting) : name ? interpolate(w.joinNamed, { name }) : w.joinSomeone,
        body: w.joinsLine,
        at: null,
        path: '/people',
      }),
    );
  }

  // A home with no backup yet isn't late: its first one is tonight. Manage's row says “No backups yet”.
  const backup = health.box?.backup;
  const lastBackup = backup?.state === 'late' ? backup.lastAt : null;
  if (lastBackup)
    rows.push(
      make('backup', {
        group: 'you',
        tone: 'warn',
        title: w.backupLate,
        body: interpolate(w.backupLateSince, {
          since: sinceText(lastBackup, options.now, options.timeZone, locale),
        }),
        at: null,
        path: '/settings',
      }),
    );

  const paused = health.paused;
  if (paused) {
    const since = paused.since ? sinceText(paused.since, options.now, options.timeZone, locale) : null;
    rows.push(
      make('paused', {
        group: 'fyi',
        tone: 'info',
        title: since ? interpolate(w.pausedSince, { since }) : w.paused,
        body: paused.by ? interpolate(w.pausedBy, { who: paused.by }) : w.pausedLine,
        at: paused.since,
        path: '',
      }),
    );
  }
  return rows;
}

/** What a home's rows add to the Inbox's count: what needs the person (Needs you), as a Whombat's count does. */
export function homeInboxCount(rows: readonly Pick<HomeInboxRow, 'group'>[]): number {
  return rows.filter((r) => r.group === 'you').length;
}

/**
 * Whether something a home said in its session changes what the Inbox shows of it: device health, joins, people,
 * the person's own role, a pause, its own backups and updates, or that everything must be read again. Readings and
 * Compare never do.
 */
export function homeHealthChanged(event: HomeLiveEvent): boolean {
  if (event.type === 'read_again') return true;
  const message = event.message;
  switch (message.kind) {
    // The home itself: its version, its update, its last backup (sent only when one of them changed).
    case 'box':
    case 'control':
    case 'join_waiting':
    case 'zigbee_joined':
    case 'zigbee_left':
      return true;
    case 'changed':
      return message.what.some(
        (part) =>
          part === 'health' ||
          part === 'devices' ||
          part === 'joins' ||
          part === 'people' ||
          part === 'you' ||
          part === 'settings',
      );
    default:
      return false;
  }
}

/**
 * The stand-in a home's row is in the Inbox's group: the groups draw Whombat rows, and an app draws the home's own row
 * in its place (its id is the row's key). It has no buttons: nothing in the Inbox acts on the house.
 */
export function homeStandIn(row: HomeInboxRow): NeedsYouListRow {
  return {
    id: row.key,
    item: {
      id: row.key,
      ref: { kind: 'home_box', id: row.box },
      kind: 'device',
      severity: row.tone,
      title: row.title,
      body: row.body,
      at: row.at ?? new Date(0).toISOString(),
      actions: [],
      group: row.group,
    },
    group: row.group,
    glyph: 'alert',
    tone: row.tone,
    title: row.title,
    body: row.body,
    meta: '',
    state: null,
    says: null,
    href: null,
    buttons: [],
    label: row.label,
  };
}
