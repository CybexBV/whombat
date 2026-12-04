/**
 * Data controller for an enrolled Whombat House room screen session:
 * - Loads the room-scoped state via `screen.house.state` on session open and reconnect.
 * - Subscribes to the read-only `house:<burrowId>` topic and merges live `house.update` frames via
 *   `applyRoomScreenLiveUpdate`, reloading automatically on sequence gaps, revision changes,
 *   server restarts, `house.reset`, or snapshot-required notices.
 * - Exposes `act` (`screen.house.act`), `door` (`screen.house.door`, for the doors the owner put on the screen) and
 *   `loadCameraImage` (`screen.house.image` with export fallback), reading the room again for a fresh picture link
 *   before the old one ages out, and once more when the box refuses a link.
 * - Reads the room again every few minutes while it shows a calendar, so the next events stay current.
 * - Clears state and tears down immediately when the screen's endpoint is revoked.
 */
import type { HouseRoomScreenActResult, HouseRoomScreenState } from '@whombat/core/domain';
import type { ScreenHouseActInput, ScreenHouseDoorInput, ScreenImage } from '@whombat/protocol/session';
import { applyRoomScreenLiveUpdate, type HouseRoomScreenLiveUpdate } from '@whombat/screen';
import type { z } from 'zod';
import { OperationError, sessionOps } from './managed-ops';
import type { ApplianceSession, CallOptions, SessionEvent, SessionSubscription } from './types';

export type RoomScreenStatus = 'loading' | 'ready' | 'reconnecting' | 'revoked' | 'error';

export interface RoomScreenSnapshot {
  status: RoomScreenStatus;
  state: HouseRoomScreenState | null;
  error: string | null;
}

export interface RoomScreenControllerOptions {
  /** Reported viewport size (used by owner settings to show the screen's dimensions). */
  size?: { width: number; height: number };
  /** The clock (tests). */
  now?: () => number;
}

/**
 * How old the room's state may be before a camera still reads it again for a new picture link. The box signs a
 * link for a day, and live updates never renew it, so a screen that stays connected renews it well before then.
 */
export const ROOM_SCREEN_CAMERA_LINK_RENEW_MS = 6 * 3600_000;

/**
 * How often a screen showing a calendar reads the room again: live updates carry no calendar, and the box keeps a
 * calendar's read for five minutes, so the next events move on without anyone touching the screen.
 */
export const ROOM_SCREEN_CALENDAR_REFRESH_MS = 5 * 60_000;

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function isLiveUpdateEvent(raw: unknown): raw is HouseRoomScreenLiveUpdate & { type: 'house.update' } {
  const r = asRecord(raw);
  return (
    r !== null &&
    r.type === 'house.update' &&
    typeof r.houseId === 'string' &&
    typeof r.serverStartId === 'string' &&
    typeof r.seq === 'number' &&
    typeof r.revision === 'number' &&
    typeof r.liveVersion === 'number'
  );
}

function isResetEvent(raw: unknown): boolean {
  const r = asRecord(raw);
  return r !== null && r.type === 'house.reset';
}

