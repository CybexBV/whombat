/**
 * The person's homes in Whombat's Inbox (docs/contracts/home-inbox.md, product-apps.md PAPP-05): which homes the Inbox
 * may ask, how one read is signed, what a read found and the rows it shows.
 *
 * The homes come from the person's signed passkey list alone: a box the list names that control says is a Home box,
 * reached only at its own address. The read never uses this phone's Home key or a Home session and opens no tunnel:
 * one sealed channel with a key made for it, one touch of the person's passkey, one answer, then nothing is kept.
 * Whether the Inbox asks at all is the person's choice on this phone, off until they turn it on.
 *
 * Pure: the phone brings its passkeys, its list and its route.
 */
import { homeHealthWords } from '@whombat/client/home-box';
import {
  type HomeInboxIssue,
  type HomeInboxRead,
  type HomeInboxSigner,
  homeInboxIssues,
} from '@whombat/client/home-box/v2';
import { homeBoxPath, ownLinkHostOf } from '@whombat/client/home-box-app';
import {
  canonicalAssertion,
  PasskeyError,
  type PasskeyPlatform,
  type SyncStorage,
} from '@whombat/client/managed';
import { allWhombatsWords, type HomeInboxRow } from '@whombat/client/unified';
import { interpolate } from '@whombat/core/i18n';
import {
  HOSTED_APP_RP_ID,
  PERSONAL_PASSKEY_RP_ID,
  type PersonalPasskeyList,
} from '@whombat/protocol/session';
import { fingerprint } from '@whombat/secure-channel';

/** A home the Inbox may ask: its key, pinned, and its own address. */
export interface HomeInboxTarget {
  box: string;
  host: string;
  /** The short form of its key, to tell several homes apart before one says its name. */
  short: string;
}

function shortKey(box: string): string {
  try {
    return fingerprint(box).split('-').slice(0, 2).join(' ');
  } catch {
    return box.slice(-6);
  }
}

/**
 * The homes the Inbox may ask: the boxes of the signed list that control says are Home boxes, each at its own
 * address. A box whose link didn't go through yet (`unlinked`) doesn't know the passkey, and a box without its own
 * address can't be reached without a tunnel: neither is asked. The address is only a hint, since the read pins the
 * box's key.
 */
export function homeInboxTargets(
  list: PersonalPasskeyList | null,
  unlinked: readonly string[] = [],
): HomeInboxTarget[] {
  const homes = new Set(list?.homeBoxes ?? []);
  if (!list || homes.size === 0) return [];
  const targets: HomeInboxTarget[] = [];
  for (const box of list.record.appliances) {
    if (!homes.has(box) || unlinked.includes(box) || targets.some((t) => t.box === box)) continue;
    const host = ownLinkHostOf(list.places.find((p) => p.appliance === box)?.host);
    if (!host) continue;
    targets.push({ box, host, short: shortKey(box) });
  }
  return targets;
}

type Touch = NonNullable<Awaited<ReturnType<HomeInboxSigner>>>;

/**
 * The signer of one read: the person's passkey, asked for exactly the credential of their signed list, under the
 * hosted app's RP ID and, only when the phone has no passkey there, the earlier one. A dismissed prompt, a wrong
 * credential or anything else ends the read without a second prompt.
 */
export function homeInboxSigner(
  platform: Pick<PasskeyPlatform, 'get'>,
  credentialId: string,
  rpIds: readonly string[] = [HOSTED_APP_RP_ID, PERSONAL_PASSKEY_RP_ID],
): HomeInboxSigner {
  return async (request) => {
    for (const rpId of rpIds) {
      if (request.signal.aborted) return undefined;
      try {
        const raw = await platform.get(
          {
            challenge: request.challenge,
            rpId,
            allowCredentials: [{ id: credentialId, type: 'public-key' }],
            userVerification: 'required',
            timeout: 120_000,
          },
          { signal: request.signal },
        );
        if (request.signal.aborted) return undefined;
        const assertion = canonicalAssertion(raw);
        // The Home box checks the assertion strictly; the read sends nothing it can't parse.
        return assertion.id === credentialId ? (assertion as Touch) : undefined;
      } catch (error) {
        // No passkey under this RP ID showed nothing: the next one may have it.
        if (error instanceof PasskeyError && error.code === 'none') continue;
        return undefined;
      }
    }
    return undefined;
  };
}

