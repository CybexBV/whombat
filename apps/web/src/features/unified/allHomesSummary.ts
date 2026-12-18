/**
 * What needs the person at their homes, in a Whombat's Inbox (docs/contracts/home-inbox.md).
 * The homes are the ones the person's own passkey list names as Home boxes, reached at their own address. Each is read
 * once, when the person taps Check, with a touch made for that read alone: nothing here opens a Home session, asks for a
 * passkey by itself or keeps what a read said. Whether the Inbox offers it at all is the person's choice, off at first.
 *
 * Pure apart from the choice's storage, which the page hands in.
 */
import { homeHealthWords } from '@whombat/client/home-box';
import {
  type HomeBoxReach,
  type HomeInboxIssue,
  type HomeInboxRead,
  type HomeInboxSigner,
  homeInboxIssues,
} from '@whombat/client/home-box/v2';
import { canonicalAssertion, type PasskeyPlatform } from '@whombat/client/managed';
import { allWhombatsWords } from '@whombat/client/unified';
import { interpolate } from '@whombat/core/i18n';
import type { PersonalPasskeyList } from '@whombat/protocol/session';

/** One home the Inbox may read: its key from the signed list, and its own address. */
export interface HomeIssueTarget {
  box: string;
  reach: HomeBoxReach[];
}

/**
 * The homes a check may read: the signed list's boxes that control says are Home boxes, in the list's order, each with
 * the own address control gave for it. Control's word only picks among the boxes the signature covers; a box without an
 * address can't be reached from a browser and is left out, as is any in `exclude` (the homes another overview shows).
 */
export function homeIssueTargets(
  list: PersonalPasskeyList | null,
  exclude: Iterable<string> = [],
): HomeIssueTarget[] {
  if (!list?.homeBoxes?.length) return [];
  const homes = new Set(list.homeBoxes);
  const skip = new Set(exclude);
  const targets: HomeIssueTarget[] = [];
  for (const box of list.record.appliances) {
    if (!homes.has(box) || skip.has(box)) continue;
    const host = list.places.find((p) => p.appliance === box)?.host;
    if (!host) continue;
    targets.push({ box, reach: [{ route: 'own_link', host }] });
  }
  return targets;
}

/** How long the person has to touch their passkey for one check. */
export const HOME_ISSUES_TOUCH_MS = 120_000;

type HomeInboxTouch = NonNullable<Awaited<ReturnType<HomeInboxSigner>>>;

/**
 * Asks the person's own passkey (the list's credential, under this page's RP ID) to sign one read's challenge. A prompt
 * they dismiss, that times out or that answers with another passkey gives no touch: the read then ends as cancelled.
 */
export function homeIssueSigner(
  platform: Pick<PasskeyPlatform, 'get'>,
  credentialId: string,
  rpId: string,
): HomeInboxSigner {
  return async (request) => {
    try {
      const raw = await platform.get(
        {
          challenge: request.challenge,
          rpId,
          allowCredentials: [{ id: credentialId, type: 'public-key' }],
          userVerification: 'required',
          timeout: HOME_ISSUES_TOUCH_MS,
        },
        { signal: request.signal },
      );
      const touch = canonicalAssertion(raw);
      return touch.id === credentialId ? (touch as HomeInboxTouch) : undefined;
    } catch {
      return undefined;
    }
  };
}

/** Where an issue's row opens on its home: Rooms (its Needs a look and pause cards), People, or Settings (backups). */
export type HomeIssuePath = '' | '/people' | '/settings';

/** One issue of one home, as the Inbox draws it: its words and the home's page that acts on it. */
export interface HomeIssueRow {
  /** Unique in the Inbox: `home-issue:<box>:<kind>`. */
  key: string;
  box: string;
  /** The home's name, for the tag on its line. */
  home: string;
  kind: HomeInboxIssue['kind'];
  tone: 'warn' | 'info';
  title: string;
  body: string;
  path: HomeIssuePath;
  /** What a screen reader says: the row's words, then on which home. */
  label: string;
  /** Where a tap goes: “Opens People on Linden”. */
  hint: string;
}

const sentence = (s: string) => (/[.?!…]$/.test(s) ? s : `${s}.`);

/**
 * A home's issues as rows, in the summary's order, in the words the existing home rows use. A summary says only kinds
 * and counts, so no row names a person or a device, or says since when.
 */
