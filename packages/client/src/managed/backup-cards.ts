/**
 * Backups as two places side by side (Whombat docs/design-handoff/backup-places): the summary on top that says how safe
 * this Whombat is in one line (“Safe in two places”), then one card per place: the main place (“At home”: the NAS, the
 * server or the disk) and the copy away from home (a bucket the person owns, or Whombat Link), or, without that copy,
 * an open slot that offers both. Under them, the other places on the network fold into one row. Pure and shared, so
 * the web and the phone say the same; the cards are built from what Backups reads already (`backupHero`, the status,
 * the policy, the list, the places and the copy).
 */
import { backupPlaceText } from '@whombat/core/domain';
import { interpolate } from '@whombat/core/i18n';
import { formatBytes } from '@whombat/core/text';
import { LINK_BACKUP_INCLUDED_GB } from '@whombat/protocol';
import type {
  BackupCheckpointsOutput,
  BackupOffsite,
  BackupOffsiteLinkChoice,
  BackupPolicy,
  BackupServiceStatus,
} from '@whombat/protocol/session';
import { clientTree } from '../i18n/catalog';
import { BACKUP_CARDS_WORDS } from '../i18n/messages/backupCards';
import type { BackupPlacesList } from '../session/managed-ops';
import {
  type OffsiteRemoveWords,
  offsiteLinkUsage,
  offsitePlace,
  offsiteText,
  offsiteView,
} from './backup-offsite';
import {
  andList,
  type BackupHero,
  backupOptionsText,
  hhmm,
  keptText,
  longDate,
  nextBackupAt,
  relativeDay,
} from './backup-options';
import { type BackupPlaceRow, backupPlaceMark, backupPlacesText, placeWhere } from './backup-places';
import { ago } from './status-copy';

/** The cards' words in a language (English when none is given). */
export function backupCardsText(locale?: string | null) {
  return clientTree(locale, BACKUP_CARDS_WORDS);
}

export type BackupCardTone = 'ok' | 'warn' | 'bad' | 'mut';

/* The summary ------------------------------------------------------------------------------------------------- */

/** One tick under the summary's title: a check when it is good news, else what to look at. */
export interface BackupSummaryTick {
  key: 'wayBack' | 'check' | 'away';
  text: string;
  tone: BackupCardTone;
}

/**
 * The top of Backups. While backups are made and the copy away from home works: how many places keep them (“Safe in two
 * places”, “Safe at home”). When the copy away from home needs the person, that is the title. Anything wrong at the
 * main place (failing, behind, can't see, being made, none yet) keeps `backupHero`'s title, tone and shield.
 */
export interface BackupSummary {
  title: string;
  tone: BackupCardTone;
  /** The shield: the hero's state, or `away` when only the copy away from home needs the person. */
  shield: BackupHero['state'] | 'away';
  ticks: BackupSummaryTick[];
}

/** Whether the copy away from home needs the person: it fails, or only reads at Whombat Link. */
export function awayNeedsYou(offsite: BackupOffsite | null | undefined): boolean {
  return !!offsite && (offsite.state === 'failing' || offsite.link?.readOnly === true);
}

export function backupSummary(input: {
  hero: BackupHero;
  status: BackupServiceStatus | null;
  offsite: BackupOffsite | null | undefined;
  /** The main place is at home (a place on the network, or the disk). */
  atHome: boolean;
  now?: Date;
  locale?: string | null;
}): BackupSummary {
  const { hero, offsite, locale } = input;
  const W = backupCardsText(locale).summary;
  const T = backupOptionsText(locale);
  const now = input.now ?? new Date();
  const ticks: BackupSummaryTick[] = [];
  if (hero.wayBack)
    ticks.push({ key: 'wayBack', text: hero.wayBack, tone: hero.wayBackReady ? 'ok' : 'mut' });
  const drill = input.status?.recoverability.lastDrill ?? null;
  if (drill) {
    const day = relativeDay(drill.at, now, locale);
    ticks.push(
      drill.ok
        ? { key: 'check', text: T.chips.checked(day), tone: 'ok' }
        : { key: 'check', text: T.chips.checkFailed(day), tone: 'bad' },
    );
  }
  const away = awayNeedsYou(offsite);
  if (away && offsite)
    ticks.push({
      key: 'away',
      text: offsite.lastCopyAt
        ? interpolate(W.awayLast, { when: ago(offsite.lastCopyAt, locale) })
        : W.awayNever,
      tone: 'warn',
    });
  // Only a plain “backed up” turns into how many places: anything else at the main place is the one thing to know.
  if (hero.state !== 'ok' || hero.tone !== 'ok')
    return { title: hero.title, tone: hero.tone, shield: hero.state, ticks };
  if (away) return { title: W.awayNeedsYou, tone: 'warn', shield: 'away', ticks };
  // Something left out, or no passkey that can open the backups yet: backed up, but not “safe” without a word.
  if (hero.leftOut || hero.askPasskey) return { title: hero.title, tone: 'ok', shield: 'ok', ticks };
  const two = !!offsite?.lastCopyAt;
  const title = two ? W.twoPlaces : input.atHome ? W.atHome : hero.title;
  return { title, tone: 'ok', shield: 'ok', ticks };
}

