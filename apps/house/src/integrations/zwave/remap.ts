// Coalescing of node re-mapping. zwave-js reports an interviewed node value by value ("value added",
// "value removed", first reports of unseen values), and after a move from Home Assistant every node is
// interviewed again. Re-mapping the whole node and sending every capability's state on each of those would
// flood the server, so a node is re-mapped at most once per short window, and only states that changed go out.
import type { HouseCapabilityState } from '@whombat/core';
import type { IntegrationContext } from '../integration.js';

/** How long a node's value changes are gathered before it is mapped again. */
export const REMAP_COALESCE_MS = 250;

/** Runs `remap(nodeId)` at most once per `delayMs` per node, or right away on `flush`. */
export class NodeRemapQueue {
  private readonly pending = new Map<number, { cancel(): void }>();

  constructor(
    private readonly ctx: IntegrationContext,
    private readonly delayMs: number,
    private readonly remap: (nodeId: number) => void,
  ) {}

  /** Asks for a re-map soon; asks within the same window share one. */
  schedule(nodeId: number): void {
    if (this.pending.has(nodeId)) return;
    const timer = this.ctx.setTimeout(() => {
      this.pending.delete(nodeId);
      this.remap(nodeId);
    }, this.delayMs);
    this.pending.set(nodeId, timer);
  }

  /** Re-maps now (an interview finished, a node became ready) and drops the one that was waiting. */
  flush(nodeId: number): void {
    this.cancel(nodeId);
    this.remap(nodeId);
  }

  isPending(nodeId: number): boolean {
    return this.pending.has(nodeId);
  }

  cancel(nodeId: number): void {
    this.pending.get(nodeId)?.cancel();
    this.pending.delete(nodeId);
  }

  cancelAll(): void {
    for (const timer of this.pending.values()) timer.cancel();
    this.pending.clear();
  }
}

/** True when two capability states would look the same to the server. */
export function sameCapabilityState(a: HouseCapabilityState, b: HouseCapabilityState): boolean {
  return stableJson(a) === stableJson(b);
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const rec = v as Record<string, unknown>;
      return Object.fromEntries(
        Object.keys(rec)
          .filter((k) => rec[k] !== undefined)
          .sort()
          .map((k) => [k, rec[k]]),
      );
    }
    return v;
  });
}