export class RoomScreenController {
  private snap: RoomScreenSnapshot = { status: 'loading', state: null, error: null };
  private readonly listeners = new Set<() => void>();
  private readonly offState: () => void;
  private readonly offNotice: () => void;
  private sub: SessionSubscription | null = null;
  private subTopic: string | null = null;
  private lastSeq: number | null = null;
  private loadSeq = 0;
  private closed = false;
  private revoked = false;
  /** When the room's state was last read whole (its camera link signed then); null before the first read. */
  private stateAt: number | null = null;
  private calendarTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly session: ApplianceSession,
    private readonly options: RoomScreenControllerOptions = {},
  ) {
    this.offNotice = session.onNotice((notice) => {
      if (notice.kind === 'revoked') {
        this.markRevoked();
      }
    });

    this.offState = session.onState((connState) => {
      if (this.closed || this.revoked) return;
      if (connState.status === 'open') {
        this.lastSeq = null;
        void this.refresh();
      } else if (connState.status === 'reconnecting') {
        this.setSnap({
          status: 'reconnecting',
          state: this.snap.state,
          error: null,
        });
      } else if (connState.status === 'closed') {
        if (connState.reason === 'revoked' || connState.reason === 'not_enrolled') {
          this.markRevoked();
        } else {
          this.teardownSub();
        }
      }
    });

    if (session.state().status === 'open') {
      void this.refresh();
    }
  }

  /** Current immutable snapshot (compatible with React `useSyncExternalStore`). */
  snapshot(): RoomScreenSnapshot {
    return this.snap;
  }

  /** Subscribes to snapshot changes; returns an unsubscribe callback. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Fetches the room screen's full room-scoped state and ensures the live subscription is active. */
  async refresh(): Promise<HouseRoomScreenState | null> {
    if (this.closed || this.revoked) return null;
    const seq = ++this.loadSeq;
    try {
      const next = await sessionOps.screenHouseState(
        this.session,
        this.options.size ? { size: this.options.size } : {},
      );
      if (this.closed || this.revoked || seq !== this.loadSeq) return null;
      this.stateAt = this.now();
      this.setSnap({ status: 'ready', state: next, error: null });
      this.ensureSubscription(next.burrowId);
      this.scheduleCalendarRefresh(next);
      return next;
    } catch (err) {
      if (this.closed || this.revoked || seq !== this.loadSeq) return null;
      const message = err instanceof Error ? err.message : 'Could not load room screen state.';
      this.setSnap({ status: 'error', state: this.snap.state, error: message });
      return null;
    }
  }

  /** Executes a signed room-screen light, blind, or safe-scene action. */
  act(input: z.input<typeof ScreenHouseActInput>, options?: CallOptions): Promise<HouseRoomScreenActResult> {
    return sessionOps.screenHouseAct(this.session, input, options);
  }

  /** Sends a command to a door the owner put on this screen (open and unlock only once confirmed on the screen). */
  door(
    input: z.input<typeof ScreenHouseDoorInput>,
    options?: CallOptions,
  ): Promise<HouseRoomScreenActResult> {
    return sessionOps.screenHouseDoor(this.session, input, options);
  }

  /**
   * Loads the optional owner-picked camera still when configured on this room screen: null when there is none. Reads
   * the room again first when its picture link is getting old, and once more when the box refuses the link (expired,
   * or the camera changed meanwhile), then tries again with the new one. A failure on the retry is thrown.
   */
  async loadCameraImage(options?: { signal?: AbortSignal }): Promise<ScreenImage | null> {
    if (this.stateAt !== null && this.now() - this.stateAt >= ROOM_SCREEN_CAMERA_LINK_RENEW_MS) {
      await this.refresh();
    }
    try {
      return await this.cameraImageNow(options);
    } catch (err) {
      if (!(err instanceof OperationError) || options?.signal?.aborted) throw err;
      await this.refresh();
      return this.cameraImageNow(options);
    }
  }

  private cameraImageNow(options?: { signal?: AbortSignal }): Promise<ScreenImage | null> {
    const cam = this.snap.state?.camera;
    if (!cam?.imageRef) return Promise.resolve(null);
    return sessionOps.screenHouseImage(this.session, { deviceId: cam.deviceId, ref: cam.imageRef }, options);
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private scheduleCalendarRefresh(state: HouseRoomScreenState): void {
    this.clearCalendarTimer();
    if (!state.calendar || this.closed || this.revoked) return;
    this.calendarTimer = setTimeout(() => {
      this.calendarTimer = null;
      void this.refresh();
    }, ROOM_SCREEN_CALENDAR_REFRESH_MS);
  }

  private clearCalendarTimer(): void {
    if (this.calendarTimer !== null) clearTimeout(this.calendarTimer);
    this.calendarTimer = null;
  }

  /** Stops listening and closes the room subscription. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearCalendarTimer();
    this.teardownSub();
    this.offState();
    this.offNotice();
    this.listeners.clear();
  }

  private ensureSubscription(burrowId: string): void {
    const topic = `house:${burrowId}`;
    if (this.sub && this.subTopic === topic) return;
    this.teardownSub();
    this.subTopic = topic;
    this.lastSeq = null;
    this.sub = this.session.subscribe([topic], {
      onEvent: (ev) => this.handleEvent(ev),
      onSnapshotRequired: () => {
        this.lastSeq = null;
        void this.refresh();
      },
      onReady: (info) => {
        if (info.reconnected) {
          this.lastSeq = null;
          void this.refresh();
        }
      },
    });
  }

  private handleEvent(ev: SessionEvent): void {
    if (this.closed || this.revoked) return;
    if (isResetEvent(ev.event)) {
      this.lastSeq = null;
      void this.refresh();
      return;
    }
    if (!isLiveUpdateEvent(ev.event)) return;

    const frame = ev.event;
    if (this.lastSeq !== null && frame.seq !== this.lastSeq + 1) {
      this.lastSeq = frame.seq;
      void this.refresh();
      return;
    }
    this.lastSeq = frame.seq;

    const current = this.snap.state;
    if (!current) {
      void this.refresh();
      return;
    }

    const { state: merged, needsReload } = applyRoomScreenLiveUpdate(current, frame);
    if (merged !== current) {
      this.setSnap({ status: 'ready', state: merged, error: null });
    }
    if (needsReload) {
      void this.refresh();
    }
  }

  private markRevoked(): void {
    this.revoked = true;
    this.clearCalendarTimer();
    this.teardownSub();
    if (this.snap.status !== 'revoked' || this.snap.state !== null) {
      this.setSnap({ status: 'revoked', state: null, error: null });
    }
  }

  private teardownSub(): void {
    this.sub?.close();
    this.sub = null;
    this.subTopic = null;
    this.lastSeq = null;
  }

  private setSnap(next: RoomScreenSnapshot): void {
    this.snap = next;
    for (const listener of this.listeners) listener();
  }
}
