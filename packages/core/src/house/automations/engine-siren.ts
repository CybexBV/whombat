/**
 * Alarm-mode siren sounding with race-safe re-checks around deadline persistence and execution.
 * Mirrors the alarm-siren safety path in `engine-executor.ts`: a disarm or stop-firing that lands
 * while the deadline is being persisted aborts before `turn_on` is sent, and one that lands while
 * `turn_on` is in flight immediately silences every siren once `turn_on` settles.
 */
import type { HouseActionCommand, HouseActionOutcome } from '../../domain/house.js';
import { isSirenCapability } from './allowlist.js';
import type { DeadlineController } from './engine-deadlines.js';
import { capKey } from './engine-state.js';
import type {
  HouseAutomationActionContext,
  HouseAutomationExecuteResult,
  HouseEngineClock,
} from './engine-types.js';
import { type HouseAlarmStatus, type HouseAutomationCapabilityInfo, SIREN_MAX_RUN_SECONDS } from './model.js';

export interface SoundAlarmSirenRequest {
  deviceId: string;
  capabilityId: string;
  durationSeconds?: number;
  runId?: string;
}

export interface SoundAlarmSirenDeps {
  clock: HouseEngineClock;
  deadlines: DeadlineController;
  capabilities: ReadonlyMap<string, HouseAutomationCapabilityInfo>;
  soundedSirens: Set<string>;
  currentAlarmStatus(): HouseAlarmStatus;
  getAlarmFiringStartedAt(): number | null;
  nextId(prefix: string): string;
  registerContext(automationId: string | null, sequenceId: null): string;
  registerExternalContext(contextId: string): void;
  safeExecuteCapability(req: {
    deviceId: string;
    capabilityId: string;
    command: HouseActionCommand;
    context: HouseAutomationActionContext;
  }): Promise<HouseAutomationExecuteResult>;
}

export async function executeSoundAlarmSiren(
  deps: SoundAlarmSirenDeps,
  req: SoundAlarmSirenRequest,
): Promise<HouseActionOutcome> {
  const status = deps.currentAlarmStatus();
  if (!status.armed || !status.firing) return 'failed';
  const now = deps.clock.now();
  const firingStartedAt = deps.getAlarmFiringStartedAt() ?? status.firingStartedAt ?? now;
  const remainingMs = firingStartedAt + SIREN_MAX_RUN_SECONDS * 1000 - now;
  if (remainingMs <= 0) return 'failed';
  const raw = req.durationSeconds ?? SIREN_MAX_RUN_SECONDS;
  const durationSeconds = Math.min(SIREN_MAX_RUN_SECONDS, Math.max(1, Math.trunc(raw)));
  const runId = req.runId ?? deps.nextId('alm');
  const contextId = deps.registerContext(null, null);

  // Persist the crash-surviving deadline before sending `turn_on`. Rejections propagate so a
  // failed deadline save never leaves a siren running without a persisted shutoff.
  const created = await deps.deadlines.registerBeforeTurnOn({
    kind: 'siren',
    deviceId: req.deviceId,
    capabilityId: req.capabilityId,
    automationId: null,
    runId,
    durationSeconds,
    maxCapSeconds: SIREN_MAX_RUN_SECONDS,
    firingStartedAt,
  });

  // Re-check alarm firing status and remaining 5-minute budget after persisting the deadline:
  // a disarm or stop-firing that arrived mid-save must abort before `turn_on` is ever sent.
  const afterSave = deps.currentAlarmStatus();
  const afterSaveNow = deps.clock.now();
  const afterSaveStart = deps.getAlarmFiringStartedAt() ?? afterSave.firingStartedAt ?? firingStartedAt;
  const afterSaveRemainingMs = afterSaveStart + SIREN_MAX_RUN_SECONDS * 1000 - afterSaveNow;
  if (!afterSave.armed || !afterSave.firing || afterSaveRemainingMs <= 0) {
    await deps.deadlines.clearById(created.id, afterSave.armed ? 'alarm_stopped' : 'alarm_disarmed');
    return 'failed';
  }

  const k = capKey(req.deviceId, req.capabilityId);
  const effectiveDuration = Math.min(durationSeconds, Math.max(1, Math.ceil(afterSaveRemainingMs / 1000)));
  deps.soundedSirens.add(k);

  const res = await deps.safeExecuteCapability({
    deviceId: req.deviceId,
    capabilityId: req.capabilityId,
    command: { kind: 'turn_on' },
    context: {
      contextId,
      automationId: null,
      sequenceId: null,
      runId,
      revision: 0,
      stepIndex: 0,
      deadlineAt: created.deadlineAt,
      durationSeconds: effectiveDuration,
    },
  });
  if (res.sourceContextId) {
    deps.registerExternalContext(res.sourceContextId);
  }
  if (res.outcome === 'failed') {
    deps.soundedSirens.delete(k);
  }

  const cap = deps.capabilities.get(k);
  const afterExec = deps.currentAlarmStatus();
  const stillFiring = afterExec.armed && afterExec.firing;
  await deps.deadlines.reconcileStart(
    created,
    res.outcome,
    stillFiring && Boolean(res.deviceEnforcedTimeLimit || cap?.deviceEnforcesTimeLimit),
  );

  // Re-check after `turn_on` settles: if the alarm disarmed or stopped while `turn_on` was in
  // flight, switch off every siren right away (including this one even if absent from `capabilities`).
  if (res.outcome !== 'failed' && !stillFiring) {
    const reason = afterExec.armed ? 'alarm_stopped' : 'alarm_disarmed';
    const coveredByDeadline = deps.deadlines.snapshot().some((d) => capKey(d.deviceId, d.capabilityId) === k);
    const coveredByCapability = Boolean(cap && !cap.readOnly && isSirenCapability(cap));
    deps.soundedSirens.clear();
    await deps.deadlines.shutOffAllSirens(reason, deps.capabilities);
    if (!coveredByDeadline && !coveredByCapability) {
      const shutoffCtx = deps.registerContext(null, null);
      const offRes = await deps.safeExecuteCapability({
        deviceId: req.deviceId,
        capabilityId: req.capabilityId,
        command: { kind: 'turn_off' },
        context: {
          contextId: shutoffCtx,
          automationId: null,
          sequenceId: null,
          runId: `siren_shutoff_${req.capabilityId}`,
          revision: 0,
          stepIndex: -1,
          deadlineAt: null,
          durationSeconds: null,
          isDeadlineShutoff: true,
        },
      });
      if (offRes.sourceContextId) {
        deps.registerExternalContext(offRes.sourceContextId);
      }
    }
  }

  return res.outcome;
}
