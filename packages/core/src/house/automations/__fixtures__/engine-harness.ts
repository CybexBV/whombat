/**
 * The engine with a fake clock and host for its tests: every action, notice, deadline and run event it hands the host is
 * recorded, and what an action answers can be changed mid-test.
 */
import type { z } from 'zod';
import type { HouseActionCommand, HouseCapabilityMeta, HouseCapabilityState } from '../../../domain/house.js';
import {
  type HouseAutomationActionContext,
  type HouseAutomationDeadline,
  HouseAutomationEngine,
  type HouseAutomationEngineOptions,
  type HouseAutomationExecuteResult,
  type HouseAutomationNotice,
  type HouseAutomationRunEvent,
  type HouseDeadlineClearReason,
  type HouseEngineClock,
  type HouseEngineTimerHandle,
  type HouseEngineTimers,
} from '../engine.js';
import {
  type HouseAutomationCapabilityInfo,
  HouseAutomationEntry,
  type HouseAutomationProgram,
} from '../model.js';

export class FakeClockAndTimers implements HouseEngineClock, HouseEngineTimers {
  private currentMs: number;
  private nextTimerId = 1;
  private readonly scheduled = new Map<number, { dueAt: number; fn: () => void }>();

  constructor(startIso: string) {
    this.currentMs = Date.parse(startIso);
  }

  now(): number {
    return this.currentMs;
  }

  setTimeout(fn: () => void, ms: number): HouseEngineTimerHandle {
    const id = this.nextTimerId++;
    this.scheduled.set(id, { dueAt: this.currentMs + Math.max(0, ms), fn });
    return {
      cancel: () => {
        this.scheduled.delete(id);
      },
    };
  }

  async advance(ms: number, flushFn?: () => Promise<void>): Promise<void> {
    const target = this.currentMs + ms;
    while (true) {
      let nextId: number | null = null;
      let nextDue = Number.POSITIVE_INFINITY;
      for (const [id, entry] of this.scheduled) {
        if (entry.dueAt <= target && entry.dueAt < nextDue) {
          nextDue = entry.dueAt;
          nextId = id;
        }
      }
      if (nextId === null) break;
      const entry = this.scheduled.get(nextId);
      this.scheduled.delete(nextId);
      this.currentMs = nextDue;
      entry?.fn();
      if (flushFn) await flushFn();
    }
    this.currentMs = target;
    if (flushFn) await flushFn();
  }
}

export function meta(overrides: Partial<HouseCapabilityMeta> = {}): HouseCapabilityMeta {
  return { deviceClass: null, unit: null, min: null, max: null, step: null, ...overrides };
}

export function cap(overrides: Partial<HouseAutomationCapabilityInfo>): HouseAutomationCapabilityInfo {
  return {
    deviceId: 'hdv_light',
    capabilityId: 'hcp_light',
    deviceName: 'Hall light',
    capabilityName: 'Light',
    roomName: 'Hall',
    engine: 'native',
    placement: 'room',
    deviceClass: 'everyday',
    ownerSetClass: false,
    available: true,
    readOnly: false,
    kind: 'light',
    seenWith: 'see',
    actedWith: 'use',
    meta: meta(),
    ...overrides,
  };
}

export function stateOf(overrides: Partial<HouseCapabilityState> = {}): HouseCapabilityState {
  return { available: true, stale: false, lastChanged: null, ...overrides };
}

export type ProgramInput = Omit<z.input<typeof HouseAutomationProgram>, 'revision'> & { revision?: number };

export function makeEntry(id: string, program: ProgramInput, enabled = true): HouseAutomationEntry {
  return HouseAutomationEntry.parse({ id, enabled, program: { revision: 1, ...program } });
}

export interface RecordedCall {
  deviceId: string;
  capabilityId: string;
  command: HouseActionCommand;
  context: HouseAutomationActionContext;
}