/** What the Inbox shows of one home now. Nothing of it outlives the Inbox showing it. */
export type HomeCheck =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'found'; home: string; issues: readonly HomeInboxIssue[]; at: Date }
  /** An older Home box or app: nothing was asked, the web shows the home instead. */
  | { state: 'older'; who: 'home_box' | 'whombat' }
  | { state: 'refused' }
  | { state: 'unreachable' };

/**
 * What a read leaves on screen. Anything but a summary drops what the home showed before; a read the person
 * cancelled leaves the home as it was before they asked.
 */
export function checkAfter(read: HomeInboxRead, now: Date): HomeCheck {
  switch (read.kind) {
    case 'summary':
      return { state: 'found', home: read.summary.home, issues: homeInboxIssues(read.summary), at: now };
    case 'unsupported':
      return { state: 'older', who: read.whoMustUpdate };
    case 'refused':
      return { state: 'refused' };
    case 'cancelled':
      return { state: 'idle' };
    default:
      return { state: 'unreachable' };
  }
}

/** Where a row opens in the home: People for joins, Settings for its backups, else its Rooms. */
function pathOf(kind: HomeInboxIssue['kind']): HomeInboxRow['path'] {
  return kind === 'joins' ? '/people' : kind === 'backup_late' ? '/settings' : '';
}

/**
 * A home's issues as the Inbox's rows, in the summary's order: what needs the owner, then a pause as a heads-up. The
 * words are All Whombats' own, so a home reads the same as it did. A row only opens the home: nothing acts on it here.
 */
export function homeIssueRows(
  home: { box: string; name: string },
  issues: readonly HomeInboxIssue[],
  locale?: string | null,
): HomeInboxRow[] {
  const w = allWhombatsWords(locale).homes;
  const look = homeHealthWords(locale).room.look;
  return issues.map((issue) => {
    const path = pathOf(issue.kind);
    const fyi = issue.kind === 'paused';
    const title =
      issue.kind === 'joins'
        ? issue.count === 1
          ? w.joinSomeone
          : w.joinsMany(issue.count)
        : issue.kind === 'backup_late'
          ? w.backupLate
          : issue.kind === 'devices'
            ? look(issue.count)
            : w.paused;
    const body = issue.kind === 'joins' ? w.joinsLine : fyi ? w.pausedLine : '';
    const spoken = [title, body]
      .filter(Boolean)
      .map((s) => (/[.?!…]$/.test(s) ? s : `${s}.`))
      .join(' ');
    return {
      key: `home:${home.box}:${issue.kind}`,
      box: home.box,
      home: home.name,
      kind: issue.kind === 'backup_late' ? 'backup' : issue.kind,
      group: fyi ? 'fyi' : 'you',
      tone: issue.kind === 'joins' || fyi ? 'info' : 'warn',
      title,
      body,
      at: null,
      path,
      label: interpolate(w.rowOn, { label: spoken, home: home.name }),
      hint: interpolate(
        path === '/people' ? w.opensPeople : path === '/settings' ? w.opensSettings : w.opensRooms,
        { home: home.name },
      ),
    };
  });
}

/** The home's page on the web, for a home or app too old for the read: the web asks for the person's own sign-in. */
export function homeWebUrl(uiOrigin: string, box: string): string {
  return `${uiOrigin.replace(/\/+$/, '')}${homeBoxPath(box)}`;
}

/** Whether this phone checks the person's homes from the Inbox: off until they turn it on, and only for them. */
export interface HomeInboxChoice {
  /** On only for the passkey owner who turned it on here; off for anyone else and with no list. */
  on(owner: string | null | undefined): boolean;
  set(owner: string, on: boolean): void;
  subscribe(listener: () => void): () => void;
}

const CHOICE_KEY = 'whombat:home-inbox-owner';

/**
 * The choice in a small file of its own, bound to the passkey's owner handle: another person signing in on this phone
 * starts with it off. Storage that fails keeps it off.
 */
export function homeInboxChoice(storage: () => SyncStorage | null | undefined): HomeInboxChoice {
  const listeners = new Set<() => void>();
  const read = (): string | null => {
    try {
      return storage()?.getItem(CHOICE_KEY) ?? null;
    } catch {
      return null;
    }
  };
  return {
    on: (owner) => !!owner && read() === owner,
    set(owner, on) {
      try {
        if (on) storage()?.setItem(CHOICE_KEY, owner);
        else storage()?.removeItem(CHOICE_KEY);
      } catch {
        // Nothing kept: it reads as off.
      }
      for (const l of [...listeners]) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
