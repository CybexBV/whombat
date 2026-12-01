/**
 * The help desk's clock against the box's, by connection (docs/decisions/freshworks.md). An answer's `Date` is rounded
 * down to the second and was written somewhere between sending the read and its answer, so each read bounds the
 * difference. Items are timed by the box's clock on the early side, so one never seems later than it was; that needs a
 * narrow measure, and until there is one nothing is timed (the poller waits).
 */
import { HELPDESK_SKEW_MS } from './items';

/**
 * The widest a measure (from sending the read to its answer) may be to time items by: an item's time is then at most
 * this and two seconds' rounding early, within the engine's allowance.
 */
const CLOCK_SPREAD_MAX_MS = HELPDESK_SKEW_MS - 2_000;

/** The help desk's clock less the box's, between two bounds. `good`: narrow enough to time items by. */
interface Measure {
  low: number;
  high: number;
  good: boolean;
}

export class DeskClocks {
  readonly #measures = new Map<string, Measure>();
  constructor(private readonly now: () => number) {}

  /**
   * Measures a connection's help desk clock from an answer's `Date`, with when the read was sent and when its answer
   * came. A narrow measure is kept (else the last narrow one stays), a wide one only while there is no narrow one.
   * Answers this measure's low bound, or null when the answer had no `Date`.
   */
  measure(id: string, deskAt: Date | null, sent: number, received: number): number | null {
    if (!deskAt) return null;
    const m: Measure = {
      low: deskAt.getTime() - received,
      high: deskAt.getTime() + 1000 - sent,
      good: received - sent <= CLOCK_SPREAD_MAX_MS,
    };
    if (m.good || !this.#measures.get(id)?.good) this.#measures.set(id, m);
    return m.low;
  }

  /** A read whose answer's `Date` measures the help desk's clock. */
  async timed<T extends { at: Date | null }>(id: string, read: () => Promise<T>): Promise<T> {
    const sent = this.now();
    const answer = await read();
    this.measure(id, answer.at, sent, this.now());
    return answer;
  }

  /** Whether items can be timed now: a narrow measure was taken since the server started. */
  good(id: string): boolean {
    return this.#measures.get(id)?.good ?? false;
  }

  /** The kept measure's low bound (0 before any). */
  low(id: string): number {
    return this.#measures.get(id)?.low ?? 0;
  }

  /**
   * A help desk time by the box's clock, on the early side: an item never seems later than it was, so a ticket from
   * before an automation began listening can't seem to come after it. Only with a good measure.
   */
  boxTime(id: string, deskAt: Date): Date {
    return new Date(deskAt.getTime() - (this.#measures.get(id)?.high ?? 0));
  }

  /** The help desk's clock now, as far as the box can tell, on the early side. */
  deskNow(id: string): Date {
    return new Date(this.now() + this.low(id));
  }

  /** Forgets the connections nothing listens to any more. */
  keepOnly(listened: ReadonlyMap<string, unknown>): void {
    for (const id of this.#measures.keys()) if (!listened.has(id)) this.#measures.delete(id);
  }
}