export function homeIssueRows(
  home: { box: string; name: string },
  issues: readonly HomeInboxIssue[],
  locale?: string | null,
): HomeIssueRow[] {
  const w = allWhombatsWords(locale).homes;
  const hw = homeHealthWords(locale);
  return issues.map((issue) => {
    const parts: Pick<HomeIssueRow, 'tone' | 'title' | 'body' | 'path'> =
      issue.kind === 'joins'
        ? {
            tone: 'info',
            title: issue.count > 1 ? w.joinsMany(issue.count) : w.joinSomeone,
            body: w.joinsLine,
            path: '/people',
          }
        : issue.kind === 'backup_late'
          ? { tone: 'warn', title: w.backupLate, body: '', path: '/settings' }
          : issue.kind === 'devices'
            ? { tone: 'warn', title: hw.room.look(issue.count), body: '', path: '' }
            : { tone: 'info', title: w.paused, body: w.pausedLine, path: '' };
    const spoken = [parts.title, parts.body].filter(Boolean).map(sentence).join(' ');
    const opens =
      parts.path === '/people' ? w.opensPeople : parts.path === '/settings' ? w.opensSettings : w.opensRooms;
    return {
      key: `home-issue:${home.box}:${issue.kind}`,
      box: home.box,
      home: home.name,
      kind: issue.kind,
      ...parts,
      label: interpolate(w.rowOn, { label: spoken, home: home.name }),
      hint: interpolate(opens, { home: home.name }),
    };
  });
}

/** What one home's line says now. Anything but a summary shows nothing of the home's issues. */
export type HomeIssueState =
  | { kind: 'idle' }
  /** `asking`: the home answered and the person's passkey is being asked. */
  | { kind: 'checking'; asking: boolean }
  | { kind: 'summary'; name: string; issues: readonly HomeInboxIssue[] }
  /** The home (or this page) doesn't speak the read: offer the home's own pages, where the person signs in. */
  | { kind: 'older'; who: 'home_box' | 'whombat' }
  | { kind: 'refused' }
  | { kind: 'unreachable' };

/** What a finished read leaves on the home's line: a summary, or why there is none (a dismissed touch: as before). */
export function homeIssueStateOf(read: HomeInboxRead): HomeIssueState {
  switch (read.kind) {
    case 'summary':
      return { kind: 'summary', name: read.summary.home, issues: homeInboxIssues(read.summary) };
    case 'unsupported':
      return { kind: 'older', who: read.whoMustUpdate };
    case 'refused':
      return { kind: 'refused' };
    case 'cancelled':
      return { kind: 'idle' };
    default:
      return { kind: 'unreachable' };
  }
}

/* The person's choice ----------------------------------------------------------------------------------------- */

/** Whether this browser offers the homes' issues in the Inbox, per person (their passkey's owner handle). */
export interface HomeIssuesChoice {
  get(owner: string): boolean;
  set(owner: string, on: boolean): void;
  subscribe(listener: () => void): () => void;
}

const CHOICE_KEY = 'whombat:home-issues:';

/**
 * The choice in this browser's storage: on only once the person turned it on, so a new browser starts with it off. A
 * storage that fails keeps it off. Another tab's change is heard too.
 */
export function createHomeIssuesChoice(storage: () => Storage | null | undefined): HomeIssuesChoice {
  const listeners = new Set<() => void>();
  const tell = () => {
    for (const l of [...listeners]) l();
  };
  let hearing = false;
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(CHOICE_KEY)) tell();
  };
  return {
    get(owner) {
      try {
        return storage()?.getItem(CHOICE_KEY + owner) === 'on';
      } catch {
        return false;
      }
    },
    set(owner, on) {
      try {
        if (on) storage()?.setItem(CHOICE_KEY + owner, 'on');
        else storage()?.removeItem(CHOICE_KEY + owner);
      } catch {
        // Kept nowhere: it reads as off.
      }
      tell();
    },
    subscribe(listener) {
      listeners.add(listener);
      if (!hearing && typeof window !== 'undefined') {
        hearing = true;
        window.addEventListener('storage', onStorage);
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && hearing) {
          hearing = false;
          window.removeEventListener('storage', onStorage);
        }
      };
    },
  };
}
