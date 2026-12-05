/**
 * Unified multi-Whombat workspace for `https://app.whombat.com`:
 *
 * - Hosts one `SessionPool` (`yieldFocusedSession: true`) + workspace-scoped `TabCoordinator` created inside
 *   `useEffect` (StrictMode-safe) so multiple browser tabs share one set of interactive-only background sockets,
 *   the focused `ApplianceApp` is the sole session owner for the focused box (zero duplicate sockets), bulk closes
 *   immediately on demotion, and background boxes keep `viewing.set(null)`.
 * - Renders the left `WhombatRail` ("All Whombats" at top, each Whombat below with monogram & accent colour,
 *   plus Add a Whombat and Account & billing).
 * - Resolves desktop Web Push `from` tags synchronously on initial render so the originating Whombat mounts
 *   immediately without another box consuming or wiping the query string.
 */

import {
  type ApplianceRegistry,
  type GoneReason,
  type KnownAppliance,
  type ManagedWhombats,
  tellAppliance,
} from '@whombat/client/managed';
import { createSecureSession, createSessionPool, type SessionPool } from '@whombat/client/session';
import {
  buildUnifiedInbox,
  type UnifiedChatRow,
  type UnifiedInboxRow,
  unifiedWords,
  type WhombatPoolSnapshot,
} from '@whombat/client/unified';
import { createTabCoordinator } from '@whombat/client/web';
import { type BurrowAccent, type BurrowPurpose, burrowAccentOf, burrowIsolationRisk } from '@whombat/core';
import { Inbox, MessageSquare } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import { ApplianceApp } from '../../managed/ApplianceApp';
import { type DirectEnvironment, WEB_CLIENT } from '../../managed/connect';
import { findEnrolledForIntent, parseHostedOpenIntent } from '../../managed/HostedDirectEnroll';
import type { EndpointKey } from '../../managed/keys';
import {
  localPushStore,
  readPushTap,
  readSavedPushSync,
  resolvePushFromDevice,
  syncPushWhombatNames,
} from '../../managed/webPush';
import { type UnifiedChatMessage, UnifiedChatScreen } from './UnifiedChatScreen';
import { UnifiedInboxScreen } from './UnifiedInboxScreen';
import styles from './unified.module.css';
import { type RailSelection, WhombatRail } from './WhombatRail';

export interface UnifiedAppProps {
  env: DirectEnvironment;
  registry: ApplianceRegistry;
  appliances: readonly KnownAppliance[];
  keyPair: EndpointKey;
  /** Empty string for account-free / member-only or Link-only direct boxes. */
  orgId: string;
  orgName: string | null;
  /** Account/workspace scope for cross-tab leader coordination (e.g. accountId or `'direct'`). */
  accountScope?: string;
  /** Initial selection when opened (e.g. a specific box via `?open=` or `?push=`, else "All Whombats"). */
  initialSelection?: RailSelection;
  onAddWhombat?: () => void;
  onAccount?: () => void;
  onSignOut: () => void;
  onSwitchToList: () => void;
  onNotEnrolled: (device: string) => void;
  onForget: (device: string) => void;
  onGone: (device: string, reason: GoneReason, name: string | null) => void;
  onSetUpAgain: (device: string, then: 'pair' | 'recover') => Promise<void>;
  onKit?: (device: string) => void;
  onBringBack?: (device: string, later: boolean) => void;
  whombats?: ManagedWhombats;
}

const EMPTY_SNAPSHOTS: readonly WhombatPoolSnapshot[] = [];

function isValidSelection(
  candidate: unknown,
  appliances: readonly KnownAppliance[],
): candidate is RailSelection {
  if (!candidate || typeof candidate !== 'object') return false;
  const sel = candidate as Record<string, unknown>;
  if (sel.kind === 'all' && (sel.tab === 'inbox' || sel.tab === 'chat')) return true;
  if (sel.kind === 'box' && typeof sel.device === 'string') {
    return appliances.some((a) => a.device === sel.device);
  }
  return false;
}