export function createHarness(
  startIso = '2026-06-21T10:00:00Z',
  opts: {
    engineOpts?: Partial<HouseAutomationEngineOptions>;
    onDeadlineSetHook?: (dl: HouseAutomationDeadline) => void | Promise<void>;
    onDeadlineClearedHook?: (id: string, reason: HouseDeadlineClearReason) => void | Promise<void>;
    onPendingActionStartedHook?: () => void | Promise<void>;
    onHelperChangedHook?: () => void | Promise<void>;
    emitNoticeHook?: (n: HouseAutomationNotice) => void | Promise<void>;
  } = {},
) {
  const clock = new FakeClockAndTimers(startIso);
  const calls: RecordedCall[] = [];
  const notices: HouseAutomationNotice[] = [];
  const pendingNoticesSet: Array<{ ownerKey: string; notice: HouseAutomationNotice }> = [];
  const pendingNoticesCleared: string[] = [];
  const deadlinesSet: HouseAutomationDeadline[] = [];
  const deadlinesCleared: Array<{ id: string; reason: HouseDeadlineClearReason }> = [];
  const deadlineOps: string[] = [];
  const alarmFiringChanges: Array<number | null> = [];
  const events: HouseAutomationRunEvent[] = [];

  let executeHandler: (req: RecordedCall) => Promise<HouseAutomationExecuteResult> = async () => ({
    outcome: 'done',
  });

  const engine = new HouseAutomationEngine({
    clock,
    timers: clock,
    ...opts.engineOpts,
    host: {
      executeCapabilityAction: async (req) => {
        calls.push(req);
        return executeHandler(req);
      },
      emitNotice: async (n) => {
        if (opts.emitNoticeHook) await opts.emitNoticeHook(n);
        notices.push(n);
      },
      onDeadlineSet: async (dl) => {
        deadlinesSet.push(dl);
        deadlineOps.push(`set:${dl.id}`);
        if (opts.onDeadlineSetHook) await opts.onDeadlineSetHook(dl);
      },
      onDeadlineCleared: (id, reason) => {
        deadlinesCleared.push({ id, reason });
        deadlineOps.push(`clear:${id}:${reason}`);
        if (opts.onDeadlineClearedHook) return opts.onDeadlineClearedHook(id, reason);
      },
      onPendingActionStarted: () => {
        if (opts.onPendingActionStartedHook) return opts.onPendingActionStartedHook();
      },
      onHelperChanged: () => {
        if (opts.onHelperChangedHook) return opts.onHelperChangedHook();
      },
      onAlarmFiringChanged: (at) => {
        alarmFiringChanges.push(at);
      },
      onPendingNoticeSet: (ownerKey, notice) => {
        pendingNoticesSet.push({ ownerKey, notice });
      },
      onPendingNoticeCleared: (ownerKey) => {
        pendingNoticesCleared.push(ownerKey);
      },
      onRunEvent: (ev) => {
        events.push(ev);
      },
    },
  });

  return {
    clock,
    engine,
    calls,
    notices,
    pendingNoticesSet,
    pendingNoticesCleared,
    deadlinesSet,
    deadlinesCleared,
    deadlineOps,
    alarmFiringChanges,
    events,
    setExecuteHandler(fn: (req: RecordedCall) => Promise<HouseAutomationExecuteResult>) {
      executeHandler = fn;
    },
  };
}

export const VALVE = cap({
  deviceId: 'hdv_v',
  capabilityId: 'hcp_v',
  kind: 'valve',
  deviceClass: 'owner',
  actedWith: 'owner',
  seenWith: 'owner',
  isWateringValve: true,
  wateringMaxRunSeconds: 600,
  meta: meta({ deviceClass: 'watering' }),
});

export const SIREN = cap({
  deviceId: 'hdv_s',
  capabilityId: 'hcp_s',
  kind: 'switch',
  deviceClass: 'owner',
  actedWith: 'owner',
  seenWith: 'owner',
  isSiren: true,
  meta: meta({ haDomain: 'siren' }),
});

export const HW_SIREN = cap({
  deviceId: 'hdv_s_hw',
  capabilityId: 'hcp_s_hw',
  kind: 'switch',
  deviceClass: 'owner',
  actedWith: 'owner',
  seenWith: 'owner',
  isSiren: true,
  deviceEnforcesTimeLimit: true,
  meta: meta({ haDomain: 'siren' }),
});

export const ALARM = cap({
  deviceId: 'hdv_a',
  capabilityId: 'hcp_a',
  kind: 'alarm',
  deviceClass: 'door',
  actedWith: 'doors',
  seenWith: 'doors',
  meta: meta({ doorKind: 'alarm' }),
});
