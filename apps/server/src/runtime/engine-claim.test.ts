/**
 * Unit tests for the Digger pilot claim rule, boundary checks, runner engine selection and unrunnable logic.
 */
import type { AgentProvider, DispatchMode, DispatchTrigger } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  DIGGER_PARITY_MODES,
  DIGGER_PARITY_PROVIDERS,
  DIGGER_PARITY_STANDALONE_TRIGGERS,
  DIGGER_PARITY_TRIGGERS,
  DIGGER_PILOT_TRIGGERS,
  type DiggerEligibilityInput,
  decideClaimEngine,
  diggerEligible,
  runnerEnginesOf,
  unrunnableEngineCause,
} from './engine-claim';

function baseEligible(overrides: Partial<DiggerEligibilityInput> = {}): DiggerEligibilityInput {
  return {
    mode: 'reply',
    trigger: 'dm',
    provider: 'claude',
    ...overrides,
  };
}

describe('runnerEnginesOf', () => {
  it('defaults absent or empty engines to Hermes only, and deduplicates advertised engines', () => {
    expect(runnerEnginesOf(undefined)).toEqual(['hermes']);
    expect(runnerEnginesOf(null)).toEqual(['hermes']);
    expect(runnerEnginesOf([])).toEqual(['hermes']);
    expect(runnerEnginesOf(['hermes', 'digger', 'digger'])).toEqual(['hermes', 'digger']);
  });
});

describe('diggerEligible', () => {
  it('allows every supported mode, trigger and provider', () => {
    for (const mode of DIGGER_PARITY_MODES) {
      for (const provider of DIGGER_PARITY_PROVIDERS) {
        for (const trigger of DIGGER_PARITY_TRIGGERS) {
          expect(
            diggerEligible(baseEligible({ mode, provider, trigger })),
            `${mode}:${provider}:${trigger}`,
          ).toBe(true);
        }
      }
    }
  });
});

describe('decideClaimEngine', () => {
  it('keeps non-Digger turns on Hermes and hides them from Digger-only runners', () => {
    expect(
      decideClaimEngine({
        eligible: false,
        provider: 'claude',
        claimingEngines: ['hermes'],
        connectedRunners: [{ providers: ['claude'], engines: ['hermes'] }],
      }),
    ).toBe('hermes');
    expect(
      decideClaimEngine({
        eligible: false,
        provider: 'claude',
        claimingEngines: ['hermes', 'digger'],
        connectedRunners: [{ providers: ['claude'], engines: ['hermes', 'digger'] }],
      }),
    ).toBe('hermes');
    expect(
      decideClaimEngine({
        eligible: false,
        provider: 'claude',
        claimingEngines: ['digger'],
        connectedRunners: [{ providers: ['claude'], engines: ['digger'] }],
      }),
    ).toBeNull();
  });

  it('gives Digger-eligible turns to a Digger runner, leaves them for one when connected, and falls back to Hermes otherwise', () => {
    expect(
      decideClaimEngine({
        eligible: true,
        provider: 'claude',
        claimingEngines: ['hermes', 'digger'],
        connectedRunners: [{ providers: ['claude'], engines: ['hermes', 'digger'] }],
      }),
    ).toBe('digger');

    // A Hermes-only runner skips a Digger turn while a Digger-capable Claude runner is connected.
    expect(
      decideClaimEngine({
        eligible: true,
        provider: 'claude',
        claimingEngines: ['hermes'],
        connectedRunners: [
          { providers: ['claude'], engines: ['hermes'] },
          { providers: ['claude'], engines: ['digger'] },
        ],
      }),
    ).toBeNull();

    // When no connected runner offers Digger for Claude, the Hermes runner falls back to Hermes.
    expect(
      decideClaimEngine({
        eligible: true,
        provider: 'claude',
        claimingEngines: ['hermes'],
        connectedRunners: [
          { providers: ['claude'], engines: ['hermes'] },
          { providers: ['codex'], engines: ['digger'] },
        ],
      }),
    ).toBe('hermes');
  });
});

