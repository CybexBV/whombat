/**
 * Home Assistant's kind while the owner has it paused in House: its page, health read and buttons don't ask Home
 * Assistant anything. The page says “Paused” in plain words, every button is refused with the reason, and nothing
 * falls back to calling Home Assistant directly.
 */
import { haConnectionPaused } from '../../../house/ha-paused';
import { conflict } from '../../../lib/errors';
import type { KindAction, KindModule, KindSeen } from '../registry';
import type { KindView } from '../types';

export const HA_PAUSED_BADGE = 'Paused';
export const HA_PAUSED_VERDICT = 'Paused in House. Whombat doesn’t use Home Assistant until you resume it.';
const PAUSED_REFUSAL = 'Home Assistant is paused in House. Resume it there to use it again.';

function pausedView(): KindView {
  return {
    notices: [],
    panels: [],
    tabs: [],
    facts: [[{ text: 'Paused in House' }]],
    status: { status: 'unknown', badge: HA_PAUSED_BADGE },
    actions: [],
    readAt: null,
    suggestions: [],
    verdict: HA_PAUSED_VERDICT,
  };
}

function pausedSeen(): KindSeen {
  return { glance: { status: 'unknown', line: 'Paused in House', facts: [] }, points: {}, notices: [] };
}

/** The kind as it is, except while its connection is paused in House. */
export function pausedInHouseAware(kind: KindModule): KindModule {
  const guard =
    (action: KindAction): KindAction =>
    async (ctx, input) => {
      if (await haConnectionPaused(ctx.services.db, ctx.row.id)) throw conflict(PAUSED_REFUSAL);
      return action(ctx, input);
    };
  const { prefetch, seen } = kind;
  return {
    ...kind,
    page: async (ctx) =>
      (await haConnectionPaused(ctx.services.db, ctx.row.id)) ? pausedView() : kind.page(ctx),
    ...(prefetch
      ? {
          prefetch: async (services, row, now, timeZone) =>
            (await haConnectionPaused(services.db, row.id)) ? null : prefetch(services, row, now, timeZone),
        }
      : {}),
    ...(seen
      ? {
          seen: async (services, row, now, timeZone, quiet) =>
            (await haConnectionPaused(services.db, row.id))
              ? pausedSeen()
              : seen(services, row, now, timeZone, quiet),
        }
      : {}),
    ...(kind.actions
      ? { actions: Object.fromEntries(Object.entries(kind.actions).map(([k, a]) => [k, guard(a)])) }
      : {}),
  };
}
