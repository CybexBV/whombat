/**
 * Read in the app, gone from the shade (MN-04), self-hosted and managed alike. Every way of reading — opening an inbox
 * row, reading a conversation or a thread, opening a notification, reading on another device (`notification.read`,
 * MN-03), deciding an approval — ends in the cached inbox, so this watches the cache (and the event, for rows the
 * cache doesn't hold) rather than each path: a moment after a change it asks Android what is in the shade, resolves a
 * managed push's ref once through the session, and cancels what `readInShade` says was read. Also on coming back to
 * the foreground and when a push reaches the running app. Android's shade comes from the native module (without it,
 * in tests, it does nothing), iOS's from its notification center (`phoneNotifications`). Only the open Whombat's
 * notifications are looked at: another Whombat's refs mean nothing to this one, and they wait for the person to switch
 * (`elsewhere.ts`).
 */
import { useQueryClient } from '@tanstack/react-query';
import { resolvePushRef } from '@whombat/client/managed';
import { cachedData, parseKey } from '@whombat/client/query';
import { useRealtimeEvent } from '@whombat/client/react';
import type { InboxResponse } from '@whombat/core';
import { useEffect, useMemo, useRef } from 'react';
import { AppState } from 'react-native';
import { WhombatLive } from '../../modules/whombat-live';
import { useBurrowBase } from '../data/BurrowProvider';
import { useManaged } from '../managed/context';
import { sentHere } from './elsewhere';
import { knownPushRefs } from './knownRefs';
import { phoneNotifications } from './phoneNotifications';
import { inboxRows, noteRead, readInShade, refsToResolve, type ShadeTarget } from './shade';
import { codeFor, pushAddress, readShadeAgain } from './useElsewhere';

/** Changes closer together than this are looked at once. */
const SETTLE_MS = 400;

const GONE_PREFIX = 'gone:';

/** Scoped key for a missing ref so a `gone` answer on one Whombat never poisons another. */
export function goneRefKey(applianceId: string, ref: string): string {
  return `${GONE_PREFIX}${applianceId}\u0000${ref}`;
}

/**
 * Target view for one Whombat: resolved links are shared across the app, while `gone` entries are scoped to this
 * Whombat's appliance id so an unresolved ref on Box A can never mark Box B's ref as gone.
 */
export function targetsForAppliance(
  targets: ReadonlyMap<string, ShadeTarget>,
  applianceId: string | null,
): ReadonlyMap<string, ShadeTarget> {
  return {
    get(ref: string): ShadeTarget | undefined {
      const known = targets.get(ref);
      if (known && known !== 'gone') return known;
      if (applianceId) {
        const gone = targets.get(goneRefKey(applianceId, ref));
        if (gone === 'gone') return 'gone';
      }
      return undefined;
    },
    has(ref: string): boolean {
      const known = targets.get(ref);
      if (known && known !== 'gone') return true;
      return applianceId !== null && targets.get(goneRefKey(applianceId, ref)) === 'gone';
    },
  } as ReadonlyMap<string, ShadeTarget>;
}

export function NotificationShadeBridge() {
  const { slug } = useBurrowBase();
  const qc = useQueryClient();
  const managed = useManaged();
  const applianceId = managed?.applianceId ?? null;
  const connected = managed?.connection.status === 'open';
  const latest = useRef({ slug, qc, managed });
  latest.current = { slug, qc, managed };
  const reads = useRef({ ids: new Set<string>(), allBefore: null as number | null });
  const readScope = useRef<string>(`${applianceId ?? ''}:${slug}`);

  // Reset burrow-scoped "mark all read" watermark when switching burrows or Whombats.
  useEffect(() => {
    const scope = `${applianceId ?? ''}:${slug}`;
    if (readScope.current === scope) return;
    readScope.current = scope;
    reads.current.allBefore = null;
  }, [slug, applianceId]);

  const check = useMemo(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let running = false;
    let again = false;
    let disposed = false;
    const run = async () => {
      if (disposed) return;
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        const { slug: burrow, qc: cache, managed: m } = latest.current;
        const boxId = m?.applianceId ?? null;
        const here = m ? codeFor(pushAddress.get(), m.applianceId) : null;
        const shade = (await phoneNotifications.shade()).filter((n) => sentHere(n, here));
        if (disposed || !shade.length) return;
        const targets = targetsForAppliance(knownPushRefs, boxId);
        const session = m && m.connection.status === 'open' ? m.session : null;
        if (session && boxId) {
          const byRef = new Map(shade.flatMap((n) => (n.ref ? [[n.ref, n] as const] : [])));
          for (const ref of refsToResolve(shade, targets)) {
            if (disposed) return;
            const open = await resolvePushRef(session, ref);
            if (disposed || latest.current.managed?.applianceId !== boxId) return;
            if (open.to === 'link') knownPushRefs.set(ref, { burrow: open.burrow, link: open.link });
            else if (open.to === 'inbox' && open.missing && here !== null && byRef.get(ref)?.from === here) {
              knownPushRefs.set(goneRefKey(boxId, ref), 'gone');
            }
          }
        }
        if (
          disposed ||
          latest.current.slug !== burrow ||
          (latest.current.managed?.applianceId ?? null) !== boxId
        )
          return;
        const inboxes = cachedData<InboxResponse>(cache, 'notifications.inbox')
          .filter(({ key }) => parseKey(key)?.params.burrow === burrow)
          .map(({ data }) => data);
        const tags = readInShade({
          shade,
          burrow,
          rows: inboxRows(inboxes),
          reads: reads.current,
          targets,
        });
        await phoneNotifications.cancel(tags);
        if (!disposed && tags.length) void readShadeAgain();
      } catch {
        // The shade stays as it is; the next change looks again.
      } finally {
        running = false;
        if (again && !disposed) {
          again = false;
          schedule();
        }
      }
    };
    const schedule = () => {
      if (disposed || !phoneNotifications.available() || timer) return;
      timer = setTimeout(() => {
        timer = null;
        void run();
      }, SETTLE_MS);
    };
    const cancel = () => {
      disposed = true;
      again = false;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const reset = () => {
      disposed = false;
    };
    return { schedule, cancel, reset };
  }, []);

  useRealtimeEvent('notification.read', (e) => {
    noteRead(reads.current, e, Date.now());
    check.schedule();
  });

  useEffect(() => {
    if (connected) check.schedule();
  }, [connected, check]);

  useEffect(() => {
    check.reset();
    check.schedule();
    const offCache = qc.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'success') return;
      if (parseKey(event.query.queryKey)?.endpointId === 'notifications.inbox') check.schedule();
    });
    const offAddress = pushAddress.subscribe(() => check.schedule());
    const appState = AppState.addEventListener('change', (next) => next === 'active' && check.schedule());
    const offs = [WhombatLive.onPush(check.schedule), phoneNotifications.onPush(check.schedule)];
    return () => {
      check.cancel();
      offCache();
      offAddress();
      appState.remove();
      for (const off of offs) off();
    };
  }, [qc, check]);

  return null;
}