function initialSelectionFromUrl(
  appliances: readonly KnownAppliance[],
  lastUsed: string | null,
  fallback?: RailSelection,
): RailSelection {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    // 1. Desktop Web Push click (`/?push=<kind>&ref=<ref>&from=<from>`): match synchronously so no wrong box mounts.
    const tap = readPushTap(window.location.search);
    if (tap?.from) {
      const savedPush = readSavedPushSync();
      const matched = resolvePushFromDevice(
        savedPush?.address,
        tap.from,
        appliances.map((a) => a.device),
      );
      if (matched) return { kind: 'box', device: matched };
    }
    // 2. Explicit `?box=<device>` selection.
    const boxParam = params.get('box')?.trim();
    if (boxParam && appliances.some((a) => a.device === boxParam)) {
      return { kind: 'box', device: boxParam };
    }
    // 3. Box-page handoff (`/?open=<host>#peer=<peerId>`): pin-checked via findEnrolledForIntent.
    const openIntent = parseHostedOpenIntent(
      window.location.pathname,
      window.location.search,
      window.location.hash,
    );
    if (openIntent) {
      const hit = findEnrolledForIntent(appliances, openIntent);
      if (hit) return { kind: 'box', device: hit.device };
    }
    // 4. All Whombats route.
    if (window.location.pathname === '/all') {
      const tab = params.get('tab') === 'chat' ? 'chat' : 'inbox';
      return { kind: 'all', tab };
    }
    // 5. History state written by rail switches (preserves selected box across reloads and Back).
    const state = window.history.state as { whombatSelection?: unknown } | null;
    if (isValidSelection(state?.whombatSelection, appliances)) {
      return state.whombatSelection;
    }
    // 6. Deep route inside a Whombat (e.g. `/chats/...`, `/settings` after inner navigation cleared `?box=`).
    if (window.location.pathname !== '/' && lastUsed && appliances.some((a) => a.device === lastUsed)) {
      return { kind: 'box', device: lastUsed };
    }
  }
  if (fallback) return fallback;
  if (appliances.length === 1 && appliances[0]) {
    return { kind: 'box', device: appliances[0].device };
  }
  return { kind: 'all', tab: 'inbox' };
}

function pushSelectionUrl(next: RailSelection, targetPath?: string): void {
  if (typeof window === 'undefined') return;
  const state = { whombatSelection: next };
  if (targetPath) {
    window.history.pushState(state, '', targetPath);
    window.dispatchEvent(new PopStateEvent('popstate', { state }));
    return;
  }
  if (next.kind === 'all') {
    const url = next.tab === 'chat' ? '/all?tab=chat' : '/all';
    if (window.location.pathname + window.location.search !== url) {
      window.history.pushState(state, '', url);
    }
  } else {
    const url = `/?box=${encodeURIComponent(next.device)}`;
    if (window.location.pathname + window.location.search !== url) {
      window.history.pushState(state, '', url);
    }
  }
}

