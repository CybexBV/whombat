/**
 * Unit tests for the Digger pilot claim rule, boundary checks, runner engine selection and unrunnable logic.
 */
import type { AgentProvider, DispatchMode, DispatchTrigger } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  claudeAuthModeAllowedForDigger,
  DIGGER_PARITY_MODES,
  DIGGER_PARITY_PROVIDERS,
  DIGGER_PARITY_STANDALONE_TRIGGERS,
  DIGGER_PARITY_TRIGGERS,
  DIGGER_PILOT_TRIGGERS,
  type DiggerEligibilityInput,
  decideClaimEngine,
  diggerEligible,
  isParityStandaloneTurn,
  runnerEnginesOf,
  unrunnableEngineCause,
} from './engine-claim';

function baseEligible(overrides: Partial<DiggerEligibilityInput> = {}): DiggerEligibilityInput {
  return {
    diggerNewChats: true,
    threadEngine: 'digger',
    mode: 'reply',
    trigger: 'dm',
    runId: null,
    search: null,
    scheduleId: null,
    capped: false,
    provider: 'claude',
    onBehalfOfAccountId: 'acc_owner',
    askedById: null,
    conversationRoom: 'chat',
    conversationDmPersonId: 'prn_owner',
    ownerPrincipalId: 'prn_owner',
    ownerAccountId: 'acc_owner',
    claudeRouteAllowed: true,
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

describe('claudeAuthModeAllowedForDigger', () => {
  it('allows Claude subscription modes and unknown/scripted mode, and rejects API key or cloud modes', () => {
    expect(claudeAuthModeAllowedForDigger(undefined)).toBe(true);
    expect(claudeAuthModeAllowedForDigger(null)).toBe(true);
    expect(claudeAuthModeAllowedForDigger('subscription_cli')).toBe(true);
    expect(claudeAuthModeAllowedForDigger('subscription_sdk')).toBe(true);
    expect(claudeAuthModeAllowedForDigger('api_key')).toBe(false);
    expect(claudeAuthModeAllowedForDigger('cloud')).toBe(false);
  });
});

describe('diggerEligible (pilot boundary)', () => {
  it('allows the owner’s own private Chat reply turns on Claude while the setting is on', () => {
    expect(diggerEligible(baseEligible())).toBe(true);
    expect(diggerEligible(baseEligible({ askedById: 'prn_owner' }))).toBe(true);
    for (const trigger of DIGGER_PILOT_TRIGGERS) {
      expect(diggerEligible(baseEligible({ trigger })), trigger).toBe(true);
    }
  });

  it('rejects every excluded kind, route, room, setting and actor', () => {
    expect(diggerEligible(baseEligible({ diggerNewChats: false }))).toBe(false);
    expect(diggerEligible(baseEligible({ threadEngine: 'hermes' }))).toBe(false);
    expect(diggerEligible(baseEligible({ mode: 'run' }))).toBe(false);
    expect(diggerEligible(baseEligible({ mode: 'answer' }))).toBe(false);
    expect(diggerEligible(baseEligible({ runId: 'run_1' }))).toBe(false);
    expect(diggerEligible(baseEligible({ search: { query: 'x' } }))).toBe(false);
    expect(diggerEligible(baseEligible({ scheduleId: 'sch_1' }))).toBe(false);
    expect(diggerEligible(baseEligible({ capped: true }))).toBe(false);
    expect(diggerEligible(baseEligible({ provider: 'codex' }))).toBe(false);
    expect(diggerEligible(baseEligible({ provider: 'local' }))).toBe(false);
    expect(diggerEligible(baseEligible({ claudeRouteAllowed: false }))).toBe(false);
    expect(diggerEligible(baseEligible({ onBehalfOfAccountId: null }))).toBe(false);
    expect(diggerEligible(baseEligible({ onBehalfOfAccountId: 'acc_member' }))).toBe(false);
    expect(diggerEligible(baseEligible({ askedById: 'prn_member' }))).toBe(false);
    expect(diggerEligible(baseEligible({ conversationRoom: 'feedback' }))).toBe(false);
    expect(diggerEligible(baseEligible({ conversationRoom: null }))).toBe(false);
    expect(diggerEligible(baseEligible({ conversationDmPersonId: 'prn_member' }))).toBe(false);

    const excludedTriggers: DispatchTrigger[] = [
      'automation',
      'feedback',
      'ahead',
      'update_note',
      'schedule',
      'run_control',
      'search',
      'look',
    ];
    for (const trigger of excludedTriggers) {
      expect(diggerEligible(baseEligible({ trigger })), trigger).toBe(false);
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

describe('diggerEligible (parity boundary under diggerAllTurns)', () => {
  it('allows new threads of every kind and all providers/routes while diggerAllTurns is on (even with diggerNewChats off)', () => {
    for (const provider of DIGGER_PARITY_PROVIDERS) {
      for (const trigger of DIGGER_PILOT_TRIGGERS) {
        expect(
          diggerEligible(
            baseEligible({
              diggerNewChats: false,
              diggerAllTurns: true,
              threadEngine: 'digger',
              provider,
              trigger,
              claudeRouteAllowed: false,
              capped: true,
              askedById: 'prn_member',
              conversationRoom: null,
              conversationDmPersonId: null,
            }),
          ),
          `${provider}:${trigger}`,
        ).toBe(true);
      }
    }
  });

  it('keeps existing Hermes conversational threads on Hermes even when diggerAllTurns is on', () => {
    for (const trigger of DIGGER_PILOT_TRIGGERS) {
      expect(
        diggerEligible(
          baseEligible({
            diggerNewChats: false,
            diggerAllTurns: true,
            threadEngine: 'hermes',
            mode: 'reply',
            trigger,
            runId: null,
            search: null,
            scheduleId: null,
          }),
        ),
        trigger,
      ).toBe(false);
    }
  });

  it('runs standalone parity kinds (runs, automations, schedules, Feedback, Looks ahead, update notes, search, Looks) regardless of thread engine', () => {
    for (const trigger of DIGGER_PARITY_STANDALONE_TRIGGERS) {
      expect(
        isParityStandaloneTurn({
          mode: 'reply',
          trigger,
          runId: null,
          search: null,
          scheduleId: null,
        }),
        trigger,
      ).toBe(true);
      expect(
        diggerEligible(
          baseEligible({
            diggerNewChats: false,
            diggerAllTurns: true,
            threadEngine: 'hermes',
            trigger,
            onBehalfOfAccountId: null,
            conversationRoom: null,
            conversationDmPersonId: null,
          }),
        ),
        trigger,
      ).toBe(true);
    }

    // Run turns (including dm/mention answering a waiting run), search answers, and schedules.
    expect(
      diggerEligible(
        baseEligible({
          diggerNewChats: false,
          diggerAllTurns: true,
          threadEngine: 'hermes',
          mode: 'run',
          trigger: 'dm',
          runId: 'run_1',
          provider: 'codex',
        }),
      ),
    ).toBe(true);
    expect(
      diggerEligible(
        baseEligible({
          diggerNewChats: false,
          diggerAllTurns: true,
          threadEngine: 'hermes',
          mode: 'answer',
          trigger: 'search',
          search: { query: 'invoices' },
          provider: 'local',
        }),
      ),
    ).toBe(true);
    expect(
      diggerEligible(
        baseEligible({
          diggerNewChats: false,
          diggerAllTurns: true,
          threadEngine: 'hermes',
          mode: 'reply',
          trigger: 'schedule',
          scheduleId: 'sch_1',
          provider: 'claude',
        }),
      ),
    ).toBe(true);
  });

  it('keeps explicit allowlists strict so unnamed triggers, modes or providers stay on Hermes', () => {
    expect(DIGGER_PARITY_MODES).toEqual(new Set(['reply', 'run', 'answer']));
    expect(DIGGER_PARITY_PROVIDERS).toEqual(new Set(['claude', 'codex', 'local']));
    expect(DIGGER_PARITY_TRIGGERS.size).toBe(
      DIGGER_PILOT_TRIGGERS.size + DIGGER_PARITY_STANDALONE_TRIGGERS.size,
    );

    expect(
      diggerEligible(
        baseEligible({
          diggerAllTurns: true,
          trigger: 'unknown_future_trigger' as DispatchTrigger,
        }),
      ),
    ).toBe(false);
    expect(
      diggerEligible(
        baseEligible({
          diggerAllTurns: true,
          mode: 'unknown_future_mode' as DispatchMode,
        }),
      ),
    ).toBe(false);
    expect(
      diggerEligible(
        baseEligible({
          diggerAllTurns: true,
          provider: 'unknown_provider' as AgentProvider,
        }),
      ),
    ).toBe(false);
  });
});
