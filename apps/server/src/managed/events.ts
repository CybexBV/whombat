/**
 * The session event log (MA-09; docs/decisions/managed-runtime.md MR-07).
 *
 * Every realtime frame the bus publishes after commit (outbox frames, unread badges, notifications) is appended
 * to `session_events` by one serialized writer, so ids grow in delivery order and a reader resuming `after` a
 * cursor never skips a row that commits later. Only `typing` stays ephemeral (live, no cursor).
 *
 * Cursors are opaque: `c1.<epoch>.<generation>.<id>`. The epoch is random per server start: a frame can be lost
 * between a commit and its log append when the process dies, so after a restart every old cursor gets
 * `snapshot_required{restart}`. A cursor below the retention floor (age and count limits) gets
 * `snapshot_required{cursor_expired}`; one from another authorization generation of the account gets
 * `snapshot_required{authz_changed}`; a subscriber more than `MAX_PENDING_PER_SUBSCRIPTION` events behind is
 * dropped with `snapshot_required{overflow}`. `snapshot_required` carries the current head cursor: the client
 * refetches its authorized snapshots, then subscribes again `after` it (nothing is subscribed meanwhile).
 *
 * Authorization per topic is exactly `/ws`'s (`authorizeTopic`): topics of the account's person's burrow only, what a
 * frame's delivery fills in (`realtime/fill.ts`) and viewer-relative fields. A member's subscription is checked again
 * for every event it delivers, live or replayed (`memberMayReceive`): only what is about live channels and their own
 * account reaches them.
 */
import { randomBytes } from 'node:crypto';
import { type HouseViewer, parseTopic, type RealtimeEvent } from '@whombat/core';
import { and, asc, eq, gt, inArray, lte, max } from 'drizzle-orm';
import { knowsChannels } from '../channels/view';
import { canvases, conversations, principals, runs, sessionEvents } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import {
  type HouseMemberResetEvent,
  houseServiceFor,
  houseViewerFor,
  loadRoomScreenByEndpoint,
  onHouseMemberReset,
  protocolKnowsHouse,
  protocolKnowsHouseFor,
  protocolKnowsHouseMembers,
  protocolKnowsWallScreens,
  type RoomScreenSubscriptionInfo,
} from '../house/index';
import { configuredAccountLocale } from '../i18n/locale';
import { eventForMember, memberActivityFacts } from '../members/approval-view';
import { isMemberRow } from '../members/session';
import { loadPrincipalRow, type PrincipalRow } from '../read/principals';
import type { BusFrame } from '../realtime/bus';
import { fillFrame } from '../realtime/fill';
import { aboutChannel, authorizeTopic, memberMayReceive, personalize } from '../realtime/hub';
import type { Services } from '../services';

export const EPHEMERAL_EVENTS: ReadonlySet<string> = new Set(['typing', 'house.update', 'house.reset']);
/** Events that may alter who is the owner or a member, requiring cached House viewer checks to re-read. */
const HOUSE_VIEWER_INVALIDATING_EVENTS: ReadonlySet<string> = new Set([
  'principal.created',
  'person.updated',
  'burrow.updated',
  'channels.changed',
]);
const REPLAY_PAGE = 500;

/** `@whombat/protocol` `SnapshotReason`. */
export type SnapshotReason = 'cursor_expired' | 'restart' | 'authz_changed' | 'overflow';
/** `@whombat/protocol` `TopicDenialReason`. */
export type TopicDenial = 'not_member' | 'forbidden' | 'not_found';

/** `/ws`'s reasons (`authorizeTopic`) as the protocol names them. */
export function denialOf(reason: string): TopicDenial {
  if (reason === 'other_burrow') return 'not_member';
  if (
    reason === 'unknown_run' ||
    reason === 'unknown_canvas' ||
    reason === 'bad_topic' ||
    reason === 'not_found'
  )
    return 'not_found';
  return 'forbidden';
}
/** Events waiting for one slow subscriber before it is dropped with `snapshot_required{overflow}`. */
export const MAX_PENDING_PER_SUBSCRIPTION = 1000;

export interface ParsedCursor {
  epoch: string;
  generation: number;
  id: number;
}

export function formatCursor(c: ParsedCursor): string {
  return `c1.${c.epoch}.${c.generation}.${c.id}`;
}

export function parseCursor(raw: string): ParsedCursor | null {
  const m = /^c1\.([A-Za-z0-9_-]{4,32})\.(\d{1,15})\.(\d{1,18})$/.exec(raw);
  if (!m) return null;
  return { epoch: m[1] as string, generation: Number(m[2]), id: Number(m[3]) };
}