/* A place's card ---------------------------------------------------------------------------------------------- */

/** A card's mark: a maker's logo (`unraid`, `whombat`, `backblaze`, …), or a plain icon where there is no maker. */
export type BackupCardMark = { logo: string } | { icon: 'disk' | 'bucket' | 'server' };

/** One line of what a place does: how often (`repeat`) and how long it keeps them (`history`). */
export interface BackupCardFact {
  icon: 'repeat' | 'history';
  text: string;
}

/** The space a place has: used, and the free space or the space there is, as a bar. */
export interface BackupCardMeter {
  /** How full it is, 0 to 1. */
  fraction: number;
  used: string;
  /** Right of the bar: the free space, or whose space it is. */
  right: string;
}

interface BackupPlaceCardBase {
  kicker: string;
  mark: BackupCardMark;
  name: string;
  /** Under the name: what it is and where on it (“Unraid · the share whombat-backups”). */
  sub: string | null;
  state: { text: string; dot: BackupCardTone };
  facts: BackupCardFact[];
  meter: BackupCardMeter | null;
  /** “22 backups”, “12 copies”; null before there are any. */
  count: string | null;
}

/** The main place's card. */
export interface BackupHomeCard extends BackupPlaceCardBase {
  /** At home (a place on the network, or the disk), else only the main place (a bucket, an SFTP server). */
  atHome: boolean;
  /** The place on the network in use, by its id in `backup.places`; null for a bucket, a server or the disk. */
  placeId: string | null;
}

/** The main place, from what Backups reads; null while it doesn't know where the backups go. */
export function backupHomeCard(input: {
  hero: BackupHero;
  status: BackupServiceStatus | null;
  policy: BackupPolicy | null;
  list: BackupCheckpointsOutput | null;
  places: BackupPlacesList | null | undefined;
  /** The place's name (“BlackBox”), or the destination's display. */
  placeName: string | null;
  now?: Date;
  locale?: string | null;
}): BackupHomeCard | null {
  const { hero, policy, list, locale } = input;
  const W = backupCardsText(locale);
  const T = backupOptionsText(locale);
  const P = backupPlacesText(locale);
  const now = input.now ?? new Date();
  const place = input.places?.currentPlaceId
    ? (input.places.places.find((p) => p.id === input.places?.currentPlaceId) ?? null)
    : null;
  const kind = input.status?.destination.kind ?? null;
  const name = place?.name ?? input.placeName;
  if (!name) return null;
  const atHome = place !== null || kind === 'disk' || kind === 'local';
  const known = kind === 'disk' || kind === 's3' || kind === 'sftp' || kind === 'rest' || kind === 'local';
  const sub = place
    ? [backupPlaceText(locale).kind(place.kind), placeWhere(place, locale)].filter(Boolean).join(' · ')
    : known
      ? W.kind[kind]
      : null;
  const mark: BackupCardMark = place
    ? { logo: backupPlaceMark(place.kind) }
    : { icon: kind === 'disk' ? 'disk' : kind === 's3' ? 'bucket' : 'server' };
  const last = hero.lastAt;
  const text =
    hero.state === 'running'
      ? T.running
      : hero.state === 'justNow'
        ? T.justNow
        : last
          ? T.backedUp(ago(last, locale))
          : hero.state === 'unknown'
            ? T.unknown
            : T.notYet;
  const dot: BackupCardTone = hero.state === 'running' || hero.state === 'unknown' ? 'mut' : hero.tone;
  const facts: BackupCardFact[] = [];
  if (policy) {
    facts.push({
      icon: 'repeat',
      text: [T.chips.frequency[policy.frequency], T.next(hhmm(nextBackupAt(policy, now)))].join(' · '),
    });
    const oldest = list?.checkpoints.at(-1)?.createdAt ?? null;
    facts.push({
      icon: 'history',
      text: [
        keptText(policy.keep, locale),
        oldest ? interpolate(W.oldest, { date: longDate(oldest, locale) }) : null,
      ]
        .filter(Boolean)
        .join(' · '),
    });
  }
  const used = list?.space?.usedBytes ?? null;
  const free = list?.space?.freeBytes ?? null;
  const meter: BackupCardMeter | null =
    used === null
      ? null
      : {
          fraction: free === null ? 0 : used / Math.max(1, used + free),
          used: P.used(formatBytes(used, locale)),
          right: free === null ? '' : P.free(formatBytes(free, locale)),
        };
  const total = list?.checkpoints.length ?? 0;
  return {
    kicker: atHome ? W.kicker.home : W.kicker.main,
    mark,
    name,
    sub,
    state: { text, dot },
    facts,
    meter,
    count: total > 0 ? W.backups(total) : null,
    atHome,
    placeId: place?.id ?? null,
  };
}

