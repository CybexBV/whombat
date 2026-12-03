/**
 * Startup crash-recovery helpers for `HouseAutomationEngine`: settles expired helper timers and
 * replays only recent, current-revision, idempotent, allowlist-permitted interrupted actions.
 */
import type { HouseActionCommand } from '../../domain/house.js';
import {
  checkCapabilityActionAllowed,
  type HouseAllowlistCheckContext,
  isHouseActionIdempotent,
  isSirenCapability,
} from './allowlist.js';
import { capKey, safeHostCall } from './engine-state.js';
import type {
  HouseAutomationActionContext,
  HouseAutomationExecuteResult,
  HouseAutomationHost,
  HouseAutomationPendingAction,
  HouseAutomationRunEvent,
  HouseAutomationStartupReport,
} from './engine-types.js';
import type {
  HouseAutomationCapabilityInfo,
  HouseHelperDefinition,
  HouseHelperId,
  HouseHelperState,
  HouseSequenceId,
} from './model.js';

/**
 * Restores persisted helper states using newest-wins (`changedAt`), then settles any running
 * timers past `endsAt` to idle without firing late. Save hook failures never abort startup.
 */
export async function restorePersistedHelpers(input: {
  persisted: Readonly<Record<string, HouseHelperState>> | undefined;
  helperDefs: ReadonlyMap<HouseHelperId, HouseHelperDefinition>;
  helperStates: Map<HouseHelperId, HouseHelperState>;
  host: HouseAutomationHost;
  now: number;
}): Promise<void> {
  if (input.persisted) {
    for (const [id, state] of Object.entries(input.persisted)) {
      const helperId = id as HouseHelperId;
      const def = input.helperDefs.get(helperId);
      if (!def || def.kind !== state.kind) continue;
      const existing = input.helperStates.get(helperId);
      if (existing && state.changedAt <= existing.changedAt) continue;
      input.helperStates.set(helperId, state);
    }
  }

  for (const [helperId, state] of [...input.helperStates]) {
    if (
      state.kind === 'timer' &&
      state.status === 'running' &&
      state.endsAt !== null &&
      state.endsAt <= input.now
    ) {
      const settled: HouseHelperState = {
        kind: 'timer',
        status: 'idle',
        durationSeconds: state.durationSeconds,
        endsAt: null,
        remainingMs: null,
        changedAt: input.now,
      };
      input.helperStates.set(helperId, settled);
      await safeHostCall(() => input.host.onHelperChanged?.(helperId, settled, input.now));
    }
  }
}

/**
 * Reconciles one crash-interrupted action: replays iff current-revision, within the replay age
 * window (`maxReplayAgeMs`), idempotent, and allowlist-permitted.
 */
export async function recoverInterruptedAction(input: {
  pending: HouseAutomationPendingAction;
  now: number;
  maxReplayAgeMs: number;
  report: HouseAutomationStartupReport;
  isCurrent: boolean;
  capabilities: ReadonlyMap<string, HouseAutomationCapabilityInfo>;
  allowlistCtx: HouseAllowlistCheckContext;
  host: HouseAutomationHost;
  registerContext(automationId: string | null, sequenceId: HouseSequenceId | null): string;
  registerExternalContext(
    contextId: string,
    automationId: string | null,
    sequenceId: HouseSequenceId | null,
  ): void;
  safeExecuteCapability(req: {
    deviceId: string;
    capabilityId: string;
    command: HouseActionCommand;
    context: HouseAutomationActionContext;
  }): Promise<HouseAutomationExecuteResult>;
  emitEvent(event: HouseAutomationRunEvent): void;
}): Promise<void> {
  const { pending, now, maxReplayAgeMs, report } = input;
  const tooOld = now - pending.startedAt > maxReplayAgeMs;
  if (!input.isCurrent || tooOld) {
    await safeHostCall(() => input.host.onPendingActionSettled?.(pending.runId, pending.stepIndex, 'stale'));
    report.skippedStaleActions.push({ runId: pending.runId, stepIndex: pending.stepIndex });
    input.emitEvent({
      kind: 'action_recovered',
      runId: pending.runId,
      stepIndex: pending.stepIndex,
      resolution: 'stale',
      at: now,
    });
    return;
  }

  const cap = input.capabilities.get(capKey(pending.deviceId, pending.capabilityId));
  const idempotent = isHouseActionIdempotent(pending.command, cap?.kind, {
    isSiren: cap ? isSirenCapability(cap) : false,
  });
  if (!idempotent) {
    await safeHostCall(() =>
      input.host.onPendingActionSettled?.(pending.runId, pending.stepIndex, 'uncertain'),
    );
    report.uncertainActions.push({
      runId: pending.runId,
      stepIndex: pending.stepIndex,
      reason: 'not_idempotent',
    });
    input.emitEvent({
      kind: 'action_recovered',
      runId: pending.runId,
      stepIndex: pending.stepIndex,
      resolution: 'uncertain',
      at: now,
    });
    return;
  }

  const allow = checkCapabilityActionAllowed(
    {
      deviceId: pending.deviceId,
      capabilityId: pending.capabilityId,
      command: pending.command,
      durationSeconds: pending.durationSeconds ?? undefined,
    },
    input.allowlistCtx,
  );
  if (!allow.allowed) {
    await safeHostCall(() => input.host.onPendingActionSettled?.(pending.runId, pending.stepIndex, 'failed'));
    report.uncertainActions.push({
      runId: pending.runId,
      stepIndex: pending.stepIndex,
      reason: 'refused',
      refusalCode: allow.code,
    });
    input.emitEvent({
      kind: 'action_recovered',
      runId: pending.runId,
      stepIndex: pending.stepIndex,
      resolution: 'refused',
      refusalCode: allow.code,
      at: now,
    });
    return;
  }

  const contextId = input.registerContext(pending.automationId, pending.sequenceId);
  const res = await input.safeExecuteCapability({
    deviceId: pending.deviceId,
    capabilityId: pending.capabilityId,
    command: pending.command,
    context: {
      contextId,
      automationId: pending.automationId,
      sequenceId: pending.sequenceId,
      runId: pending.runId,
      revision: pending.revision,
      stepIndex: pending.stepIndex,
      deadlineAt: null,
      durationSeconds: null,
      ...(allow.resolvedTemperature !== undefined ? { resolvedTemperature: allow.resolvedTemperature } : {}),
    },
  });
  if (res.sourceContextId) {
    input.registerExternalContext(res.sourceContextId, pending.automationId, pending.sequenceId);
  }
  await safeHostCall(() =>
    input.host.onPendingActionSettled?.(pending.runId, pending.stepIndex, res.outcome),
  );
  report.replayedActions.push({ runId: pending.runId, stepIndex: pending.stepIndex, outcome: res.outcome });
  input.emitEvent({
    kind: 'action_recovered',
    runId: pending.runId,
    stepIndex: pending.stepIndex,
    resolution: 'replayed',
    outcome: res.outcome,
    at: now,
  });
}