describe('unrunnableEngineCause', () => {
  it('recognizes when a Digger or Hermes fallback runner can run a dispatch, and flags missing engine', () => {
    expect(
      unrunnableEngineCause({
        runners: [],
        provider: 'claude',
        eligible: true,
        hermesProblem: null,
        clientInstalling: false,
      }),
    ).toEqual({ kind: 'no_runner' });

    // Eligible Digger turn is runnable by a Digger-only Claude runner even if Hermes reported broken.
    expect(
      unrunnableEngineCause({
        runners: [{ providers: ['claude'], engines: ['digger'] }],
        provider: 'claude',
        eligible: true,
        hermesProblem: { ready: false, version: null, problem: 'broken', detail: 'bad' },
        clientInstalling: false,
      }),
    ).toBeNull();

    // Eligible Digger turn is runnable by a Hermes-only Claude runner via fallback.
    expect(
      unrunnableEngineCause({
        runners: [{ providers: ['claude'], engines: ['hermes'] }],
        provider: 'claude',
        eligible: true,
        hermesProblem: null,
        clientInstalling: false,
      }),
    ).toBeNull();

    // Non-Digger turn cannot run on a Digger-only runner: reports missing engine.
    expect(
      unrunnableEngineCause({
        runners: [{ providers: ['claude'], engines: ['digger'] }],
        provider: 'claude',
        eligible: false,
        hermesProblem: null,
        clientInstalling: false,
      }),
    ).toEqual({ kind: 'engine', problem: 'missing' });

    // Non-Digger turn with Hermes present but missing codex reports provider cause.
    expect(
      unrunnableEngineCause({
        runners: [{ providers: ['claude'], engines: ['hermes', 'digger'] }],
        provider: 'codex',
        eligible: false,
        hermesProblem: null,
        clientInstalling: false,
      }),
    ).toEqual({ kind: 'provider', provider: 'codex' });

    // Eligible parity codex and local turns are runnable by a Digger-only runner advertising those providers.
    expect(
      unrunnableEngineCause({
        runners: [{ providers: ['codex', 'local'], engines: ['digger'] }],
        provider: 'codex',
        eligible: true,
        hermesProblem: null,
        clientInstalling: false,
      }),
    ).toBeNull();
    expect(
      unrunnableEngineCause({
        runners: [{ providers: ['codex', 'local'], engines: ['digger'] }],
        provider: 'local',
        eligible: true,
        hermesProblem: null,
        clientInstalling: false,
      }),
    ).toBeNull();
    expect(
      unrunnableEngineCause({
        runners: [{ providers: ['claude'], engines: ['digger'] }],
        provider: 'codex',
        eligible: true,
        hermesProblem: null,
        clientInstalling: false,
      }),
    ).toEqual({ kind: 'provider', provider: 'codex' });
  });
});

describe('diggerEligible allowlists', () => {
  it('keeps explicit allowlists strict so unnamed triggers, modes or providers stay on Hermes', () => {
    expect(DIGGER_PARITY_MODES).toEqual(new Set(['reply', 'run', 'answer']));
    expect(DIGGER_PARITY_PROVIDERS).toEqual(new Set(['claude', 'codex', 'local']));
    expect(DIGGER_PARITY_TRIGGERS.size).toBe(
      DIGGER_PILOT_TRIGGERS.size + DIGGER_PARITY_STANDALONE_TRIGGERS.size,
    );

    expect(diggerEligible(baseEligible({ trigger: 'unknown_future_trigger' as DispatchTrigger }))).toBe(
      false,
    );
    expect(diggerEligible(baseEligible({ mode: 'unknown_future_mode' as DispatchMode }))).toBe(false);
    expect(diggerEligible(baseEligible({ provider: 'unknown_provider' as AgentProvider }))).toBe(false);
  });
});
