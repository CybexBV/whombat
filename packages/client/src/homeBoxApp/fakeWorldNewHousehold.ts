/**
 * The household reads of Home API 2.13 (`targets` across the house, `plans`, `rules.decisions` and
 * `energy.diagnostics`) on the fake world's home nobody has set up yet. Such a home has no goals or plans, no routine
 * that decided anything, nothing Home runs as a target and no meter, so it says exactly that. Without these answers the
 * box would speak 2.13 and still refuse the calls, and the new home's Home, Routines, Energy and Activity tabs would
 * say Home didn't reply.
 *
 * Every answer comes from the new home's own empty state, never from Linden Lane's made-up household
 * (`fakeHousehold.ts`). A home with devices from the start isn't answered here. Its rooms keep today's pages because
 * `targets` for one room is left to the rest of the box.
 */
import type {
  EnergyDiagnostics,
  HomeRole,
  PlansPage,
  RuleDecisions,
  TargetPermissions,
  TargetsPage,
} from '@whombat/home-api/v2';

/** How long a house read stays current: the apps read it again before then, as they do the room pilot's. */
const HOUSE_READ_MS = 15_000;

/** Home's permissions for this person's session, from their role alone. No room of a new home runs Home's pilot. */
function permissions(role: HomeRole): TargetPermissions {
  return {
    configure: role !== 'member',
    diagnose: role !== 'member',
    manageAccess: role === 'owner',
    pauseHome: role === 'owner',
    shareSelf: true,
    policy: 'existing',
  };
}

/**
 * The new home's answer to a household read, or null for any other call (and for one room's `targets`). Role checks
 * have already run: the box refuses a member `energy.diagnostics` before it asks here.
 */
export function newHomeHouseholdAnswer(
  call: string,
  input: Record<string, unknown>,
  who: { role: HomeRole },
  now: Date,
): { ok: true; output: unknown } | null {
  switch (call) {
    case 'targets': {
      if (input.room !== undefined) return null;
      const output: TargetsPage = {
        privacy: 'personal',
        permissions: permissions(who.role),
        at: now.toISOString(),
        expires: new Date(now.getTime() + HOUSE_READ_MS).toISOString(),
        targets: [],
        next: null,
      };
      return { ok: true, output };
    }
    case 'plans':
      return { ok: true, output: { goals: [], plans: [], next: null } satisfies PlansPage };
    case 'rules.decisions':
      return { ok: true, output: { decisions: [], next: null } satisfies RuleDecisions };
    case 'energy.diagnostics': {
      const output: EnergyDiagnostics = {
        meters: [],
        homeAssistant: 'disconnected',
        billingTariff: null,
        homeLoad: { source: 'none', values: [], state: 'missing' },
        controller: null,
      };
      return { ok: true, output };
    }
    default:
      return null;
  }
}
