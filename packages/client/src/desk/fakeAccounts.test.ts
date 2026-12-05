/** The fake world's accounts (3.7, DK-159): each widget's view is one the contract takes. */
import { DeskWidgetView } from '@whombat/core/domain';
import { describe, expect, it } from 'vitest';
import { FAKE_ACCOUNT_GROUPS } from './fakeAccounts';
import { fakeViews } from './fakeScreens';
import { defaultFakeDeskWorld } from './fakeWorld';

describe('the fake world’s accounts', () => {
  it('draws every account widget it offers', () => {
    const specs = FAKE_ACCOUNT_GROUPS.flatMap((g) =>
      g.items.map((i, n) => ({ id: `w_${g.key.slice(8)}_${n}`, type: i.type, ref: i.ref, opts: i.opts })),
    );
    const views = fakeViews(defaultFakeDeskWorld(), specs);
    expect(views).toHaveLength(specs.length);
    for (const v of views) {
      expect(DeskWidgetView.safeParse(v).success, v.id).toBe(true);
      expect(v.problem, v.id).toBeUndefined();
    }
  });
});