/** The storage's mark: Backblaze's, Cloudflare's, Hetzner's and Whombat's own; a plain bucket for any other S3. */
const AWAY_MARKS: Readonly<Record<BackupOffsite['provider'], BackupCardMark>> = {
  b2: { logo: 'backblaze' },
  r2: { logo: 'cloudflare' },
  hetzner: { logo: 'hetzner' },
  aws: { logo: 'aws' },
  s3: { icon: 'bucket' },
  link: { logo: 'whombat' },
};

/** The copy away from home's card. */
export interface BackupAwayCard extends BackupPlaceCardBase {
  atLink: boolean;
  /** Why it isn't copying, and when Whombat tries again; null while it works. */
  problem: string | null;
  /** At Whombat Link after Link Backup or Link ended: until when the copy is kept. */
  kept: string | null;
  /** It fails, or only reads: the card's border and the summary say so. */
  trouble: boolean;
  canCopy: boolean;
  readOnly: boolean;
  /** A read-only copy at Link while Link offers Link Backup again: *Turn on* carries on with the same copies. */
  turnOn: boolean;
  /** How the copy is stopped (Turn off, Stop keeping a copy, Stop using it here) and its confirm. */
  remove: OffsiteRemoveWords;
  /** The arrow's note between the cards, on a phone: how often a copy is made; null while none is. */
  flow: string | null;
}

export function backupAwayCard(
  offsite: BackupOffsite,
  options: { policy?: BackupPolicy | null; linkAvailable?: boolean; locale?: string | null } = {},
): BackupAwayCard {
  const { locale } = options;
  const W = backupCardsText(locale);
  const A = W.away;
  const view = offsiteView(offsite, locale, { linkAvailable: options.linkAvailable === true });
  const atLink = offsite.provider === 'link';
  const when = offsite.lastCopyAt ? ago(offsite.lastCopyAt, locale) : null;
  const trouble = offsite.state === 'failing' || view.readOnly;
  const state: BackupAwayCard['state'] = trouble
    ? { text: when ? interpolate(A.lastCopied, { when }) : A.notCopied, dot: 'warn' }
    : offsite.state === 'copying'
      ? { text: A.copying, dot: 'mut' }
      : when && offsite.state !== 'first'
        ? { text: interpolate(A.copied, { when }), dot: 'ok' }
        : { text: offsite.newestBackupAt || offsite.state !== 'first' ? A.first : A.empty, dot: 'mut' };
  const facts: BackupCardFact[] = [
    { icon: 'repeat', text: view.readOnly ? A.nothingNew : atLink ? A.daily : A.afterEach },
  ];
  // At Link the copy keeps its own days; a bucket is cleared by the same rule as the main place.
  if (atLink) facts.push({ icon: 'history', text: A.linkKeeps });
  else if (options.policy) facts.push({ icon: 'history', text: keptText(options.policy.keep, locale) });
  const space = atLink ? offsite.link : undefined;
  const meter: BackupCardMeter | null = space
    ? {
        fraction: Math.min(1, space.usedBytes / Math.max(1, space.quotaBytes)),
        used: offsiteLinkUsage(space, locale),
        right: A.account,
      }
    : null;
  const bucket = [offsite.bucket, offsite.folder].filter(Boolean).join('/');
  return {
    kicker: W.kicker.away,
    mark: AWAY_MARKS[offsite.provider],
    name:
      offsite.provider === 'link'
        ? offsiteText(locale).link.name
        : offsite.provider === 's3'
          ? offsitePlace(offsite)
          : offsiteText(locale).form.providers[offsite.provider],
    sub: atLink ? A.linkSub : bucket && bucket !== offsitePlace(offsite) ? bucket : null,
    state,
    facts,
    meter,
    count: offsite.backupsInCopy > 0 ? W.copies(offsite.backupsInCopy) : null,
    atLink,
    problem: view.problem,
    kept: view.kept,
    trouble,
    canCopy: view.canCopy,
    readOnly: view.readOnly,
    turnOn: view.turnOn,
    remove: view.remove,
    flow: trouble ? null : atLink ? W.flow.daily : W.flow.afterEach,
  };
}