export function UnifiedApp({
  env,
  registry,
  appliances,
  keyPair,
  orgId: _orgId,
  orgName,
  accountScope = 'default',
  initialSelection,
  onAddWhombat,
  onAccount,
  onSignOut,
  onSwitchToList,
  onNotEnrolled,
  onForget,
  onGone,
  onSetUpAgain,
  onKit,
  onBringBack,
  whombats,
}: UnifiedAppProps) {
  const { locale } = useWebI18n();
  const w = unifiedWords(locale);
  const railWords = w.rail;

  const appliancesKey = appliances
    .map(
      (a) =>
        `${a.device}|${a.peerId}|${a.enrolled ? 1 : 0}|${a.name ?? ''}|${a.purpose ?? ''}|${a.accent ?? ''}|${a.ownAddress ?? ''}`,
    )
    .join('\n');
  // Stabilize parent appliance lists by content so unrelated parent renders never churn `pool.sync`.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `appliancesKey` captures every field the pool tracks.
  const stableAppliances = useMemo(() => appliances, [appliancesKey]);

  const [selection, setSelection] = useState<RailSelection>(() =>
    initialSelectionFromUrl(stableAppliances, registry.lastUsed(), initialSelection),
  );

  const registryRef = useRef(registry);
  registryRef.current = registry;
  const appliancesRef = useRef(stableAppliances);
  appliancesRef.current = stableAppliances;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const selectedPeerIdRef = useRef<string | null>(
    selection.kind === 'box'
      ? (stableAppliances.find((a) => a.device === selection.device)?.peerId ?? null)
      : null,
  );
  const pendingFocusPatchRef = useRef<{ device: string; patch: Partial<WhombatPoolSnapshot> } | null>(null);
  const pushSyncingRef = useRef<Set<string>>(new Set());
  const pushFailedRef = useRef<Set<string>>(new Set());
  const pushQueueRef = useRef<Promise<void>>(Promise.resolve());

  // Scope tab coordination to both the account and the enrolled device pins so tabs with different
  // accounts or enrollment sets never share a leader or exchange snapshots.
  const tabScope = useMemo(() => {
    const pins = stableAppliances
      .filter((a) => a.enrolled)
      .map((a) => `${a.device}:${a.peerId.slice(0, 12)}`)
      .sort()
      .join(',');
    return `${accountScope}:${pins}`;
  }, [accountScope, stableAppliances]);

  // StrictMode-safe pool + cross-tab coordinator lifecycle: each effect mount owns a fresh pool and
  // closes it cleanly on unmount without ever reusing a closed pool instance.
  const [pool, setPool] = useState<SessionPool | null>(null);
  useEffect(() => {
    const instance = createSessionPool({
      connectBackground: false,
      // ApplianceApp owns the single interactive + bulk session for the focused box; background boxes stay
      // interactive-only in the pool with viewing.set(null).
      yieldFocusedSession: true,
      createSession: ({ appliance }) =>
        createSecureSession({
          connector: env.connector({
            orgId: appliance.orgId,
            device: appliance.device,
            peerId: appliance.peerId,
            channel: 'app',
            key: keyPair,
            direct: () => registryRef.current.get(appliance.device)?.direct ?? appliance.direct,
            ownAddress: () => registryRef.current.get(appliance.device)?.ownAddress ?? appliance.ownAddress,
          }),
          client: WEB_CLIENT,
          expect: 'app',
        }),
      onMetadata: ({ device, name, purpose, accent }) => {
        const existing = registryRef.current.get(device);
        if (!existing) return;
        if (existing.name !== name || existing.purpose !== purpose || existing.accent !== accent) {
          registryRef.current.put({ ...existing, name, purpose, accent });
        }
      },
    });
    instance.sync(appliancesRef.current);
    const curSel = selectionRef.current;
    instance.focus(curSel.kind === 'box' ? curSel.device : null);
    const pending = pendingFocusPatchRef.current;
    if (pending) {
      instance.patchSnapshot(pending.device, pending.patch);
      pendingFocusPatchRef.current = null;
    }

    const coord = createTabCoordinator({
      scope: tabScope,
      onLeaderChange: (isLeader) => {
        instance.setConnectBackground(isLeader);
      },
      onSnapshots: (shared) => {
        instance.applySharedSnapshots(shared);
      },
      getSnapshots: () => instance.snapshots(),
    });
    const unsub = instance.subscribe(() => {
      coord.publish(instance.snapshots());
    });
    setPool(instance);

    return () => {
      unsub();
      coord.close();
      instance.close();
      setPool((cur) => (cur === instance ? null : cur));
    };
  }, [env, keyPair, tabScope]);

  // Keep the pool synced with enrolled appliances.
  useEffect(() => {
    pool?.sync(stableAppliances);
  }, [pool, stableAppliances]);

  // Reconcile selection when appliances change: follow peerId seamlessly if a device key migrated to
  // Control's ID, or fall back cleanly when the active Whombat was forgotten/removed.
  useEffect(() => {
    if (selection.kind !== 'box') {
      selectedPeerIdRef.current = null;
      return;
    }
    const found = stableAppliances.find((a) => a.device === selection.device);
    if (found) {
      selectedPeerIdRef.current = found.peerId;
      return;
    }
    const byPeer = selectedPeerIdRef.current
      ? stableAppliances.find((a) => a.peerId === selectedPeerIdRef.current)
      : undefined;
    const next: RailSelection = byPeer
      ? { kind: 'box', device: byPeer.device }
      : stableAppliances.length === 1 && stableAppliances[0]
        ? { kind: 'box', device: stableAppliances[0].device }
        : { kind: 'all', tab: 'inbox' };
    selectedPeerIdRef.current = byPeer
      ? byPeer.peerId
      : next.kind === 'box'
        ? (stableAppliances[0]?.peerId ?? null)
        : null;
    selectionRef.current = next;
    setSelection(next);
    if (typeof window !== 'undefined') {
      const url = next.kind === 'all' ? '/all' : `/?box=${encodeURIComponent(next.device)}`;
      window.history.replaceState({ whombatSelection: next }, '', url);
    }
  }, [stableAppliances, selection]);

  // Tag every inner history navigation (such as TanStack Router redirects/pushes inside ApplianceApp) with the
  // active Whombat so browser Back/Forward and multi-tab reloads always restore the right Whombat.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const origPush = window.history.pushState.bind(window.history);
    const origReplace = window.history.replaceState.bind(window.history);
    const withSelection = (data: unknown): unknown => {
      if (data && typeof data === 'object' && 'whombatSelection' in (data as Record<string, unknown>)) {
        return data;
      }
      const base = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
      return { ...base, whombatSelection: selectionRef.current };
    };
    window.history.pushState = (data, unused, url) => origPush(withSelection(data), unused, url);
    window.history.replaceState = (data, unused, url) => origReplace(withSelection(data), unused, url);
    return () => {
      window.history.pushState = origPush;
      window.history.replaceState = origReplace;
    };
  }, []);

  // Focus tracking: focused box yields to ApplianceApp; background boxes keep `viewing.set(null)`.
  useEffect(() => {
    pool?.focus(selection.kind === 'box' ? selection.device : null);
    if (selection.kind === 'box') {
      registryRef.current.setLastUsed(selection.device);
    }
    // Tag the active history entry so reloading a deep box route restores the same Whombat.
    if (typeof window !== 'undefined') {
      const cur = (window.history.state as Record<string, unknown> | null) ?? {};
      const existing = cur.whombatSelection as RailSelection | undefined;
      const same =
        existing?.kind === selection.kind &&
        (selection.kind === 'box'
          ? existing?.kind === 'box' && existing.device === selection.device
          : existing?.kind === 'all' && existing.tab === selection.tab);
      if (!same) {
        window.history.replaceState({ ...cur, whombatSelection: selection }, '', window.location.href);
      }
    }
  }, [pool, selection]);

  // Follow browser Back / Forward for rail selection.
  useEffect(() => {
    const applyPopSelection = (next: RailSelection) => {
      selectionRef.current = next;
      selectedPeerIdRef.current =
        next.kind === 'box'
          ? (appliancesRef.current.find((a) => a.device === next.device)?.peerId ?? null)
          : null;
      setSelection(next);
    };
    const onPop = (ev: PopStateEvent) => {
      const state = (ev.state ?? window.history.state) as { whombatSelection?: unknown } | null;
      if (isValidSelection(state?.whombatSelection, appliancesRef.current)) {
        applyPopSelection(state.whombatSelection);
        return;
      }
      if (window.location.pathname === '/all') {
        const tab = new URLSearchParams(window.location.search).get('tab') === 'chat' ? 'chat' : 'inbox';
        applyPopSelection({ kind: 'all', tab });
        return;
      }
      const boxParam = new URLSearchParams(window.location.search).get('box')?.trim();
      if (boxParam && appliancesRef.current.some((a) => a.device === boxParam)) {
        applyPopSelection({ kind: 'box', device: boxParam });
        return;
      }
      const last = registryRef.current.lastUsed();
      if (window.location.pathname !== '/' && last && appliancesRef.current.some((a) => a.device === last)) {
        applyPopSelection({ kind: 'box', device: last });
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const snapshots = useSyncExternalStore(
    useCallback((cb) => (pool ? pool.subscribe(cb) : () => {}), [pool]),
    () => (pool ? pool.snapshots() : EMPTY_SNAPSHOTS),
    () => EMPTY_SNAPSHOTS,
  );

  // Disambiguate lookalike Whombats by appending their host only when two boxes share the exact same display name.
  const displaySnapshots = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of snapshots) {
      const key = s.name.trim().toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return snapshots.map((s) => {
      const dup = (counts.get(s.name.trim().toLowerCase()) ?? 0) > 1;
      return dup && s.host ? { ...s, name: `${s.name} (${s.host})` } : s;
    });
  }, [snapshots]);

  // Share local `{ [fromCode]: name }` with the service worker and sequentially propagate Control's active push
  // handle to every connected background Whombat (avoiding localStorage races and retrying refused boxes forever).
  useEffect(() => {
    if (displaySnapshots.length === 0) return;
    const syncPush = () => {
      const saved = readSavedPushSync();
      if (!saved?.address) return;
      syncPushWhombatNames(
        saved.address,
        displaySnapshots.map((b) => ({ device: b.device, name: b.name })),
      );
      if (!env.control || !pool || !saved.handle) return;
      const store = localPushStore();
      for (const box of displaySnapshots) {
        const failKey = `${saved.handle}:${box.device}`;
        if (box.status !== 'open' || saved.appliances.includes(box.device)) continue;
        if (pushSyncingRef.current.has(failKey) || pushFailedRef.current.has(failKey)) continue;
        const handle = pool.handle(box.device);
        if (!handle) continue;
        pushSyncingRef.current.add(failKey);
        pushQueueRef.current = pushQueueRef.current.then(async () => {
          try {
            const latest = readSavedPushSync();
            if (!latest?.handle || latest.handle !== saved.handle || latest.appliances.includes(box.device)) {
              return;
            }
            await tellAppliance(handle.session, store, box.device, latest);
          } catch {
            pushFailedRef.current.add(failKey);
          } finally {
            pushSyncingRef.current.delete(failKey);
          }
        });
      }
    };
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === 'whombat:push') syncPush();
    };
    syncPush();
    window.addEventListener('whombat:push-changed', syncPush);
    window.addEventListener('storage', onStorage);
    const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    sw?.addEventListener?.('controllerchange', syncPush);
    return () => {
      window.removeEventListener('whombat:push-changed', syncPush);
      window.removeEventListener('storage', onStorage);
      sw?.removeEventListener?.('controllerchange', syncPush);
    };
  }, [displaySnapshots, env.control, pool]);

  const selectAndPush = useCallback((next: RailSelection, targetPath?: string) => {
    if (next.kind === 'box') {
      registryRef.current.setLastUsed(next.device);
      const hit = appliancesRef.current.find((a) => a.device === next.device);
      selectedPeerIdRef.current = hit?.peerId ?? null;
    } else {
      selectedPeerIdRef.current = null;
    }
    selectionRef.current = next;
    setSelection(next);
    pushSelectionUrl(next, targetPath);
  }, []);

  const handleDecideApproval = useCallback(
    async (row: UnifiedInboxRow, decision: 'approve' | 'decline') => {
      if (!pool) return;
      const handle = pool.ensureHandle(row.whombat.device);
      const burrow = row.whombat.burrowSlug;
      const number = row.item.approvalNumber;
      if (!handle || !burrow || number === undefined) return;
      await handle.client.approvals.decide({
        params: { burrow, number },
        body: { decision },
      });
      await pool.refresh(row.whombat.device);
    },
    [pool],
  );

  const loadChatMessages = useCallback(
    async (row: UnifiedChatRow): Promise<UnifiedChatMessage[]> => {
      if (!pool) return [];
      const handle = pool.ensureHandle(row.whombat.device);
      const burrow = row.whombat.burrowSlug;
      if (!handle || !burrow) return [];
      const page = await handle.client.messages.list({
        params: { burrow, conversationId: row.conversation.id },
        query: { limit: 30 },
      });
      const snap = pool.snapshotOf(row.whombat.device);
      const names = snap?.principalNames ?? {};
      const agentIds = new Set(snap?.agentPrincipalIds ?? []);
      const lastMsg = page.messages.at(-1);
      if (row.conversation.unread > 0 && lastMsg) {
        void handle.client.conversations
          .markRead({
            params: { burrow, conversationId: row.conversation.id },
            body: { messageId: lastMsg.id },
          })
          .then(() => pool.refresh(row.whombat.device))
          .catch(() => {});
      }
      return page.messages.map((m) => {
        const isAgent = agentIds.has(m.authorId);
        return {
          id: m.id,
          author: names[m.authorId] ?? (isAgent ? snap?.assistantName : null) ?? w.chat.unknownAuthor,
          text: m.text,
          at: m.createdAt,
          isAgent,
        };
      });
    },
    [pool, w.chat.unknownAuthor],
  );

  const sendChatMessage = useCallback(
    async (row: UnifiedChatRow, text: string) => {
      if (!pool) return;
      const handle = pool.ensureHandle(row.whombat.device);
      const burrow = row.whombat.burrowSlug;
      if (!handle || !burrow) return;
      await handle.client.messages.send({
        params: { burrow, conversationId: row.conversation.id },
        body: {
          text,
          clientId: `uni_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
        },
      });
      await pool.refresh(row.whombat.device);
    },
    [pool],
  );

  const selectedAppliance = useMemo(
    () =>
      selection.kind === 'box' ? (stableAppliances.find((a) => a.device === selection.device) ?? null) : null,
    [stableAppliances, selection],
  );

  const totalWaiting = useMemo(() => buildUnifiedInbox(displaySnapshots).totalCount, [displaySnapshots]);
  const totalUnread = displaySnapshots.reduce((sum, b) => sum + b.unreadChatCount, 0);

  return (
    <div className={styles.shell}>
      <WhombatRail
        boxes={displaySnapshots}
        selection={selection}
        onSelectAll={() =>
          selectAndPush(selection.kind === 'all' ? selection : { kind: 'all', tab: 'inbox' })
        }
        onSelectBox={(device) => selectAndPush({ kind: 'box', device })}
        {...(onAddWhombat && { onAdd: onAddWhombat })}
        {...(onAccount && { onAccount })}
      />

      <div className={styles.main}>
        {selection.kind === 'box' && selectedAppliance ? (
          <ApplianceApp
            key={`${selectedAppliance.device}|${keyPair.peerId}`}
            env={env}
            orgId={selectedAppliance.orgId}
            orgName={orgName}
            appliance={selectedAppliance}
            keyPair={keyPair}
            unifiedRail
            onPoolSync={(patch) => {
              if (pool) {
                pool.patchSnapshot(selectedAppliance.device, patch);
              } else {
                const prev =
                  pendingFocusPatchRef.current?.device === selectedAppliance.device
                    ? pendingFocusPatchRef.current.patch
                    : {};
                pendingFocusPatchRef.current = {
                  device: selectedAppliance.device,
                  patch: { ...prev, ...patch },
                };
              }
            }}
            onPurposeChanged={({ purpose, accent }) => {
              const p = (purpose ?? null) as BurrowPurpose | null;
              const a = (accent ?? null) as BurrowAccent | null;
              const cur = registryRef.current.get(selectedAppliance.device) ?? selectedAppliance;
              registryRef.current.put({ ...cur, purpose: p, accent: a });
              pool?.patchSnapshot(selectedAppliance.device, {
                purpose: p,
                accent: burrowAccentOf({ purpose: p, accent: a }),
                isolationRisk: burrowIsolationRisk({ purpose: p }),
              });
            }}
            onSignOut={onSignOut}
            onSwitch={onSwitchToList}
            onNotEnrolled={() => onNotEnrolled(selectedAppliance.device)}
            {...(onKit && { onKit: () => onKit(selectedAppliance.device) })}
            {...(onBringBack && { onBringBack: (later) => onBringBack(selectedAppliance.device, later) })}
            onDirect={(direct) => {
              const cur = registryRef.current.get(selectedAppliance.device) ?? selectedAppliance;
              registryRef.current.put({ ...cur, direct });
            }}
            {...(env.fakePage?.() && { page: env.fakePage() })}
            onForget={() => onForget(selectedAppliance.device)}
            onGone={(reason) => onGone(selectedAppliance.device, reason, selectedAppliance.name)}
            hasOthers={stableAppliances.length > 1}
            {...(whombats && { whombats })}
            onAccount={(accountId) => {
              const cur = registryRef.current.get(selectedAppliance.device) ?? selectedAppliance;
              if (cur.accountId !== accountId) registryRef.current.put({ ...cur, accountId });
            }}
            onSetUpAgain={(then) => onSetUpAgain(selectedAppliance.device, then)}
          />
        ) : (
          <>
            <header className={styles.allHeader}>
              <div className={styles.allTabs} role="tablist" aria-label={railWords.allWhombats}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={selection.kind === 'all' && selection.tab === 'inbox'}
                  className={cx(
                    styles.allTab,
                    selection.kind === 'all' && selection.tab === 'inbox' && styles.allTabActive,
                  )}
                  onClick={() => selectAndPush({ kind: 'all', tab: 'inbox' })}
                >
                  <Inbox size={15} aria-hidden="true" />
                  <span>{railWords.inbox}</span>
                  {totalWaiting > 0 && <span className={styles.tabCount}>{totalWaiting}</span>}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={selection.kind === 'all' && selection.tab === 'chat'}
                  className={cx(
                    styles.allTab,
                    selection.kind === 'all' && selection.tab === 'chat' && styles.allTabActive,
                  )}
                  onClick={() => selectAndPush({ kind: 'all', tab: 'chat' })}
                >
                  <MessageSquare size={15} aria-hidden="true" />
                  <span>{railWords.chat}</span>
                  {totalUnread > 0 && <span className={styles.tabCount}>{totalUnread}</span>}
                </button>
              </div>
            </header>

            {selection.kind === 'all' && selection.tab === 'chat' ? (
              <UnifiedChatScreen
                boxes={displaySnapshots}
                onOpenWhombat={(device, targetPath) => selectAndPush({ kind: 'box', device }, targetPath)}
                loadMessages={loadChatMessages}
                sendMessage={sendChatMessage}
                onStartNewChat={(device, targetPath) => selectAndPush({ kind: 'box', device }, targetPath)}
              />
            ) : (
              <UnifiedInboxScreen
                boxes={displaySnapshots}
                onOpenWhombat={(device, targetPath) => selectAndPush({ kind: 'box', device }, targetPath)}
                onDecideApproval={handleDecideApproval}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}
