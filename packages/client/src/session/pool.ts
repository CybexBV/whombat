/**
 * Multi-Whombat session pool shared by web (`app.whombat.com`) and mobile.
 *
 * Keeps one interactive-only session per enrolled Whombat and enforces three multi-box optimizations:
 * 1. Background sessions never call `warmBulk()` — bulk sockets are opened lazily only for the focused Whombat, and
 *    released on demotion (or yielded completely when an external focused view like `ApplianceApp` owns the session).
 * 2. Background sessions report `viewing.set(null)` so they never suppress phone push notifications.
 * 3. Background sessions fetch only lightweight summaries (`me.get`, `bootstrap`/`home.overview` for owners, or
 *    `channels.list`/`channels.people` for invited members) and refresh on throttled realtime updates; one
 *    offline/updating/broken box never disrupts the rest.
 *
 * Follower browser tabs (see `@whombat/client/web` `createTabCoordinator`) can run with `connectBackground: false`
 * and receive live summaries via `applySharedSnapshots()` without multiplying WebSockets per tab.
 */

import {
  type AgentLook,
  agentLookOf,
  burrowAccentOf,
  burrowIsolationRisk,
  type ConversationSummary,
  type NeedsYouItem,
  needsYouGroupOf,
  topics,
} from '@whombat/core';
import { whombatHomeApi, whombatSpeaksHomeV2 } from '../homeBox/v2/whombat';
import { createClient, type WhombatClient } from '../http/client';
import type { KnownAppliance } from '../managed/registry';
import { healthToneFromThings } from '../unified/switch';
import type { WhombatPoolSnapshot, WhombatPoolStatus } from '../unified/types';
import type { ApplianceSession, ConnectionState, SessionSubscription } from './types';
import { type ScreenView, ViewingReporter } from './viewing';

export interface PoolSessionFactoryInput {
  appliance: KnownAppliance;
}

export interface SessionPoolOptions {
  /** Creates a session for one Whombat (caller wires direct/door/relay connectors and device identity). */
  createSession(input: PoolSessionFactoryInput): ApplianceSession;
  /** Optional custom client factory (defaults to `createClient({ session })`). */
  createClient?(session: ApplianceSession): WhombatClient;
  /**
   * Whether unfocused background Whombats automatically connect.
   * Defaults to `true`. Follower browser tabs set this to `false` until they become leader or focus a box.
   */
  connectBackground?: boolean;
  /**
   * When `true`, the focused Whombat's session is owned externally (e.g. by `ApplianceApp`), so the pool detaches
   * its background socket for that device while it is focused and resumes an interactive-only background socket
   * once focus leaves. Prevents opening duplicate sessions to the focused Whombat.
   */
  yieldFocusedSession?: boolean;
  /**
   * When `true` (and `yieldFocusedSession` is `false`), the focused UI owns its initial reads and syncs summary
   * counts into the pool via `patchSnapshot`, so the pool skips duplicate summary refreshes for the focused box.
   */
  skipFocusedRefresh?: boolean;
  /** Minimum interval between realtime-triggered summary refreshes (ms). Default 2500 ms. */
  refreshThrottleMs?: number;
  /** Back-compat alias for `refreshThrottleMs`. */
  refreshDebounceMs?: number;
  /** How long an on-demand follower session stays open after `ensureHandle` before releasing (ms). Default 30 000 ms. */
  onDemandHoldMs?: number;
  /**
   * Optional callback whenever a Whombat's metadata (name, purpose, accent, and its agent's name and look when known)
   * refreshes from bootstrap.
   */
  onMetadata?(update: {
    device: string;
    name: string;
    purpose: WhombatPoolSnapshot['purpose'];
    accent: WhombatPoolSnapshot['accent'];
    assistantName?: string | null;
    assistantLook?: AgentLook | null;
  }): void;
}

export interface PooledWhombatHandle {
  readonly device: string;
  readonly appliance: KnownAppliance;
  readonly session: ApplianceSession;
  readonly client: WhombatClient;
}

