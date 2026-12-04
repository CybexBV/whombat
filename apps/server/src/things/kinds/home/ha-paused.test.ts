/**
 * Home Assistant's kind while paused in House: the page says Paused and reads nothing, the health pass reads nothing,
 * and a button is refused instead of reaching Home Assistant; resumed, everything is the kind's own again.
 */
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../lib/errors';
import type { Services } from '../../../services';
import type { KindAction, KindActionCtx, KindModule } from '../registry';
import type { KindCtx, KindView } from '../types';
import { HA_PAUSED_BADGE, pausedInHouseAware } from './ha-paused';

/** A database that answers House's “is it paused” read, and nothing else. */
function servicesPaused(paused: boolean): Services {
  const rows = paused ? [{ id: 'hsr_ha' }] : [];
  const chain = { from: () => chain, where: () => chain, limit: async () => rows };
  return { db: { select: () => chain } } as unknown as Services;
}

const row = { id: 'con_ha', catalogId: 'homeassistant' } as KindActionCtx['row'];
const ownView = { verdict: 'All good' } as unknown as KindView;

function kind() {
  const restart = vi.fn<KindAction>(async () => ({ message: 'Restarting', title: 'Restart' }));
  const page = vi.fn(async () => ownView);
  const seen = vi.fn(async () => ({
    glance: { status: 'ok' as const, line: 'Answering', facts: [] },
    points: {},
    notices: [],
  }));
  const mod = { page, seen, actions: { restart } } as unknown as KindModule;
  return { mod, restart, page, seen };
}

describe('Home Assistant paused in House', () => {
  it('says Paused, asks Home Assistant nothing, and refuses its buttons', async () => {
    const { mod, restart, page, seen } = kind();
    const wrapped = pausedInHouseAware(mod);
    const services = servicesPaused(true);

    const view = await wrapped.page({ services, row } as unknown as KindCtx);
    expect(view.status?.badge).toBe(HA_PAUSED_BADGE);
    expect(page).not.toHaveBeenCalled();
    await wrapped.seen?.(services, row, new Date(), 'UTC');
    expect(seen).not.toHaveBeenCalled();

    const refused = await wrapped.actions
      ?.restart?.({ services, row, now: new Date(), timeZone: 'UTC' }, {})
      .catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(ApiError);
    expect((refused as ApiError).code).toBe('conflict');
    expect(restart).not.toHaveBeenCalled();
  });

  it('is the kind’s own once resumed', async () => {
    const { mod, restart } = kind();
    const wrapped = pausedInHouseAware(mod);
    const services = servicesPaused(false);

    expect(await wrapped.page({ services, row } as unknown as KindCtx)).toBe(ownView);
    await wrapped.actions?.restart?.({ services, row, now: new Date(), timeZone: 'UTC' }, {});
    expect(restart).toHaveBeenCalledOnce();
  });
});
