/**
 * Reads per-turn timing records written by the Hermes plugin (`whombat_hermes/timing.py`) into the profile
 * and converts them into `TurnEvent` timing entries. Keeping this in its own small module keeps the Hermes
 * provider concise and easy to test directly.
 */
import { readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { TurnEvent } from '../contract';
import { HERMES_TIMING_FILE, HERMES_TURNS_DIR, SESSION_TIMING_FILE } from './config';

export type TimingTurnEvent = Extract<TurnEvent, { type: 'timing' }>;

/**
 * Where the Hermes plugin writes timing lines for a turn: inside the session's turn folder in a pod,
 * or at the profile root when Hermes runs outside a pod.
 */
export function hermesTimingPath(profile: string, sessionId: string | null, pod: boolean): string | null {
  if (!pod) return join(profile, HERMES_TIMING_FILE);
  if (!sessionId) return null;
  return join(profile, HERMES_TURNS_DIR, sessionId, SESSION_TIMING_FILE);
}

/** Parses one JSON line emitted by `whombat_hermes/timing.py`, or returns null when malformed. */
export function parseHermesTimingLine(line: string): TimingTurnEvent | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as { phase?: unknown; atMs?: unknown };
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      typeof parsed.phase !== 'string' ||
      !parsed.phase ||
      typeof parsed.atMs !== 'number' ||
      !Number.isFinite(parsed.atMs)
    )
      return null;
    return { type: 'timing', phase: parsed.phase, atMs: Math.round(parsed.atMs) };
  } catch {
    return null;
  }
}

/**
 * Tails a single turn's timing file incrementally so repeated flushes (for example across steered rounds
 * and at turn end) emit each Hermes phase once without polling.
 */
export class HermesTimingReader {
  #path: string | null = null;
  #seenLines = 0;

  /** Points the reader at `path` and clears any lines left over from an earlier turn. */
  async reset(path: string | null): Promise<void> {
    this.#path = path;
    this.#seenLines = 0;
    if (path) await rm(path, { force: true }).catch(() => {});
  }

  /**
   * Returns any newly written timing events since the last drain. Synchronous so provider teardown can
   * always flush pending timings before closing its event queue.
   */
  drainSync(): TimingTurnEvent[] {
    if (!this.#path) return [];
    let raw: string;
    try {
      raw = readFileSync(this.#path, 'utf8');
    } catch {
      return [];
    }
    const lines = raw.split('\n');
    // Only consume complete newline-terminated lines so a concurrent append is never read half-written.
    const complete = lines.length - 1;
    if (complete <= this.#seenLines) return [];
    const out: TimingTurnEvent[] = [];
    for (let i = this.#seenLines; i < complete; i++) {
      const ev = parseHermesTimingLine(lines[i] ?? '');
      if (ev) out.push(ev);
    }
    this.#seenLines = complete;
    return out;
  }
}