/** Pure resume decision (unit-tested). */
export function resumeDecision(
  after: string | null,
  now: { epoch: string; generation: number; floor: number },
): { resume: number } | { snapshot: SnapshotReason } | { fresh: true } {
  if (after === null) return { fresh: true };
  const c = parseCursor(after);
  if (!c) return { snapshot: 'cursor_expired' };
  if (c.epoch !== now.epoch) return { snapshot: 'restart' };
  if (c.generation !== now.generation) return { snapshot: 'authz_changed' };
  if (c.id < now.floor) return { snapshot: 'cursor_expired' };
  return { resume: c.id };
}

/** One delivered event. Ephemeral events (typing) are live only and carry no cursor (CT-17). */
export interface LogEvent {
  subscription: string;
  cursor: string | null;
  ephemeral: boolean;
  topic: string;
  event: RealtimeEvent;
  eventId: string | null;
  at: string;
}

export interface LogSubscriber {
  accountId: string;
  generation: number;
  /** The session protocol minor of the subscriber's app: one from before channels gets nothing about one. */
  protocolMinor?: number;
  /** Identifies this live connection so ephemeral per-session projections (such as House watched rooms) know it. */
  sessionKey?: string;
  /** True when the subscriber is an enrolled room/desk screen (never receives House People). */
  roomScreen?: boolean;
  /** Returns `false` when the frame could not be sent (closed session, dropped subscription, encode failure). */
  send(event: LogEvent): unknown;
  /** The subscription fell too far behind and was dropped: answer `snapshot_required{overflow}`. */
  overflow(subscription: string, cursor: string): void;
}

interface Row {
  id: number | null;
  topic: string;
  event: RealtimeEvent;
  eventId: string | null;
  at: string;
  /** Stamped on `house.update` rows when queued so frames predating `house.changed` are dropped. */
  houseEpoch?: number;
  /** Delivers a targeted `house.reset` even when the member's `see` permission was just revoked. */
  forceHouseReset?: boolean;
}

interface Subscription {
  id: string;
  subscriber: LogSubscriber;
  /** topic → the account's person principal in that topic's burrow */
  topics: Map<string, { principal: PrincipalRow }>;
  /** house:<burrowId> topic → cached `houseViewerFor` resolution (re-checked when people change). */
  houseViewers: Map<string, HouseViewer | null>;
  /** Incremented whenever this subscriber's House permissions change so stale queued frames drop. */
  houseEpoch: number;
  /** Set only for a room screen's strictly room-scoped read-only `house` subscription. */
  roomScreen?: RoomScreenSubscriptionInfo;
  /** Live rows that arrived while the replay ran. */
  buffer: Row[] | null;
  lastId: number;
  closed: boolean;
  chain: Promise<void>;
  pending: number;
}

export type SubscribeResult = {
  cursor: string;
  denied: { topic: string; reason: TopicDenial }[];
  /** Granted `house:` topics on this subscription (so `setTopics` keeping them preserves their sequence). */
  grantedHouseTopics: string[];
  /** Set: nothing was subscribed; refetch snapshots, then subscribe `after` cursor. */
  snapshotRequired: SnapshotReason | null;
  /** Commits House subscription bookkeeping once the caller verifies this subscribe is still current. */
  commitHouse?: (previousHouseTopics?: ReadonlySet<string>) => void;
  close(opts?: { replacing?: boolean }): void;
};

export type HouseViewerLookupHook = (info: {
  phase: 'subscribe' | 'deliver';
  topic: string;
  principalId: string;
  eventType?: 'house.update' | 'house.reset';
}) => Promise<void> | void;

export class SessionEventLog {
  readonly epoch = randomBytes(6).toString('base64url');
  /** A cursor below this can't resume (rows after it were pruned, or predate this process's epoch). */
  private floor = Number.MAX_SAFE_INTEGER;
  private head = 0;
  private writer: Promise<void> = Promise.resolve();
  private readonly subs = new Set<Subscription>();
  private readonly off: (() => void)[] = [];
  private timer: NodeJS.Timeout | null = null;
  private started = false;
  /** Rises on every `house.changed`, member reset, or people event so stale viewer lookups never enter the cache. */
  private houseAuthVersion = 0;
  private houseViewerLookupHook: HouseViewerLookupHook | null = null;

