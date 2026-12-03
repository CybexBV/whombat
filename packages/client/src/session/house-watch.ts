/**
 * Keeps the box told which House room this session currently has open (`house.watch`, session minor 42),
 * clears the client's per-room live buffer on unwatch, and on every session ready (new or resumed) sends
 * `house.watch` again for an open room and re-reads House without cancelling in-flight reads.
 */
import type { QueryClient } from '@tanstack/query-core';
import { HOUSE_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { clearHouseRoomBuffer, installHouseLiveMerge, invalidateHouseQueries } from '../query/house';
import { sessionOps } from './managed-ops';
import type { ApplianceSession } from './types';

export interface HouseWatchReporterOptions {
  /** QueryClient whose House reads are re-read (without cancelling) on session ready and whose room buffer clears on unwatch. */
  queryClient?: QueryClient;
}

const HOUSE_RECONNECT_READS = [
  'house.status',
  'house.overview',
  'house.room',
  'house.device',
  'house.scenes',
] as const;

export class HouseWatchReporter {
  private wanted: string | null = null;
  private told: string | null = null;
  private epoch = 0;
  private inFlight: Promise<void> | null = null;
  private readonly offState: () => void;
  private readonly offMerge: (() => void) | null;
  private closed = false;

  constructor(
    private readonly session: ApplianceSession,
    private readonly options: HouseWatchReporterOptions = {},
  ) {
    this.offMerge = options.queryClient ? installHouseLiveMerge(options.queryClient) : null;
    this.offState = session.onState((state) => {
      if (state.status !== 'open') {
        this.epoch += 1;
        this.told = null;
        return;
      }
      // Every session ready (new or resumed): bump epoch so any in-flight call from an earlier
      // connection knows to retry on the new open session, then re-read House without cancel.
      this.epoch += 1;
      this.told = null;
      void this.onSessionReady();
    });
  }

  /** Currently watched room id (or null when no room is open). */
  roomId(): string | null {
    return this.wanted;
  }

  /** Sets the open room (or null to unwatch), dropping any old room buffer immediately. */
  set(roomId: string | null): Promise<void> {
    if (this.closed) return Promise.resolve();
    const prev = this.wanted;
    if (prev !== null && prev !== roomId && this.options.queryClient) {
      clearHouseRoomBuffer(this.options.queryClient, prev);
    }
    if (roomId === this.wanted && roomId === this.told && !this.inFlight) return Promise.resolve();
    this.wanted = roomId;
    return this.flush();
  }

  close(): void {
    this.closed = true;
    this.offState();
    this.offMerge?.();
    if (this.wanted !== null && this.options.queryClient) {
      clearHouseRoomBuffer(this.options.queryClient, this.wanted);
    }
  }

  private async onSessionReady(): Promise<void> {
    if (this.closed) return;
    if (this.wanted !== null) {
      await this.flush();
    }
    if (!this.closed && this.options.queryClient) {
      invalidateHouseQueries(this.options.queryClient, HOUSE_RECONNECT_READS);
    }
  }

  private flush(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.inFlight) {
      return this.inFlight.then(() => this.flush());
    }
    let run: Promise<void> | null = null;
    run = (async () => {
      try {
        await this.flushLoop();
      } finally {
        if (this.inFlight === run) this.inFlight = null;
      }
    })();
    this.inFlight = run;
    return run;
  }

  private async flushLoop(): Promise<void> {
    while (!this.closed) {
      const state = this.session.state();
      if (state.status !== 'open' || !protocolAtLeast(state.info.protocol, HOUSE_MINOR)) return;
      if (this.wanted === this.told) return;
      const target = this.wanted;
      const epoch = this.epoch;
      let sent = false;
      try {
        await sessionOps.houseWatch(this.session, { roomId: target });
        sent = epoch === this.epoch && this.session.state().status === 'open';
      } catch {
        // Next change, reconnect, or loop iteration (if epoch/target moved on) will send again.
      }
      if (sent) {
        this.told = target;
        continue;
      }
      // If the call ended unsent while the session is open and either a new connection epoch
      // arrived or the wanted room changed, flush again immediately.
      if (
        !this.closed &&
        this.session.state().status === 'open' &&
        this.wanted !== this.told &&
        (this.epoch !== epoch || this.wanted !== target)
      ) {
        continue;
      }
      return;
    }
  }
}