/* What the cards offer ------------------------------------------------------------------------------------------ */

/** The away card's one button: Turn on (Link Backup again), What can I do? (it fails), Copy now, or none (read-only). */
export type AwayMain = 'turnOn' | 'whatCanIDo' | 'copyNow' | null;

/** The away card's ⋯ menu, in its order; `remove` is drawn as serious. */
export type AwayMenuItem = 'copyNow' | 'change' | 'useLink' | 'remove';

export function awayCardButtons(
  card: Pick<BackupAwayCard, 'atLink' | 'canCopy' | 'readOnly' | 'trouble' | 'turnOn'>,
  options: {
    /** The assistant can be asked (*What can I do?* starts a chat with it). */
    canAsk: boolean;
    /** The owner's Whombat Link choice is offered now. */
    linkAvailable: boolean;
  },
): { main: AwayMain; menu: AwayMenuItem[] } {
  const main: AwayMain = card.turnOn
    ? 'turnOn'
    : card.trouble && !card.readOnly && options.canAsk
      ? 'whatCanIDo'
      : card.readOnly
        ? null
        : 'copyNow';
  const menu: AwayMenuItem[] = [];
  if (main !== 'copyNow' && card.canCopy) menu.push('copyNow');
  menu.push('change');
  if (!card.atLink && options.linkAvailable) menu.push('useLink');
  menu.push('remove');
  return { main, menu };
}

/**
 * The main place's Change: where on the place in use, chosen again, when it has more than one location (`where`); else
 * the other places on the network, unfolded (`others`); else nothing to change from here.
 */
export function homeCardChange(
  current: BackupPlaceRow | null,
  hasOthers: boolean,
): 'where' | 'others' | null {
  if (current?.action?.kind === 'change') return 'where';
  return hasOthers ? 'others' : null;
}

/* No copy away from home yet ---------------------------------------------------------------------------------- */

/** The open slot where the copy away from home goes: why, Whombat Link (for the owner, while offered), own storage. */
export interface BackupOfferCard {
  kicker: string;
  lead: string;
  link: { title: string; meta: string; turnOn: string } | null;
  own: { title: string; meta: string; setUp: string };
}

export function backupOfferCard(input: {
  placeName: string | null;
  /** `backup.offsite`'s `link`: Whombat Link offered to the owner; null or unavailable: no Link choice. */
  link: BackupOffsiteLinkChoice | null | undefined;
  locale?: string | null;
}): BackupOfferCard {
  const { locale, link } = input;
  const O = backupCardsText(locale).offer;
  const L = offsiteText(locale).link;
  const quotaBytes = link?.quotaBytes ?? LINK_BACKUP_INCLUDED_GB * 1_000_000_000;
  return {
    kicker: backupCardsText(locale).kicker.away,
    lead: input.placeName ? interpolate(O.lead, { place: input.placeName }) : O.leadNoPlace,
    link: link?.available
      ? {
          title: L.name,
          meta:
            link.on && link.usedBytes !== null
              ? interpolate(O.linkOn, {
                  usage: offsiteLinkUsage({ usedBytes: link.usedBytes, quotaBytes }, locale),
                })
              : interpolate(O.link, { quota: formatBytes(quotaBytes, locale) }),
          turnOn: L.turnOn,
        }
      : null,
    own: { title: O.own, meta: O.ownMeta, setUp: O.setUp },
  };
}

/* The other places on the network ----------------------------------------------------------------------------- */

/** The places on the network that don't keep the backups now, folded into one row until Show. */
export interface BackupOthers {
  title: string;
  /** “the-falcon, DiskStation and pve-01”. */
  names: string;
  /** Up to three of their marks, stacked. */
  marks: string[];
}

export function backupOthers(rows: readonly BackupPlaceRow[], locale?: string | null): BackupOthers | null {
  const others = rows.filter((r) => !r.current);
  if (!others.length) return null;
  const W = backupCardsText(locale).others;
  return {
    title: W.title(others.length),
    names: andList(
      others.map((r) => r.name),
      locale,
    ),
    marks: others.slice(0, 3).map((r) => r.mark),
  };
}