export interface SessionPool {
  /** Synchronizes the pool with the current list of known Whombats (opens added, closes removed). */
  sync(appliances: readonly KnownAppliance[]): void;
  /** Switches whether unfocused background boxes stay connected (used when browser tab leadership changes). */
  setConnectBackground(enabled: boolean): void;
  /**
   * Focuses one Whombat (null = "All Whombats" overview).
   * Focusing warms the focused box's bulk connection lazily (unless `yieldFocusedSession` is enabled, in which case
   * the pool yields the socket to the external focused view) and clears `viewing.set` on all unfocused boxes.
   */
  focus(deviceId: string | null): void;
  /** Reports which screen is open on `deviceId`; ignored if `deviceId` is not currently focused. */
  setViewing(deviceId: string, view: ScreenView | null): void;
  /** Applies an external snapshot update (for example from a focused `ApplianceApp`). */
  patchSnapshot(deviceId: string, patch: Partial<WhombatPoolSnapshot>): void;
  /** Triggers a summary refresh for one Whombat (or all connected Whombats when omitted). */
  refresh(deviceId?: string): Promise<void>;
  /** Probes every open pooled session (or triggers immediate reconnect when reconnecting) after tab resume or network change. */
  probeAll?(options?: { onlyIfChecking?: boolean; fast?: boolean }): void;
  /** Injects live snapshots broadcast from the leader tab (used by follower tabs to avoid duplicate sockets). */
  applySharedSnapshots(snapshots: readonly WhombatPoolSnapshot[]): void;
  /** Returns the live session + client handle for a Whombat, opening it lazily if needed. */
  ensureHandle(deviceId: string): PooledWhombatHandle | null;
  /** Returns the existing handle if already open/created, without dialing. */
  handle(deviceId: string): PooledWhombatHandle | null;
  /** Current ordered snapshot array (referentially stable between updates for `useSyncExternalStore`). */
  snapshots(): readonly WhombatPoolSnapshot[];
  /** Snapshot for a single Whombat. */
  snapshotOf(deviceId: string): WhombatPoolSnapshot | null;
  /** Subscribes to any snapshot change; returns unsubscribe function. */
  subscribe(listener: () => void): () => void;
  /** Closes every session and timer. */
  close(): void;
}

interface PoolEntry {
  appliance: KnownAppliance;
  session: ApplianceSession | null;
  client: WhombatClient | null;
  viewing: ViewingReporter | null;
  offState: (() => void) | null;
  subscription: SessionSubscription | null;
  subscribedTopics: string;
  burrowId: string | null;
  principalId: string | null;
  refreshTimer: ReturnType<typeof setTimeout> | null;
  onDemandTimer: ReturnType<typeof setTimeout> | null;
  onDemandUntil: number;
  lastRefreshAt: number;
  refreshing: boolean;
  refreshQueued: boolean;
  bulkWarmed: boolean;
  bootstrapped: boolean;
  snapshot: WhombatPoolSnapshot;
}

/** Counts visible (non-quiet) Needs you items, as the Inbox badge does. */
export function countVisibleNeedsYou(items: readonly NeedsYouItem[]): number {
  let count = 0;
  for (const item of items) {
    const group = item.group ?? needsYouGroupOf(item);
    if (group !== 'quiet') count++;
  }
  return count;
}

/** Maps a live `ApplianceSession` connection state to a `WhombatPoolSnapshot` status patch. */
export function poolStatusFromConnection(state: ConnectionState): {
  status: WhombatPoolStatus;
  error: string | null;
} {
  switch (state.status) {
    case 'idle':
    case 'connecting':
      return { status: 'connecting', error: null };
    case 'open':
      return state.info.channel === 'app'
        ? { status: 'open', error: null }
        : { status: 'unenrolled', error: null };
    case 'reconnecting':
      if (state.reason === 'busy') return { status: 'updating', error: null };
      return { status: 'offline', error: null };
    case 'closed':
      if (state.reason === 'revoked') return { status: 'revoked', error: state.detail ?? null };
      if (state.reason === 'not_enrolled') return { status: 'unenrolled', error: state.detail ?? null };
      if (state.reason === 'busy') return { status: 'updating', error: state.detail ?? null };
      return { status: 'offline', error: state.detail ?? null };
  }
}

