import { appPath, isBurrowRoutePath, type WhombatClient, withBurrow } from '@whombat/client';
import { ACCOUNT_SITE_URL, resolvePushRef } from '@whombat/client/managed';
import type { ApplianceSession, ConnectionState } from '@whombat/client/session';
import type { LinkRef } from '@whombat/core';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../components/Button';
import { COPY } from '../i18n/managed';
import { useWebI18n } from '../i18n/provider';
import { ConnectionGate } from '../managed/ConnectionGate';
import { type PendingTap, stillAtTap } from './tap';

/** The server also uses external links for local Inbox items, incidents, reports and security notices.
 * Keep just the named page and the fields it reads. In particular a link may not change boxes. */
function localPage(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value, location.origin);
  } catch {
    return null;
  }
  if ((url.origin !== location.origin && url.origin !== ACCOUNT_SITE_URL) || url.username || url.password)
    return null;
  const { pathname, searchParams, hash } = url;
  if (pathname === '/inbox' || pathname === '/needs-you') {
    const item = searchParams.get('item');
    return item ? `/inbox?item=${encodeURIComponent(item)}` : '/inbox';
  }
  if (/^\/(?:reports\/tr_[\w-]+|things\/(?:[\w.:-]|%3A)+)$/i.test(pathname)) return pathname;
  if (pathname !== '/settings') return null;
  const params = new URLSearchParams({ tab: 'appliance' });
  const section = searchParams.get('section');
  if (section && ['devices', 'backups', 'about'].includes(section)) params.set('section', section);
  if (section === 'backups' && searchParams.get('finish') === 'restore') params.set('finish', 'restore');
  return `/settings?${params}${hash === '#remote-help' ? hash : ''}`;
}

/** A message's normal link opens its thread. A tap also points to the exact reply, as a copied link does. */
export function pushPath(link: LinkRef, burrow: string): string | null {
  let path = link.type === 'external' ? localPage(link.url) : appPath(link);
  if (!path?.startsWith('/') || path.startsWith('//') || !isBurrowRoutePath(path.split(/[?#]/)[0] ?? ''))
    return null;
  if (link.type === 'message') {
    if (!link.threadRootId && link.in.type !== 'pr') {
      path = appPath({ ...link, threadRootId: link.messageId });
    }
    if (link.threadRootId || link.in.type !== 'pr') path += `#${encodeURIComponent(link.messageId)}`;
  }
  return withBurrow(path, burrow);
}

/** Direct Web Push has the row id rather than a Control ref. The box returns the same window of
 * recent notifications as push.resolve, restricted to this viewer. */
async function directTap(
  client: WhombatClient,
  burrow: string,
  id: string,
): ReturnType<typeof resolvePushRef> {
  const inbox = await client.notifications.inbox({ params: { burrow }, query: { filter: 'all' } });
  for (const section of inbox.sections) {
    const item = section.items.find((row) => row.id === id);
    if (item) return { to: 'link', burrow, link: item.link };
  }
  return { to: 'inbox', missing: true };
}

/** Keep the tap pending through reconnects. A newer click, Back or a replacement session makes
 * any answer to the previous request stale. A transport failure can be retried on the same entry. */
export function useOpenTap(
  tap: PendingTap | undefined,
  session: ApplianceSession | undefined,
  state: ConnectionState,
  client?: WhombatClient,
) {
  const viewer = useRef<{ search: string; account: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const device = tap?.device;
  const burrow = tap?.burrow;
  const ref = tap?.ref;
  const search = tap?.search;
  const opened = state.status === 'open' ? state.info : null;
  useEffect(() => {
    if (!missing) return;
    const timeout = setTimeout(() => setMissing(false), 8000);
    return () => clearTimeout(timeout);
  }, [missing]);
  useEffect(() => {
    void attempt;
    if (!search) {
      viewer.current = null;
      return;
    }
    if (!ref || !session || !opened || !stillAtTap(search)) return;
    let live = true;
    setFailed(null);
    setMissing(false);
    const current = () => {
      const now = session.state();
      return live && stillAtTap(search) && now.status === 'open' && now.info === opened;
    };
    // A discarded render (including Strict Mode's first mount) never sends a request.
    void Promise.resolve()
      .then(() => {
        if (!current()) return null;
        // A reconnect may have let in someone else. Never ask them about the first viewer’s tap.
        const account = opened.account?.id;
        if (!account || (viewer.current?.search === search && viewer.current.account !== account))
          return { to: 'inbox', missing: true } as const;
        viewer.current = { search, account };
        if (burrow) return client ? directTap(client, burrow, ref) : null;
        return resolvePushRef(session, ref);
      })
      .then((open) => {
        if (!open || !current()) return;
        if (open.to === 'inbox' && !open.missing) {
          setFailed(search);
          return;
        }
        // A missing item or a box without push.resolve can't identify a specific unread message.
        // Never pick a different approval, mark it read, or replay a URL supplied by a notification.
        const path = open.to === 'link' ? pushPath(open.link, open.burrow) : null;
        History.prototype.replaceState.call(
          history,
          {
            ...history.state,
            whombatSelection: { kind: 'box', device },
          },
          '',
          path ?? '/inbox',
        );
        window.dispatchEvent(new Event('whombat:navigate'));
        setMissing(!path);
      })
      .catch(() => {
        if (current()) setFailed(search);
      });
    return () => {
      live = false;
    };
  }, [attempt, device, burrow, ref, search, session, opened, client]);
  return {
    missing,
    failed: !!search && failed === search,
    retry() {
      if (!opened) session?.reconnectNow();
      setAttempt((n) => n + 1);
    },
  };
}

export function OpeningTap({
  name,
  retry,
  onBack,
  offline,
}: {
  name: string | null;
  retry?: () => void;
  onBack?: () => void;
  offline: boolean;
}) {
  const { t } = useWebI18n();
  return (
    <ConnectionGate
      title={name || 'Whombat'}
      text={
        offline ? COPY.connection.applianceOffline : retry ? t('copy.push.offline') : t('messages.opening')
      }
      actions={
        <>
          {retry && <Button onClick={retry}>{COPY.connection.retry}</Button>}
          {onBack && (
            <Button variant="secondary" onClick={onBack}>
              {COPY.connection.back}
            </Button>
          )}
        </>
      }
    />
  );
}