  constructor(
    private readonly services: Services,
    private readonly options: { maxAgeMs: number; maxCount: number; sweepMs?: number },
  ) {}

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    const [row] = await this.services.db.select({ id: max(sessionEvents.id) }).from(sessionEvents);
    this.head = Number(row?.id ?? 0);
    // Nothing from before this start is replayable (a new epoch): resuming needs a cursor at or after the head.
    this.floor = this.head;
    this.off.push(this.services.bus.onFrame((frame) => this.onFrame(frame)));
    this.off.push(onHouseMemberReset(this.services, (ev) => this.resetHouseForMember(ev)));
    const every = this.options.sweepMs ?? 60_000;
    this.timer = setInterval(() => {
      this.sweep().catch((err) => this.services.log.warn({ err: String(err) }, 'session event sweep failed'));
    }, every);
    this.timer.unref?.();
  }

  close(): void {
    for (const off of this.off.splice(0)) off();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const sub of this.subs) this.closeSubscription(sub);
  }

  /** Resolves once every frame published so far is in the log and handed to subscribers. */
  flushed(): Promise<void> {
    return this.writer.then(async () => {
      await Promise.all([...this.subs].map((s) => s.chain));
    });
  }

  get currentFloor(): number {
    return this.floor;
  }

  cursor(generation: number, id = this.head): string {
    return formatCursor({ epoch: this.epoch, generation, id });
  }

  /** Test hook fired right after a `houseViewerFor` lookup, before the result would be cached. */
  setHouseViewerLookupHookForTest(hook: HouseViewerLookupHook | null): void {
    this.houseViewerLookupHook = hook;
  }

  private subscriptionIsForPrincipal(sub: Subscription, principalId: string): boolean {
    for (const entry of sub.topics.values()) {
      if (entry.principal.id === principalId) return true;
    }
    return false;
  }

  private resetHouseForMember(ev: HouseMemberResetEvent): void {
    this.houseAuthVersion += 1;
    const houseTopic = `house:${ev.burrowId}`;
    const houseSvc = houseServiceFor(this.services);
    for (const sub of this.subs) {
      if (sub.closed) continue;
      if (!this.subscriptionIsForPrincipal(sub, ev.principalId)) continue;
      sub.houseEpoch += 1;
      sub.houseViewers.delete(houseTopic);
      if (sub.buffer) {
        sub.buffer = sub.buffer.filter((r) => !(r.topic === houseTopic && r.event.type === 'house.update'));
      }
      const houseEntry = sub.topics.get(houseTopic);
      if (!houseEntry || houseEntry.principal.id !== ev.principalId) continue;
      const subKey = this.houseSubKey(sub);
      houseSvc.resetSubscriptionForMemberChange(subKey, sub.subscriber.sessionKey, {
        clearWatch: !ev.hasSee,
      });
      const resetRow: Row = {
        id: null,
        topic: houseTopic,
        event: {
          type: 'house.reset',
          houseId: ev.houseId,
          revision: ev.revision,
          serverStartId: ev.serverStartId,
        },
        eventId: null,
        at: ev.at,
        forceHouseReset: true,
      };
      if (sub.buffer) {
        if (sub.buffer.length >= MAX_PENDING_PER_SUBSCRIPTION) this.overflow(sub);
        else sub.buffer.push(resetRow);
      } else {
        this.enqueue(sub, resetRow);
      }
    }
  }

  private onFrame(frame: BusFrame): void {
    if (frame.event.type === 'house.changed') {
      this.houseAuthVersion += 1;
      const parsed = parseTopic(frame.topic);
      const targetPrincipalId = parsed?.kind === 'me' ? parsed.id : null;
      for (const sub of this.subs) {
        if (targetPrincipalId && !this.subscriptionIsForPrincipal(sub, targetPrincipalId)) continue;
        sub.houseEpoch += 1;
        sub.houseViewers.clear();
        if (sub.buffer) sub.buffer = sub.buffer.filter((r) => r.event.type !== 'house.update');
      }
    } else if (HOUSE_VIEWER_INVALIDATING_EVENTS.has(frame.event.type)) {
      this.houseAuthVersion += 1;
      const changedBurrow = burrowOfTopic(frame.topic);
      for (const sub of this.subs) {
        if (changedBurrow) sub.houseViewers.delete(`house:${changedBurrow}`);
        else sub.houseViewers.clear();
      }
    }
    if (EPHEMERAL_EVENTS.has(frame.event.type)) {
      this.deliverAll({ id: null, ...frameRow(frame) });
      return;
    }
    this.writer = this.writer
      .then(async () => {
        const [row] = await dbWrite(this.services.db, (w) =>
          w
            .insert(sessionEvents)
            .values({
              burrowId: burrowOfTopic(frame.topic),
              topic: frame.topic,
              event: frame.event as unknown as Record<string, unknown>,
              eventId: frame.eventId,
              at: frame.at,
            })
            .returning({ id: sessionEvents.id }),
        );
        if (!row) return;
        this.head = row.id;
        this.deliverAll({ id: row.id, ...frameRow(frame) });
      })
      .catch((err) => {
        this.services.log.error({ err: String(err) }, 'session event append failed');
        // Never delivered and never replayable: everyone who follows its topic gets a fresh snapshot instead.
        for (const sub of this.subs) if (sub.topics.has(frame.topic)) this.overflow(sub);
      });
  }

  private deliverAll(row: Row): void {
    for (const sub of this.subs) {
      if (sub.closed || !sub.topics.has(row.topic)) continue;
      if (sub.buffer) {
        if (sub.buffer.length >= MAX_PENDING_PER_SUBSCRIPTION) this.overflow(sub);
        else sub.buffer.push(row);
        continue;
      }
      this.enqueue(sub, row);
    }
  }

  private closeSubscription(sub: Subscription, opts?: { replacing?: boolean }): void {
    const wasClosed = sub.closed;
    sub.closed = true;
    sub.buffer = null;
    this.subs.delete(sub);
    if (!wasClosed && !opts?.replacing) {
      const subKey = this.houseSubKey(sub);
      const stillHeld = [...this.subs].some((other) => !other.closed && this.houseSubKey(other) === subKey);
      if (!stillHeld) {
        for (const topic of sub.topics.keys()) {
          if (parseTopic(topic)?.kind === 'house') {
            houseServiceFor(this.services).clearSubscription(subKey);
            break;
          }
        }
      }
      if (sub.roomScreen && sub.subscriber.sessionKey) {
        const sessionKey = sub.subscriber.sessionKey;
        const otherRoomSub = [...this.subs].some(
          (other) => !other.closed && other.roomScreen && other.subscriber.sessionKey === sessionKey,
        );
        if (!otherRoomSub) houseServiceFor(this.services).clearWatch(sessionKey);
      }
    }
  }

  private houseSubKey(sub: { id: string; subscriber: { sessionKey?: string } }): string {
    return sub.subscriber.sessionKey ? `${sub.subscriber.sessionKey}:${sub.id}` : sub.id;
  }

  private overflow(sub: Subscription): void {
    if (sub.closed) return;
    this.closeSubscription(sub);
    sub.subscriber.overflow(sub.id, this.cursor(sub.subscriber.generation));
  }

  private enqueue(sub: Subscription, row: Row): void {
    if (sub.closed) return;
    if (sub.pending >= MAX_PENDING_PER_SUBSCRIPTION) {
      this.overflow(sub);
      return;
    }
    sub.pending += 1;
    const queued =
      row.event.type === 'house.update' && row.houseEpoch === undefined
        ? { ...row, houseEpoch: sub.houseEpoch }
        : row;
    sub.chain = sub.chain
      .then(() => this.deliver(sub, queued))
      .catch((err) => {
        this.services.log.warn({ err: String(err) }, 'session event delivery failed');
        // A later cursor would conceal the missed event. Refetch before following any more.
        this.overflow(sub);
      })
      .finally(() => {
        sub.pending -= 1;
      });
  }

  private async deliver(sub: Subscription, row: Row): Promise<void> {
    if (sub.closed) return;
    const t = sub.topics.get(row.topic);
    if (!t) return;
    if (row.id !== null) {
      if (row.id <= sub.lastId) return;
      sub.lastId = row.id;
    }
    // Room-screen subscriptions receive ONLY strictly room-scoped ephemeral `house.update` and `house.reset` frames.
    if (sub.roomScreen) {
      if (row.event.type !== 'house.update' && row.event.type !== 'house.reset') return;
      try {
        const houseSvc = houseServiceFor(this.services);
        if (row.event.type === 'house.reset') {
          const fresh = await loadRoomScreenByEndpoint(this.services.db, sub.roomScreen.endpointId);
          if (!fresh || sub.closed || !sub.topics.has(row.topic)) {
            this.closeSubscription(sub);
            return;
          }
          const prevRoomId = sub.roomScreen.roomId;
          sub.roomScreen = fresh;
          if (sub.subscriber.sessionKey && prevRoomId !== fresh.roomId) {
            await houseSvc.setWatch(sub.subscriber.sessionKey, fresh.burrowId, fresh.roomId, {
              isClosed: () => sub.closed,
            });
          }
          if (sub.closed || !sub.topics.has(row.topic)) return;
          sub.subscriber.send({
            subscription: sub.id,
            cursor: null,
            ephemeral: true,
            topic: row.topic,
            event: row.event,
            eventId: null,
            at: row.at,
          });
          return;
        }
        const subKey = this.houseSubKey(sub);
        // A screen's app from before the owner's picks gets its room only, without the doors put on it.
        const screen = protocolKnowsWallScreens(sub.subscriber.protocolMinor)
          ? sub.roomScreen
          : { ...sub.roomScreen, doorDeviceIds: [] };
        const prepared = await houseSvc.prepareRoomScreenLiveFrame(
          screen,
          { sessionKey: sub.subscriber.sessionKey, subKey },
          row.event,
        );
        if (!prepared || sub.closed || !sub.topics.has(row.topic)) return;
        const accepted = sub.subscriber.send({
          subscription: sub.id,
          cursor: null,
          ephemeral: true,
          topic: row.topic,
          event: prepared.event,
          eventId: null,
          at: row.at,
        });
        if (accepted !== false) prepared.commit();
      } catch (err) {
        this.services.log.warn(
          { topic: row.topic, type: row.event.type, err: err instanceof Error ? err.message : String(err) },
          'house room screen ephemeral frame delivery skipped',
        );
      }
      return;
    }
    const viewer = t.principal.id;
    // Live House frames are ephemeral and projected per subscription right before send.
    // The owner/viewer check is cached per subscription and re-read only when people change; any transient DB
    // error skips this ephemeral frame instead of answering `snapshot_required` for every topic.
    if (row.event.type === 'house.update' || row.event.type === 'house.reset') {
      try {
        if (
          row.event.type === 'house.update' &&
          row.houseEpoch !== undefined &&
          row.houseEpoch !== sub.houseEpoch
        ) {
          return;
        }
        if (row.event.type === 'house.reset' && row.forceHouseReset) {
          if (
            sub.closed ||
            !sub.topics.has(row.topic) ||
            !protocolKnowsHouseFor(t.principal, sub.subscriber.protocolMinor)
          ) {
            return;
          }
          sub.subscriber.send({
            subscription: sub.id,
            cursor: null,
            ephemeral: true,
            topic: row.topic,
            event: row.event,
            eventId: null,
            at: row.at,
          });
          return;
        }
        let houseViewer = sub.houseViewers.get(row.topic);
        if (houseViewer === undefined) {
          const authVersionBefore = this.houseAuthVersion;
          const freshPrincipal = (await loadPrincipalRow(this.services.db, t.principal.id)) ?? t.principal;
          houseViewer = await houseViewerFor(
            this.services.db,
            { burrow: { id: freshPrincipal.burrowId }, principal: freshPrincipal },
            sub.subscriber.protocolMinor,
            { roomScreen: sub.subscriber.roomScreen },
          );
          if (this.houseViewerLookupHook) {
            await this.houseViewerLookupHook({
              phase: 'deliver',
              topic: row.topic,
              principalId: t.principal.id,
              eventType: row.event.type,
            });
          }
          if (sub.closed || !sub.topics.has(row.topic)) return;
          if (
            row.event.type === 'house.update' &&
            ((row.houseEpoch !== undefined && row.houseEpoch !== sub.houseEpoch) ||
              this.houseAuthVersion !== authVersionBefore)
          ) {
            return;
          }
          // Only cache the lookup when no permission change or member reset ran while it was in flight.
          if (this.houseAuthVersion === authVersionBefore) {
            t.principal = freshPrincipal;
            sub.houseViewers.set(row.topic, houseViewer);
          }
        }
        if (!houseViewer || sub.closed || !sub.topics.has(row.topic)) return;
        if (row.event.type === 'house.update') {
          const subKey = this.houseSubKey(sub);
          const prepared = await houseServiceFor(this.services).prepareLiveFrame(
            t.principal.burrowId,
            houseViewer,
            {
              sessionKey: sub.subscriber.sessionKey,
              subKey,
              protocolMinor: sub.subscriber.protocolMinor,
              roomScreen: sub.subscriber.roomScreen,
            },
            row.event,
          );
          if (!prepared || sub.closed || !sub.topics.has(row.topic)) return;
          if (row.houseEpoch !== undefined && row.houseEpoch !== sub.houseEpoch) return;
          const accepted = sub.subscriber.send({
            subscription: sub.id,
            cursor: null,
            ephemeral: true,
            topic: row.topic,
            event: prepared.event,
            eventId: null,
            at: row.at,
          });
          if (accepted !== false) prepared.commit();
          return;
        }
        if (sub.closed || !sub.topics.has(row.topic)) return;
        sub.subscriber.send({
          subscription: sub.id,
          cursor: null,
          ephemeral: true,
          topic: row.topic,
          event: row.event,
          eventId: null,
          at: row.at,
        });
      } catch (err) {
        this.services.log.warn(
          { topic: row.topic, type: row.event.type, err: err instanceof Error ? err.message : String(err) },
          'house ephemeral frame delivery skipped',
        );
      }
      return;
    }
    // Older apps that don't know House for members drop `house.changed` (live and replayed alike).
    if (row.event.type === 'house.changed' && !protocolKnowsHouseMembers(sub.subscriber.protocolMinor)) {
      return;
    }
    // A member gets only what is about channels, checked again now: a channel archived since the subscribe is dropped.
    if (
      isMemberRow(t.principal) &&
      !(await memberMayReceive(this.services, t.principal, row.topic, row.event))
    )
      return;
    if (
      !knowsChannels(sub.subscriber.protocolMinor) &&
      (await aboutChannel(this.services, row.topic, row.event))
    )
      return;
    const filled = await fillFrame(this.services.db, row.event, viewer);
    // A member sees an approval card's state, not what it would run, nor the words it was posted with.
    // Their activity rows are worded again from how the work went, never from what it worked on.
    const event = isMemberRow(t.principal)
      ? eventForMember(
          filled,
          await memberLocale(this.services, t.principal, filled),
          await memberActivityFacts(this.services.db, filled),
        )
      : filled;
    // Enrichment can wait on a read while the replay overflows or the subscription closes.
    if (sub.closed || !sub.topics.has(row.topic)) return;
    sub.subscriber.send({
      subscription: sub.id,
      cursor: row.id === null ? null : this.cursor(sub.subscriber.generation, row.id),
      ephemeral: row.id === null,
      topic: row.topic,
      event: personalize(event, viewer),
      eventId: row.eventId,
      at: row.at,
    });
  }

  /** `subscribe{topics, after}` for an enrolled account. */
  async subscribe(
    subscriber: LogSubscriber,
    input: {
      id: string;
      topics: readonly string[];
      after: string | null;
      /** House topics already held by this subscription id before a `setTopics` re-subscribe. */
      previousHouseTopics?: ReadonlySet<string>;
      /** Defer House subscription bookkeeping to the returned `commitHouse` callback (after caller checks currentness). */
      deferHouseSetup?: boolean;
    },
  ): Promise<SubscribeResult> {
    const nothing = () => {};
    await this.writer;
    const decision = resumeDecision(input.after, {
      epoch: this.epoch,
      generation: subscriber.generation,
      floor: this.floor,
    });
    if ('snapshot' in decision)
      return {
        cursor: this.cursor(subscriber.generation),
        denied: [],
        grantedHouseTopics: [],
        snapshotRequired: decision.snapshot,
        close: nothing,
      };
    const topics = new Map<string, { principal: PrincipalRow }>();
    const denied: { topic: string; reason: TopicDenial }[] = [];
    for (const topic of new Set(input.topics)) {
      const parsedTopic = parseTopic(topic);
      if (parsedTopic?.kind === 'house' && !protocolKnowsHouse(subscriber.protocolMinor)) {
        denied.push({ topic, reason: 'not_found' });
        continue;
      }
      const found = await this.principalFor(subscriber.accountId, topic);
      if (!found.principal) {
        denied.push({ topic, reason: found.reason });
        continue;
      }
      const principal = found.principal;
      if (parsedTopic?.kind === 'house' && !protocolKnowsHouseFor(principal, subscriber.protocolMinor)) {
        denied.push({ topic, reason: 'not_found' });
        continue;
      }
      const authz = await authorizeTopic(
        this.services,
        { principal, burrowId: principal.burrowId },
        topic,
        subscriber.protocolMinor,
      );
      if (authz.ok) topics.set(topic, { principal });
      else denied.push({ topic, reason: denialOf(authz.reason) });
    }
    const houseViewers = new Map<string, HouseViewer | null>();
    const houseAuthBefore = this.houseAuthVersion;
    for (const [topic, { principal }] of topics) {
      if (parseTopic(topic)?.kind !== 'house') continue;
      const viewer = await houseViewerFor(
        this.services.db,
        { burrow: { id: principal.burrowId }, principal },
        subscriber.protocolMinor,
      );
      if (this.houseViewerLookupHook) {
        await this.houseViewerLookupHook({
          phase: 'subscribe',
          topic,
          principalId: principal.id,
        });
      }
      if (this.houseAuthVersion === houseAuthBefore) {
        houseViewers.set(topic, viewer);
      }
    }
    if (this.houseAuthVersion !== houseAuthBefore) {
      houseViewers.clear();
    }
    const sub: Subscription = {
      id: input.id,
      subscriber,
      topics,
      houseViewers,
      houseEpoch: 0,
      buffer: [],
      lastId: 0,
      closed: false,
      chain: Promise.resolve(),
      pending: 0,
    };
    // Registered before reading, so nothing committed from now on is missed (the buffer holds it).
    this.subs.add(sub);
    try {
      await this.writer;
      const from = 'resume' in decision ? decision.resume : this.head;
      sub.lastId = from;
      let snapshotRequired: SnapshotReason | null = null;
      if ('resume' in decision && topics.size) {
        while (!sub.closed) {
          const rows = await this.services.db
            .select()
            .from(sessionEvents)
            .where(and(gt(sessionEvents.id, sub.lastId), inArray(sessionEvents.topic, [...topics.keys()])))
            .orderBy(asc(sessionEvents.id))
            .limit(REPLAY_PAGE);
          for (const r of rows) {
            if (sub.closed) break;
            await this.deliver(sub, {
              id: r.id,
              topic: r.topic,
              event: r.event as unknown as RealtimeEvent,
              eventId: r.eventId,
              at: r.at,
            });
          }
          if (rows.length < REPLAY_PAGE) break;
        }
        // Rows the retention sweep removed while we read would be a silent gap: say so instead.
        if (from < this.floor) snapshotRequired = 'cursor_expired';
      }
      if (sub.closed) snapshotRequired = 'overflow';
      if (snapshotRequired) {
        this.closeSubscription(sub);
        return {
          cursor: this.cursor(subscriber.generation),
          denied,
          grantedHouseTopics: [],
          snapshotRequired,
          close: nothing,
        };
      }
      // Keep a subscription's House sequence while it keeps the `house:` topic; start at 1 only when the
      // topic is new to this subscription, and clear subscription state when `house:` is dropped.
      // Schedule an update for every granted `house:` topic (new or kept) so fresh state arrives promptly.
      const grantedHouseTopics = [...topics.keys()].filter((t) => parseTopic(t)?.kind === 'house');
      const subKey = this.houseSubKey(sub);
      const houseSvc = houseServiceFor(this.services);
      const applyHouseSetup = (prevHouse?: ReadonlySet<string>) => {
        if (sub.closed) return;
        if (grantedHouseTopics.length > 0) {
          const hasNewHouseTopic = grantedHouseTopics.some((t) => !prevHouse?.has(t));
          if (hasNewHouseTopic) {
            houseSvc.resetSubscription(subKey, subscriber.sessionKey);
          } else {
            houseSvc.trackSubscription(subKey, subscriber.sessionKey);
          }
        } else if (prevHouse && prevHouse.size > 0) {
          houseSvc.clearSubscription(subKey);
        }
        for (const topic of grantedHouseTopics) {
          const parsed = parseTopic(topic);
          if (parsed?.kind === 'house') houseSvc.scheduleUpdate(parsed.id);
        }
      };
      const buffered = sub.buffer ?? [];
      sub.buffer = null;
      if (!input.deferHouseSetup) {
        applyHouseSetup(input.previousHouseTopics);
      }
      for (const row of buffered) this.enqueue(sub, row);
      return {
        cursor: this.cursor(subscriber.generation, Math.max(sub.lastId, from)),
        denied,
        grantedHouseTopics,
        snapshotRequired: null,
        ...(input.deferHouseSetup ? { commitHouse: applyHouseSetup } : {}),
        close: (opts?: { replacing?: boolean }) => this.closeSubscription(sub, opts),
      };
    } catch (err) {
      // A replay that fails never hands its caller a close function.
      this.closeSubscription(sub);
      throw err;
    }
  }

  /**
   * Read-only subscription for a Whombat House room screen: grants ONLY `house:<burrowId>` for the room
   * screen's own burrow, denies every other topic with `forbidden`, never replays persisted `session_events`,
   * and registers the room screen's room watch so blinds and lights stream live.
   */
  async subscribeRoomScreen(
    subscriber: Omit<LogSubscriber, 'accountId'> & { accountId?: string },
    roomScreen: RoomScreenSubscriptionInfo,
    input: {
      id: string;
      topics: readonly string[];
      previousHouseTopics?: ReadonlySet<string>;
    },
  ): Promise<SubscribeResult> {
    const allowedTopic = `house:${roomScreen.burrowId}`;
    const principal = await loadPrincipalRow(this.services.db, roomScreen.principalId);
    if (!principal || principal.revokedAt) {
      return {
        cursor: this.cursor(subscriber.generation),
        denied: [...new Set(input.topics)].map((topic) => ({ topic, reason: 'forbidden' as const })),
        grantedHouseTopics: [],
        snapshotRequired: null,
        close: () => {},
      };
    }

    const granted = new Map<string, { principal: PrincipalRow }>();
    const denied: { topic: string; reason: TopicDenial }[] = [];
    for (const topic of new Set(input.topics)) {
      if (topic === allowedTopic) granted.set(topic, { principal });
      else denied.push({ topic, reason: 'forbidden' });
    }

    const sub: Subscription = {
      id: input.id,
      subscriber: { ...subscriber, accountId: subscriber.accountId ?? '' },
      topics: granted,
      houseViewers: new Map(),
      houseEpoch: 0,
      roomScreen,
      buffer: null,
      lastId: this.head,
      closed: false,
      chain: Promise.resolve(),
      pending: 0,
    };
    this.subs.add(sub);

    const grantedHouseTopics = [...granted.keys()];
    const subKey = this.houseSubKey(sub);
    const prevHouse = input.previousHouseTopics;
    const houseSvc = houseServiceFor(this.services);
    if (grantedHouseTopics.length > 0) {
      if (!prevHouse?.has(allowedTopic)) {
        houseSvc.resetSubscription(subKey, subscriber.sessionKey);
      } else {
        houseSvc.trackSubscription(subKey, subscriber.sessionKey);
      }
      if (subscriber.sessionKey) {
        await houseSvc.setWatch(subscriber.sessionKey, roomScreen.burrowId, roomScreen.roomId, {
          isClosed: () => sub.closed,
        });
      }
      if (sub.closed) {
        this.closeSubscription(sub);
        return {
          cursor: this.cursor(subscriber.generation),
          denied,
          grantedHouseTopics: [],
          snapshotRequired: null,
          close: () => {},
        };
      }
    } else if (prevHouse && prevHouse.size > 0) {
      houseSvc.clearSubscription(subKey);
      if (subscriber.sessionKey) houseSvc.clearWatch(subscriber.sessionKey);
    }

    return {
      cursor: this.cursor(subscriber.generation, this.head),
      denied,
      grantedHouseTopics,
      snapshotRequired: null,
      close: (opts?: { replacing?: boolean }) => this.closeSubscription(sub, opts),
    };
  }

  /** The account's person principal in the burrow a topic belongs to. */
  private async principalFor(
    accountId: string,
    topic: string,
  ): Promise<{ principal: PrincipalRow; reason?: never } | { principal: null; reason: TopicDenial }> {
    const parsed = parseTopic(topic);
    if (!parsed) return { principal: null, reason: 'not_found' };
    const db = this.services.db;
    let burrowId: string | null = null;
    switch (parsed.kind) {
      // The servers' and house's topics are named by their burrow, like the burrow's own.
      case 'burrow':
      case 'hosts':
      case 'house':
        burrowId = parsed.id;
        break;
      case 'me': {
        const row = await loadPrincipalRow(db, parsed.id);
        if (!row) return { principal: null, reason: 'not_found' };
        if (row.accountId !== accountId) return { principal: null, reason: 'forbidden' };
        burrowId = row.burrowId;
        break;
      }
      case 'conv': {
        const [row] = await db
          .select({ b: conversations.burrowId })
          .from(conversations)
          .where(eq(conversations.id, parsed.id));
        burrowId = row?.b ?? null;
        break;
      }
      case 'run': {
        const [row] = await db.select({ b: runs.burrowId }).from(runs).where(eq(runs.id, parsed.id));
        burrowId = row?.b ?? null;
        break;
      }
      case 'canvas': {
        const [row] = await db
          .select({ b: canvases.burrowId })
          .from(canvases)
          .where(eq(canvases.id, parsed.id));
        burrowId = row?.b ?? null;
        break;
      }
    }
    if (!burrowId) return { principal: null, reason: 'not_found' };
    const [person] = await db
      .select()
      .from(principals)
      .where(
        and(
          eq(principals.burrowId, burrowId),
          eq(principals.accountId, accountId),
          eq(principals.kind, 'person'),
        ),
      );
    return person ? { principal: person as PrincipalRow } : { principal: null, reason: 'not_member' };
  }

  /** Retention: older than the age limit, or beyond the count limit, goes; the floor moves past it. */
  async sweep(now = this.services.clock()): Promise<number> {
    const cutoff = new Date(now.getTime() - this.options.maxAgeMs);
    let removed = 0;
    const byAge = await dbWrite(this.services.db, (w) =>
      w.delete(sessionEvents).where(lte(sessionEvents.createdAt, cutoff)).returning({ id: sessionEvents.id }),
    );
    removed += byAge.length;
    let top = byAge.reduce((m, r) => Math.max(m, r.id), 0);
    const [head] = await this.services.db.select({ id: max(sessionEvents.id) }).from(sessionEvents);
    const limit = Number(head?.id ?? 0) - this.options.maxCount;
    if (limit > 0) {
      const byCount = await dbWrite(this.services.db, (w) =>
        w.delete(sessionEvents).where(lte(sessionEvents.id, limit)).returning({ id: sessionEvents.id }),
      );
      removed += byCount.length;
      top = Math.max(top, limit);
    }
    // A cursor below the newest removed id would miss rows: it needs a snapshot.
    if (removed > 0) this.floor = Math.max(this.floor, top);
    return removed;
  }
}

/** A member's language, read only for a frame whose message carries an approval card: its words are said again. */
async function memberLocale(
  services: Services,
  principal: PrincipalRow,
  event: RealtimeEvent,
): Promise<string | null> {
  if (event.type !== 'message.created' && event.type !== 'message.updated') return null;
  const { card, earlierCard } = event.message;
  if (card?.kind !== 'approval' && earlierCard?.kind !== 'approval') return null;
  return principal.accountId ? configuredAccountLocale(services, principal.accountId) : null;
}

function frameRow(frame: BusFrame): Omit<Row, 'id'> {
  return {
    topic: frame.topic,
    event: frame.event,
    eventId: frame.eventId,
    at: frame.at,
  };
}

function burrowOfTopic(topic: string): string | null {
  const parsed = parseTopic(topic);
  return parsed?.kind === 'burrow' ? parsed.id : null;
}
