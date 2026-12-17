/**
 * The made-up Home box keeps to `equipment.review` (Home API 2.37): unknown below 2.37, the owner's alone, refused off
 * the home network, the contract's example list and preview, the checks in the contract's order, a token used once and
 * replaced by a newer preview, expiry, a mismatched or stale confirmation, and a pin that doesn't read back taken back.
 */
import type { EquipmentReviewRequest, HomeCallInput, HomeCallName } from '@whombat/home-api/v2';
import {
  EQUIPMENT_REQUEST,
  EQUIPMENT_REVIEW_EXAMPLES,
  EQUIPMENT_REVIEW_REFUSED,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { createFakeHomeApp } from './fake';
import { createDemoEquipment } from './fakeEquipmentReview';

const OWNER = { person: 'p_owner', role: 'owner' as const, route: 'home_network' as const };
const ASKED = EQUIPMENT_REQUEST as unknown as EquipmentReviewRequest;
const preview = (over: Partial<EquipmentReviewRequest> = {}) => ({
  action: 'preview' as const,
  ...ASKED,
  ...over,
});

function world(start = Date.UTC(2026, 11, 17, 9)) {
  let now = start;
  let changes = 0;
  const box = createDemoEquipment({
    now: () => now,
    changed: () => {
      changes += 1;
    },
  });
  return {
    box,
    later: (ms: number) => {
      now += ms;
    },
    changes: () => changes,
    ask: (
      input: unknown,
      asker: { person: string; role: 'owner' | 'admin'; route: 'home_network' | 'own_link' } = OWNER,
    ) => box.answer(input, asker),
  };
}

function tokenOf(out: unknown): string {
  const o = out as { status: string; confirm?: string };
  if (o.status !== 'preview' || !o.confirm) throw new Error(`no preview: ${JSON.stringify(out)}`);
  return o.confirm;
}

describe('the made-up Home box’s equipment.review', () => {
  it('is unknown below 2.37, the owner’s alone, and refused off the home network', async () => {
    const list = { action: 'list' } as HomeCallInput<'equipment.review'>;
    await expect(
      createFakeHomeApp({ minor: 36, route: 'home_network' }).session.call('equipment.review', list),
    ).rejects.toMatchObject({ code: 'unknown_call' });
    for (const as of ['admin', 'member'] as const)
      await expect(
        createFakeHomeApp({ as, route: 'home_network' }).session.call('equipment.review', list),
      ).rejects.toMatchObject({ code: 'not_allowed' });
    expect(await createFakeHomeApp({ route: 'own_link' }).session.call('equipment.review', list)).toEqual({
      status: 'refused',
      why: 'route',
      revision: 41,
    });
    const owner = createFakeHomeApp({ route: 'home_network' }).session;
    expect(await owner.call('equipment.review', list)).toEqual(EQUIPMENT_REVIEW_EXAMPLES.list.output);
    for (const { call, input } of EQUIPMENT_REVIEW_REFUSED)
      await expect(owner.call(call, input as HomeCallInput<HomeCallName>)).rejects.toMatchObject({
        code: 'invalid_input',
      });
  });

  it('previews exactly what was asked, stores it once, and says so to everyone', async () => {
    const w = world();
    const out = w.ask(preview());
    expect(out).toEqual({
      ...EQUIPMENT_REVIEW_EXAMPLES.preview.output,
      confirm: expect.stringMatching(/^[a-f0-9]{64}$/),
      expires: new Date(Date.UTC(2026, 11, 17, 9, 5)).toISOString(),
    });
    // A preview changes nothing.
    expect(w.box.revision()).toBe(41);
    const narrow = w.ask(preview({ writes: ['charging'] }));
    expect(narrow).toMatchObject({ keptOff: ['current'], writes: [{ word: 'charging' }] });
    const confirm = tokenOf(narrow);
    expect(w.ask({ action: 'confirm', ...ASKED, writes: ['charging'], confirm })).toEqual({
      status: 'saved',
      revision: 42,
      entry: {
        device: 'car-charger',
        status: 'pinned',
        profile: ASKED.profile,
        model: '49187',
        writes: ['charging'],
      },
    });
    expect(w.changes()).toBe(1);
    // Used up: the same confirmation again stores nothing.
    expect(w.ask({ action: 'confirm', ...ASKED, writes: ['charging'], confirm })).toMatchObject({
      status: 'refused',
      why: 'unknown_confirm',
    });
    expect(w.ask({ action: 'list' })).toMatchObject({
      revision: 42,
      devices: [{ status: 'pinned' }, { device: 'car-charger', status: 'pinned' }, { status: 'preserved' }],
    });
  });

  it('refuses a preview in the contract’s order and changes nothing', () => {
    const w = world();
    const refused = (input: unknown) => (w.ask(input) as { why?: string }).why;
    expect(refused(preview({ revision: 40 }))).toBe('stale');
    expect(refused(preview({ device: 'victron-gx', profile: 'victron-gx-ess-standard' }))).toBe(
      'not_missing',
    );
    expect(refused(preview({ device: 'ventilation', profile: 'menerga-eddc4-thermocond' }))).toBe(
      'not_missing',
    );
    expect(refused(preview({ profile: 'victron-evcs-ac22-ns' }))).toBe('unknown_profile');
    expect(refused(preview({ identity: { ...ASKED.identity, model: 'EVCS 32A' } }))).toBe(
      'unsupported_model',
    );
    expect(refused(preview({ identity: { ...ASKED.identity, firmware: null } }))).toBe('identity_required');
    expect(refused(preview({ writes: ['charging', 'mode'] }))).toBe('write_not_offered');
    expect(refused(preview({ identity: { ...ASKED.identity, firmware: '1.9' } }))).toBe(
      'firmware_unsupported',
    );
    w.box.mismatchSource('car-charger');
    expect(refused(preview())).toBe('source_mismatch');
    w.box.mismatchSource('car-charger', false);
    w.box.set('ventilation', null);
    expect(
      refused(preview({ device: 'ventilation', profile: 'menerga-eddc4-thermocond', revision: 42 })),
    ).toBe('unknown_device');
    expect(w.ask({ action: 'list' })).toMatchObject({
      devices: [{ status: 'pinned' }, { status: 'missing' }],
    });
  });

  it('refuses a confirmation that isn’t the open preview, has expired, differs or is stale', () => {
    const w = world();
    const confirm = (token: string, over: Partial<EquipmentReviewRequest> = {}, asker = OWNER) =>
      (w.ask({ action: 'confirm', ...ASKED, ...over, confirm: token }, asker) as { why?: string }).why;
    expect(confirm('ab'.repeat(32))).toBe('unknown_confirm');
    const first = tokenOf(w.ask(preview()));
    // Another person, or the same owner on another device's request, holds no preview with this token.
    expect(confirm(first, {}, { ...OWNER, person: 'p_other' })).toBe('unknown_confirm');
    expect(confirm(first, { writes: ['current'] })).toBe('mismatch');
    // A newer preview replaces the earlier token.
    const second = tokenOf(w.ask(preview()));
    expect(confirm(first)).toBe('unknown_confirm');
    w.later(300_000);
    expect(confirm(second)).toBe('expired');
    const third = tokenOf(w.ask(preview()));
    w.box.bump();
    expect(confirm(third)).toBe('stale');
    expect(w.changes()).toBe(0);
    expect(w.ask({ action: 'list' })).toMatchObject({ devices: [{}, { status: 'missing' }, {}] });
  });

  it('takes back a pin that doesn’t read back, with its token used up', () => {
    const w = world();
    const token = tokenOf(w.ask(preview()));
    w.box.failNextVerify();
    expect(w.ask({ action: 'confirm', ...ASKED, confirm: token })).toEqual({
      status: 'refused',
      why: 'verify_failed',
      revision: 41,
    });
    expect(w.ask({ action: 'confirm', ...ASKED, confirm: token })).toMatchObject({ why: 'unknown_confirm' });
    expect(w.ask({ action: 'list' })).toMatchObject({
      revision: 41,
      devices: [{}, { status: 'missing' }, {}],
    });
    expect(w.changes()).toBe(0);
  });

  it('asks the serial and firmware only where the profile needs them, and says none plainly', () => {
    const w = world();
    w.box.set('ventilation', { status: 'missing' });
    const out = w.ask({
      action: 'preview',
      device: 'ventilation',
      revision: 42,
      profile: 'menerga-eddc4-thermocond',
      identity: { model: 'E-DDC4.0', serial: null, firmware: null },
      writes: [],
    });
    expect(out).toMatchObject({ status: 'refused', why: 'write_not_offered' });
    expect(
      w.ask({
        action: 'preview',
        device: 'ventilation',
        revision: 42,
        profile: 'menerga-eddc4-thermocond',
        identity: { model: 'E-DDC4.0', serial: null, firmware: null },
        writes: ['target'],
      }),
    ).toMatchObject({
      status: 'preview',
      identity: { model: 'E-DDC4.0', serial: null, firmware: null },
      writes: [{ word: 'target' }],
      keptOff: [],
    });
    // A short serial shows only its length.
    expect(
      w.ask({
        action: 'preview',
        device: 'ventilation',
        revision: 42,
        profile: 'menerga-eddc4-thermocond',
        identity: { model: 'Menerga', serial: 'AB12', firmware: '03.07.01' },
        writes: ['target'],
      }),
    ).toMatchObject({ identity: { serial: { tail: null, length: 4 } }, writes: [{ word: 'target' }] });
  });
});
