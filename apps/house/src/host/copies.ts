/**
 * The copy for a backup file, and taking one back on another box: the house host's part of it that isn't about running
 * instances. The copy's data folders wait as files under `<state>/copies/` (`../store/copy.ts`), one going out and one
 * coming in at a time; the host decides when the service is held and starts the instances taken back.
 */
import { rmSync } from 'node:fs';
import {
  HOUSE_SERVICE_AUTH_MAX_LINE_BYTES,
  type HouseServiceCopy,
  type HouseServiceCopyData,
  type HouseServiceCopyExportResult,
  type HouseServiceCopyOutcome,
  type HouseServiceCopyReadResult,
} from '@whombat/core';
import {
  applyCopy,
  type CopyIntegrationInfo,
  checkCopyData,
  clearCopies,
  copyDataPath,
  ensureCopiesDir,
  makeCopyDocument,
  newCopyId,
  planCopy,
  readPiece,
  unpackCopyData,
  writeCopyData,
  writePiece,
} from '../store/copy.js';
import type { HouseStore, StoredInstance } from '../store/store.js';
import { HouseHostError } from './helpers.js';

/** What taking back a copy needs from the host. */
export interface CopyTakeBackHooks {
  integration: (id: string) => CopyIntegrationInfo;
  /**
   * Holds the service (written before any instance or part is added); `wasHeld` says it was held already, `settled`
   * settles once everything is paused.
   */
  hold: () => { wasHeld: boolean; settled: Promise<unknown> };
  /** Ends a hold this take-back started when nothing of the copy was written after all. */
  unhold: () => Promise<unknown>;
  /** Makes the runtime of an instance just added (it stays stopped while the service is held). */
  added: (stored: StoredInstance) => void;
}

export interface CopyTakeBackResult {
  instances: { id: string; outcome: HouseServiceCopyOutcome }[];
  serviceScopes: string[];
}

const message = (err: unknown, fallback: string) =>
  err instanceof Error ? err.message.slice(0, 300) : fallback;

export class HouseHostCopies {
  /** The copy being read out (`copy.export` … `copy.read`), and the one being received (`copy.write`). */
  #out: string | null = null;
  #in: string | null = null;

  constructor(private readonly store: HouseStore) {
    // Copies left waiting by a service that stopped halfway are of no use any more, and the data folders' files in
    // them don't belong anywhere else.
    try {
      clearCopies(store);
    } catch {
      // A copy left behind is removed at the next start.
    }
  }

  /**
   * Makes the copy: the instances with their config and keys opened, the devices they last reported and the service's
   * own parts, answered at once; the data folders wait as a file read out with `read`.
   */
  export(now: number): HouseServiceCopyExportResult {
    try {
      ensureCopiesDir(this.store);
      if (this.#out) rmSync(copyDataPath(this.store, 'out', this.#out), { force: true });
      const copyId = newCopyId();
      this.#out = null;
      const copy = makeCopyDocument(this.store, now);
      // The answer travels as one line: a copy past the line limit fails here, plainly, rather than end the connection.
      if (Buffer.byteLength(JSON.stringify(copy)) > HOUSE_SERVICE_AUTH_MAX_LINE_BYTES - 64 * 1024) {
        throw new Error('The integrations’ settings are too large for a copy.');
      }
      const ids = copy.instances.map((i) => i.id);
      const data = writeCopyData(this.store, copyDataPath(this.store, 'out', copyId), ids);
      if (data) this.#out = copyId;
      return { copyId, copy, data };
    } catch (err) {
      throw new HouseHostError('export_failed', message(err, 'The copy could not be made.'));
    }
  }

  /** One piece of the copy's data folders; the last one removes the copy. */
  read(params: { copyId: string; offset: number }): HouseServiceCopyReadResult {
    if (params.copyId !== this.#out) throw new HouseHostError('not_found', 'No such copy.');
    const path = copyDataPath(this.store, 'out', params.copyId);
    try {
      const { bytes, end } = readPiece(path, params.offset);
      if (end) {
        rmSync(path, { force: true });
        this.#out = null;
      }
      return { data: bytes.toString('base64'), end };
    } catch (err) {
      throw new HouseHostError('export_failed', message(err, 'The copy could not be read.'));
    }
  }

  /** Receives one piece of a copy's data folders, in order (a piece sent again is taken once). */
  write(params: { copyId: string; offset: number; data: string }): { received: number } {
    try {
      ensureCopiesDir(this.store);
      if (this.#in !== params.copyId) {
        if (this.#in) rmSync(copyDataPath(this.store, 'in', this.#in), { force: true });
        rmSync(copyDataPath(this.store, 'in', params.copyId), { force: true });
        this.#in = params.copyId;
      }
      const bytes = Buffer.from(params.data, 'base64');
      return { received: writePiece(copyDataPath(this.store, 'in', params.copyId), params.offset, bytes) };
    } catch (err) {
      throw new HouseHostError('bad_request', message(err, 'Bad piece.'));
    }
  }

  /**
   * Takes back a copy: its data checked first, then the service held before anything is added, so a service stopped
   * halfway comes back held too. Instances this service has, or whose device it has, are left alone.
   */
  async take(
    params: { copyId: string; copy: HouseServiceCopy; data: HouseServiceCopyData },
    hooks: CopyTakeBackHooks,
  ): Promise<CopyTakeBackResult> {
    const dataPath = params.data ? copyDataPath(this.store, 'in', params.copyId) : null;
    try {
      if (dataPath && params.data) {
        try {
          checkCopyData(dataPath, params.data);
        } catch (err) {
          throw new HouseHostError('bad_request', message(err, 'The copy arrived damaged.'));
        }
      }
      const plan = planCopy(this.store, params.copy, hooks.integration);
      if (plan.add.length === 0 && plan.scopes.size === 0)
        return { instances: plan.outcomes, serviceScopes: [] };

      const ids = new Set(plan.add.map((i) => i.id));
      const undo = () => {
        for (const id of ids) {
          if (!this.store.getInstance(id)) this.store.removeInstanceDataDir(id);
        }
      };
      // The data folders first: no instance runs them before it is added, and a copy whose files don't unpack
      // leaves the box as it was, not held.
      try {
        if (dataPath) unpackCopyData(this.store, dataPath, ids);
      } catch (err) {
        undo();
        throw new HouseHostError('internal', message(err, 'The copy could not be taken back.'));
      }
      const hold = hooks.hold();
      try {
        for (const stored of applyCopy(this.store, plan)) hooks.added(stored);
      } catch (err) {
        undo();
        const written =
          [...ids].some((id) => this.store.getInstance(id)) ||
          [...plan.scopes.keys()].some((scope) => this.store.serviceStore(scope).keys().length > 0);
        if (!written && !hold.wasHeld) await hold.settled.then(hooks.unhold, hooks.unhold);
        throw new HouseHostError('internal', message(err, 'The copy could not be taken back.'));
      }
      await hold.settled;
      return { instances: plan.outcomes, serviceScopes: [...plan.scopes.keys()] };
    } finally {
      if (dataPath) rmSync(dataPath, { force: true });
      if (this.#in === params.copyId) this.#in = null;
    }
  }
}
