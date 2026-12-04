// A native House setup turn may wait on the person for minutes (a pairing window of up to 10). The box takes the turn at
// once and answers when the house service does, so the app waits the step's own limit and a minute, never less than
// usual: the step is the one the previous turn of that setup answered, remembered here as the answers pass.
import { houseClientSetupTurnWaitMs } from '@whombat/core';
import type { CallOptions, OperationResponse } from './types';

const SETUP_BEGIN_OP = 'house.native.setupBegin';
const SETUP_CONTINUE_OP = 'house.native.setupContinue';
/** Setups whose step is kept: a person runs one or two at a time. */
const REMEMBERED_SETUPS = 16;

type Step = { kind: string; seconds?: number } | null;

export function createHouseSetupWaits() {
  const steps = new Map<string, Step>();

  return {
    /** The call's options with the wait its turn needs, unless the caller chose one. */
    optionsFor(op: string, wire: { body?: unknown }, callOptions: CallOptions): CallOptions {
      if (callOptions.acceptedWaitMs !== undefined) return callOptions;
      if (op === SETUP_BEGIN_OP) return { ...callOptions, acceptedWaitMs: houseClientSetupTurnWaitMs(null) };
      if (op !== SETUP_CONTINUE_OP) return callOptions;
      const setupId = (wire.body as { setupId?: unknown } | undefined)?.setupId;
      const step = typeof setupId === 'string' ? steps.get(setupId) : undefined;
      return { ...callOptions, acceptedWaitMs: houseClientSetupTurnWaitMs(step ?? null) };
    },

    /** Remembers the step a setup turn answered, for the wait of the next one. */
    remember(op: string, res: OperationResponse): void {
      if (op !== SETUP_BEGIN_OP && op !== SETUP_CONTINUE_OP) return;
      const turn = res.body as { setupId?: unknown; kind?: unknown; step?: Step } | undefined;
      if (res.status !== 200 || typeof turn?.setupId !== 'string') return;
      steps.delete(turn.setupId);
      if (turn.kind === 'done' || !turn.step) return;
      steps.set(turn.setupId, turn.step);
      if (steps.size > REMEMBERED_SETUPS) steps.delete(steps.keys().next().value as string);
    },
  };
}