function hostFromOwnAddress(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname;
  } catch {
    return url.replace(/^https?:\/\//, '').replace(/\/.*$/, '') || null;
  }
}

function initialSnapshot(appliance: KnownAppliance, focused: boolean): WhombatPoolSnapshot {
  const purpose = appliance.purpose ?? null;
  return {
    device: appliance.device,
    name: appliance.name ?? appliance.device,
    burrowSlug: null,
    purpose,
    accent: burrowAccentOf({ purpose, accent: appliance.accent ?? null }),
    isolationRisk: burrowIsolationRisk({ purpose }),
    host: hostFromOwnAddress(appliance.ownAddress),
    assistantName: appliance.assistantName ?? null,
    assistantLook: appliance.assistantLook ?? null,
    status: appliance.enrolled ? 'connecting' : 'unenrolled',
    waitingCount: 0,
    unreadChatCount: 0,
    needsYou: [],
    conversations: [],
    homeChats: [],
    principalNames: {},
    agentPrincipalIds: [],
    viewerRole: null,
    updatedAt: null,
    error: null,
    focused,
    appliance,
    homeBoxes: null,
  };
}

function dedupeConversations(lists: readonly (readonly ConversationSummary[])[]): ConversationSummary[] {
  const byId = new Map<string, ConversationSummary>();
  for (const list of lists) {
    for (const c of list) byId.set(c.id, c);
  }
  return [...byId.values()];
}

function channelsToConversations(
  channels: readonly {
    id: string;
    slug: string;
    name: string;
    archived: boolean;
    unread: number;
    mentions: number;
    lastMessageAt: string | null;
  }[],
): ConversationSummary[] {
  return channels
    .filter((ch) => !ch.archived)
    .map((ch) => ({
      id: ch.id,
      kind: 'channel' as const,
      slug: ch.slug,
      title: ch.name,
      link: { type: 'chat' as const, id: ch.id },
      unread: ch.unread,
      mentions: ch.mentions,
      prNumber: null,
      lastMessageAt: ch.lastMessageAt,
    }));
}

/** Realtime event types that can actually alter a pooled Whombat's overview summary. */
const POOL_REFRESH_EVENTS: ReadonlySet<string> = new Set([
  'home.changed',
  'conversation.unread',
  'conversation.updated',
  'channels.changed',
  'notification.created',
  'notification.read',
  'approval.updated',
  'burrow.updated',
  'agent.updated',
  'person.updated',
  'principal.created',
  'chat.settled',
  'chat.cleared',
  'channel.settled',
  'homeBox.message',
]);

function shouldPoolRefresh(event: unknown): boolean {
  if (!event || typeof event !== 'object') return true;
  const rec = event as { type?: unknown; message?: { kind?: unknown } };
  if (typeof rec.type !== 'string') return true;
  if (rec.type === 'homeBox.message') {
    const kind = rec.message?.kind;
    return kind === 'links' || kind === 'link';
  }
  return POOL_REFRESH_EVENTS.has(rec.type);
}

function isOwnerOnlyError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; status?: unknown };
  if (rec.code === 'unknown_op' || rec.code === 'forbidden' || rec.code === 'not_allowed') return true;
  if (rec.status === 403) return true;
  return false;
}

export function createSessionPool(options: SessionPoolOptions): SessionPool {
  const makeClient = options.createClient ?? ((session) => createClient({ session }));
  const throttleMs = options.refreshThrottleMs ?? options.refreshDebounceMs ?? 2500;
  const onDemandHoldMs = options.onDemandHoldMs ?? 30_000;
  const yieldFocused = options.yieldFocusedSession === true;
  const skipFocusedRefresh = options.skipFocusedRefresh === true;
  let connectBackground = options.connectBackground ?? true;
  let focusedDevice: string | null = null;
  let closed = false;

  const entries = new Map<string, PoolEntry>();
  let order: string[] = [];
  const listeners = new Set<() => void>();
  let cachedSnapshots: readonly WhombatPoolSnapshot[] = [];

  function emit(): void {
    cachedSnapshots = order
      .map((id) => entries.get(id)?.snapshot)
      .filter((s): s is WhombatPoolSnapshot => s !== undefined);
    for (const listener of listeners) listener();
  }

  function updateEntrySnapshot(entry: PoolEntry, patch: Partial<WhombatPoolSnapshot>): void {
    entry.snapshot = { ...entry.snapshot, ...patch };
    emit();
  }

  function clearRevokedContent(): Partial<WhombatPoolSnapshot> {
    return {
      needsYou: [],
      conversations: [],
      homeChats: [],
      principalNames: {},
      agentPrincipalIds: [],
      waitingCount: 0,
      unreadChatCount: 0,
      updatedAt: null,
      homeBoxes: null,
    };
  }

  function detachSession(entry: PoolEntry): void {
    if (entry.refreshTimer) {
      clearTimeout(entry.refreshTimer);
      entry.refreshTimer = null;
    }
    if (entry.onDemandTimer) {
      clearTimeout(entry.onDemandTimer);
      entry.onDemandTimer = null;
    }
    entry.onDemandUntil = 0;
    entry.subscription?.close();
    entry.subscription = null;
    entry.subscribedTopics = '';
    entry.viewing?.close();
    entry.viewing = null;
    entry.offState?.();
    entry.offState = null;
    entry.session?.close('closed');
    entry.session = null;
    entry.client = null;
    entry.bulkWarmed = false;
  }

  function scheduleRefresh(entry: PoolEntry): void {
    if (closed || !entry.session) return;
    if (entry.refreshTimer) return;
    const elapsed = Date.now() - entry.lastRefreshAt;
    const waitMs = Math.max(0, throttleMs - elapsed);
    entry.refreshTimer = setTimeout(() => {
      entry.refreshTimer = null;
      void refreshEntry(entry);
    }, waitMs);
  }

  async function refreshMemberEntry(
    entry: PoolEntry,
    slug: string,
    principalId: string | null,
    burrowName: string | null,
  ): Promise<void> {
    if (!entry.client) return;
    const [channelsRes, peopleRes] = await Promise.all([
      entry.client.channels.list({ params: { burrow: slug } }).catch(() => null),
      entry.client.channels.people({ params: { burrow: slug } }).catch(() => null),
    ]);
    if (closed || !entries.has(entry.appliance.device)) return;

    const principalNames: Record<string, string> = {};
    const agentPrincipalIds: string[] = [];
    let assistantName = entry.snapshot.assistantName;
    for (const p of peopleRes?.people ?? []) {
      principalNames[p.id] = p.name;
      if (p.kind === 'agent') {
        assistantName = p.name;
        agentPrincipalIds.push(p.id);
      }
    }
    const conversations = channelsToConversations(channelsRes?.channels ?? []);
    const unreadChatCount = conversations.reduce((sum, c) => sum + c.unread, 0);
    entry.bootstrapped = true;

    updateEntrySnapshot(entry, {
      name: burrowName || entry.snapshot.name,
      burrowSlug: slug,
      assistantName,
      viewerRole: 'member',
      // Owner-only Inbox and approval data are intentionally omitted for invited members.
      needsYou: [],
      waitingCount: 0,
      homeChats: [],
      conversations,
      unreadChatCount,
      principalNames,
      agentPrincipalIds,
      updatedAt: new Date().toISOString(),
      error: null,
    });

    if (entry.session && principalId) {
      const subTopics = [topics.me(principalId)];
      const topicsKey = subTopics.join(',');
      if (topicsKey !== entry.subscribedTopics) {
        entry.subscription?.close();
        entry.subscribedTopics = topicsKey;
        entry.subscription = entry.session.subscribe(subTopics, {
          onEvent: (e) => {
            if (shouldPoolRefresh(e.event)) scheduleRefresh(entry);
          },
          onSnapshotRequired: () => scheduleRefresh(entry),
        });
      }
    }
  }

  async function refreshEntry(entry: PoolEntry): Promise<void> {
    if (closed || !entry.session || !entry.client) return;
    if (skipFocusedRefresh && focusedDevice === entry.appliance.device) return;
    const st = entry.session.state();
    if (st.status !== 'open' || st.info.channel !== 'app') return;
    if (entry.refreshing) {
      entry.refreshQueued = true;
      return;
    }
    entry.refreshing = true;
    entry.lastRefreshAt = Date.now();
    try {
      let slug = entry.snapshot.burrowSlug;
      let viewerRole = entry.snapshot.viewerRole ?? null;
      let membershipBurrowName: string | null = null;
      if (!slug || !viewerRole || (viewerRole === 'member' && !entry.principalId)) {
        const me = await entry.client.me.get({});
        const membership = me.memberships[0];
        slug = membership?.burrowSlug ?? null;
        if (membership?.burrowId) entry.burrowId = membership.burrowId;
        if (membership?.principalId) entry.principalId = membership.principalId;
        membershipBurrowName = membership?.burrowName ?? null;
        viewerRole = membership?.role ?? 'owner';
      }
      if (!slug || closed || !entry.client) return;

      if (viewerRole === 'member') {
        await refreshMemberEntry(entry, slug, entry.principalId, membershipBurrowName);
        return;
      }

      const speaksHomeV2 = entry.session ? whombatSpeaksHomeV2(st.info.protocol) : false;
      // Fetch bootstrap, overview, channels, and Home boxes in parallel so pool summary refresh takes 1 RTT instead of 2.
      const bootPromise = entry.client.conversations
        .bootstrap({ params: { burrow: slug } })
        .then((value) => ({ ok: true as const, value }))
        .catch((error: unknown) => ({ ok: false as const, error }));
      const overviewPromise = entry.client.home.overview({ params: { burrow: slug } }).catch(() => null);
      const channelsPromise = entry.client.channels.list({ params: { burrow: slug } }).catch(() => null);
      const homeBoxesPromise =
        speaksHomeV2 && entry.session
          ? whombatHomeApi(entry.session)
              .call('boxes', {})
              .then((res) => res.boxes)
              .catch(() => null)
          : Promise.resolve(null);

      const bootOutcome = await bootPromise;
      if (!bootOutcome.ok) {
        if (isOwnerOnlyError(bootOutcome.error)) {
          await refreshMemberEntry(entry, slug, entry.principalId, membershipBurrowName);
          return;
        }
        throw bootOutcome.error;
      }
      const boot = bootOutcome.value;
      const [overview, channelList, homeBoxesRes] = await Promise.all([
        overviewPromise,
        channelsPromise,
        homeBoxesPromise,
      ]);
      if (closed || !entries.has(entry.appliance.device)) return;

      const burrow = boot.burrow;
      entry.burrowId = burrow.id;
      const purpose = burrow.purpose ?? entry.appliance.purpose ?? null;
      const accent = burrowAccentOf({ purpose, accent: burrow.accent ?? entry.appliance.accent ?? null });
      const agent = boot.principals.find((p) => p.kind === 'agent') ?? null;
      const principalNames: Record<string, string> = {};
      const agentPrincipalIds: string[] = [];
      for (const p of boot.principals) {
        principalNames[p.id] = p.name;
        if (p.kind === 'agent') agentPrincipalIds.push(p.id);
      }
      const conversations = dedupeConversations([
        boot.sidebar.dms,
        boot.sidebar.branchRooms,
        channelsToConversations(channelList?.channels ?? []),
      ]);
      const needsYou = overview ? (overview.needsYouList ?? overview.needsYou) : entry.snapshot.needsYou;
      const waitingCount = overview ? countVisibleNeedsYou(needsYou) : entry.snapshot.waitingCount;
      const homeChats = overview ? overview.chats : entry.snapshot.homeChats;
      const healthTone = overview
        ? healthToneFromThings(overview.things)
        : (entry.snapshot.healthTone ?? null);
      const unreadChatCount = conversations.reduce((sum, c) => sum + c.unread, 0);
      entry.bootstrapped = true;

      updateEntrySnapshot(entry, {
        name: burrow.name || entry.snapshot.name,
        burrowSlug: burrow.slug,
        purpose,
        accent,
        isolationRisk: burrowIsolationRisk({ purpose }),
        assistantName: agent?.name ?? entry.snapshot.assistantName,
        assistantLook: agent && agent.kind === 'agent' ? agentLookOf(agent) : entry.snapshot.assistantLook,
        viewerRole: 'owner',
        healthTone,
        needsYou,
        waitingCount,
        conversations,
        homeChats,
        principalNames,
        agentPrincipalIds,
        unreadChatCount,
        updatedAt: boot.serverTime || new Date().toISOString(),
        error: null,
        homeBoxes: speaksHomeV2 ? (homeBoxesRes ?? entry.snapshot.homeBoxes ?? null) : null,
      });

      options.onMetadata?.({
        device: entry.appliance.device,
        name: burrow.name || entry.snapshot.name,
        purpose,
        accent,
        ...(agent ? { assistantName: agent.name } : {}),
        ...(agent && agent.kind === 'agent' ? { assistantLook: agentLookOf(agent) } : {}),
      });

      // Subscribe only to burrow-level summary topics; throttling prevents refresh storms while an agent streams.
      const subTopics = boot.realtime.topics.filter(
        (t) => !t.startsWith('stream:') && !t.startsWith('typing:'),
      );
      const topicsKey = subTopics.join(',');
      if (entry.session && subTopics.length > 0 && topicsKey !== entry.subscribedTopics) {
        entry.subscription?.close();
        entry.subscribedTopics = topicsKey;
        entry.subscription = entry.session.subscribe(subTopics, {
          onEvent: (e) => {
            if (shouldPoolRefresh(e.event)) scheduleRefresh(entry);
          },
          onSnapshotRequired: () => scheduleRefresh(entry),
        });
      }
    } catch (err) {
      if (!closed && entries.has(entry.appliance.device)) {
        updateEntrySnapshot(entry, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      entry.refreshing = false;
      if (entry.refreshQueued && !closed) {
        entry.refreshQueued = false;
        scheduleRefresh(entry);
      }
    }
  }

  function ensureConnected(entry: PoolEntry): PooledWhombatHandle | null {
    if (closed || !entry.appliance.enrolled) return null;
    if (entry.session && entry.client) {
      return {
        device: entry.appliance.device,
        appliance: entry.appliance,
        session: entry.session,
        client: entry.client,
      };
    }
    const session = options.createSession({ appliance: entry.appliance });
    const client = makeClient(session);
    const viewing = new ViewingReporter(session);
    // Background sessions explicitly hold no active screen view so phone pushes are never suppressed.
    viewing.set(null);

    entry.session = session;
    entry.client = client;
    entry.viewing = viewing;
    entry.bulkWarmed = false;
    entry.offState = session.onState((state) => {
      if (closed || !entries.has(entry.appliance.device)) return;
      const mapped = poolStatusFromConnection(state);
      const extra =
        mapped.status === 'revoked' || mapped.status === 'unenrolled' ? clearRevokedContent() : {};
      updateEntrySnapshot(entry, { ...mapped, ...extra });
      if (state.status === 'open' && state.info.channel === 'app') {
        if (!yieldFocused && focusedDevice === entry.appliance.device && !entry.bulkWarmed) {
          entry.bulkWarmed = true;
          session.warmBulk?.();
        }
        if (!(skipFocusedRefresh && focusedDevice === entry.appliance.device)) {
          void refreshEntry(entry);
        }
      }
    });
    const initial = poolStatusFromConnection(session.state());
    updateEntrySnapshot(entry, initial);
    session.connect();
    return {
      device: entry.appliance.device,
      appliance: entry.appliance,
      session,
      client,
    };
  }

  function reconcileConnections(): void {
    for (const entry of entries.values()) {
      const isFocused = focusedDevice === entry.appliance.device;
      if (!entry.appliance.enrolled) {
        if (entry.session) detachSession(entry);
        continue;
      }
      if (isFocused && yieldFocused) {
        // The external focused view (e.g. ApplianceApp) owns this box's interactive + bulk session.
        if (entry.session) detachSession(entry);
        continue;
      }
      const shouldConnect = isFocused || connectBackground || entry.onDemandUntil > Date.now();
      if (shouldConnect) {
        // Release only the idle bulk socket on demotion when supported so the interactive session stays warm for
        // instant switching; fall back to recycling the session for transports without closeBulk.
        if (!isFocused && entry.session && entry.bulkWarmed) {
          if (typeof entry.session.closeBulk === 'function') {
            entry.session.closeBulk();
            entry.bulkWarmed = false;
          } else {
            detachSession(entry);
          }
        }
        const handle = ensureConnected(entry);
        if (
          handle &&
          isFocused &&
          !yieldFocused &&
          handle.session.state().status === 'open' &&
          !entry.bulkWarmed
        ) {
          entry.bulkWarmed = true;
          handle.session.warmBulk?.();
        }
      } else if (entry.session) {
        // Follower tab releasing background sockets to stay under per-IP door limits.
        detachSession(entry);
      }
    }
  }

  return {
    sync(appliances) {
      if (closed) return;
      const nextIds = new Set(appliances.map((a) => a.device));
      for (const [id, entry] of entries) {
        if (!nextIds.has(id)) {
          detachSession(entry);
          entries.delete(id);
        }
      }
      order = appliances.map((a) => a.device);
      for (const appliance of appliances) {
        const existing = entries.get(appliance.device);
        const isFocused = focusedDevice === appliance.device;
        if (!existing) {
          const entry: PoolEntry = {
            appliance,
            session: null,
            client: null,
            viewing: null,
            offState: null,
            subscription: null,
            subscribedTopics: '',
            burrowId: null,
            principalId: null,
            refreshTimer: null,
            onDemandTimer: null,
            onDemandUntil: 0,
            lastRefreshAt: 0,
            refreshing: false,
            refreshQueued: false,
            bulkWarmed: false,
            bootstrapped: false,
            snapshot: initialSnapshot(appliance, isFocused),
          };
          entries.set(appliance.device, entry);
        } else {
          const prev = existing.appliance;
          existing.appliance = appliance;
          if (appliance.peerId !== prev.peerId) {
            detachSession(existing);
          }
          const registryPurposeChanged = appliance.purpose !== prev.purpose;
          const registryAccentChanged = appliance.accent !== prev.accent;
          const purpose =
            !existing.bootstrapped || registryPurposeChanged
              ? (appliance.purpose ?? null)
              : existing.snapshot.purpose;
          const nextAccentSource =
            !existing.bootstrapped || registryAccentChanged || registryPurposeChanged
              ? (appliance.accent ?? null)
              : existing.snapshot.accent;
          const revokedOrUnenrolled = !appliance.enrolled;
          existing.snapshot = {
            ...existing.snapshot,
            ...(revokedOrUnenrolled ? { ...clearRevokedContent(), status: 'unenrolled' as const } : {}),
            appliance,
            name:
              !existing.bootstrapped || appliance.name !== prev.name
                ? (appliance.name ?? existing.snapshot.name)
                : existing.snapshot.name,
            host: hostFromOwnAddress(appliance.ownAddress) ?? existing.snapshot.host,
            purpose,
            accent: burrowAccentOf({ purpose, accent: nextAccentSource }),
            isolationRisk: burrowIsolationRisk({ purpose }),
            focused: isFocused,
          };
        }
      }
      reconcileConnections();
      emit();
    },

    setConnectBackground(enabled) {
      if (closed || connectBackground === enabled) return;
      connectBackground = enabled;
      reconcileConnections();
      emit();
    },

    focus(deviceId) {
      if (closed || focusedDevice === deviceId) return;
      const previousFocused = focusedDevice;
      focusedDevice = deviceId;
      for (const entry of entries.values()) {
        const isFocused = entry.appliance.device === deviceId;
        if (!isFocused) {
          entry.viewing?.set(null);
        }
        entry.snapshot = { ...entry.snapshot, focused: isFocused };
      }
      reconcileConnections();
      // When a focused box that skipped pool summary refreshes moves to the background, establish its summary
      // subscription so unread and Needs you badges keep updating while another Whombat is open.
      if (skipFocusedRefresh && previousFocused && previousFocused !== deviceId) {
        const prev = entries.get(previousFocused);
        if (prev?.session && prev.session.state().status === 'open' && !prev.subscribedTopics) {
          void refreshEntry(prev);
        }
      }
      emit();
    },

    setViewing(deviceId, view) {
      if (closed) return;
      for (const entry of entries.values()) {
        if (entry.appliance.device === deviceId && focusedDevice === deviceId) {
          entry.viewing?.set(view);
        } else {
          entry.viewing?.set(null);
        }
      }
    },

    patchSnapshot(deviceId, patch) {
      if (closed) return;
      const entry = entries.get(deviceId);
      if (!entry) return;
      const metadataChanged =
        patch.name !== undefined ||
        patch.purpose !== undefined ||
        patch.accent !== undefined ||
        patch.assistantName !== undefined ||
        patch.assistantLook !== undefined;
      if (metadataChanged) entry.bootstrapped = true;
      updateEntrySnapshot(entry, patch);
      if (metadataChanged) {
        options.onMetadata?.({
          device: deviceId,
          name: entry.snapshot.name,
          purpose: entry.snapshot.purpose,
          accent: entry.snapshot.accent,
          ...(entry.snapshot.assistantName ? { assistantName: entry.snapshot.assistantName } : {}),
          ...(entry.snapshot.assistantLook ? { assistantLook: entry.snapshot.assistantLook } : {}),
        });
      }
    },

    async refresh(deviceId) {
      if (closed) return;
      if (deviceId) {
        const entry = entries.get(deviceId);
        if (entry) await refreshEntry(entry);
        return;
      }
      await Promise.all([...entries.values()].map((entry) => refreshEntry(entry)));
    },

    probeAll(probeOptions) {
      if (closed) return;
      for (const entry of entries.values()) {
        const s = entry.session;
        if (!s) continue;
        if (s.state().status === 'open') {
          s.probe?.(probeOptions);
        } else {
          s.reconnectNow();
        }
      }
    },

    applySharedSnapshots(shared) {
      if (closed) return;
      let changed = false;
      for (const incoming of shared) {
        const entry = entries.get(incoming.device);
        if (!entry?.appliance.enrolled) continue;
        // Reject snapshots unless they carry the exact pinned PeerId for this box.
        if (incoming.appliance?.peerId !== entry.appliance.peerId) continue;
        if (incoming.status === 'revoked' || incoming.status === 'unenrolled') {
          entry.snapshot = {
            ...entry.snapshot,
            ...clearRevokedContent(),
            status: incoming.status,
            error: incoming.error ?? null,
            focused: focusedDevice === incoming.device,
          };
          changed = true;
          continue;
        }
        // Never overwrite a Whombat whose live session is owned locally by this tab (pooled or focused ApplianceApp).
        if (yieldFocused && focusedDevice === incoming.device) continue;
        if (entry.session && entry.session.state().status === 'open') continue;
        entry.snapshot = {
          ...incoming,
          focused: focusedDevice === incoming.device,
          appliance: entry.appliance,
        };
        changed = true;
      }
      if (changed) emit();
    },

    ensureHandle(deviceId) {
      const entry = entries.get(deviceId);
      if (!entry) return null;
      if (!connectBackground && focusedDevice !== deviceId) {
        entry.onDemandUntil = Date.now() + onDemandHoldMs;
        if (entry.onDemandTimer) clearTimeout(entry.onDemandTimer);
        entry.onDemandTimer = setTimeout(() => {
          entry.onDemandTimer = null;
          if (!closed && entries.has(deviceId)) reconcileConnections();
        }, onDemandHoldMs + 50);
      }
      return ensureConnected(entry);
    },

    handle(deviceId) {
      const entry = entries.get(deviceId);
      if (!entry?.session || !entry.client) return null;
      return {
        device: entry.appliance.device,
        appliance: entry.appliance,
        session: entry.session,
        client: entry.client,
      };
    },

    snapshots() {
      return cachedSnapshots;
    },

    snapshotOf(deviceId) {
      return entries.get(deviceId)?.snapshot ?? null;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    close() {
      if (closed) return;
      closed = true;
      for (const entry of entries.values()) detachSession(entry);
      entries.clear();
      order = [];
      listeners.clear();
      cachedSnapshots = [];
    },
  };
}
