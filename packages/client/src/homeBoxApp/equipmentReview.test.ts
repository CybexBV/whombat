/**
 * The equipment review's words and rules (Home API 2.37): who is offered it by role, route and version; each status in
 * words with what happens next; a form that defaults nothing and compares the model exactly; the preview with the
 * serial masked and every bound, readback and kept-off write; the parts to tick; a confirmation made only from a
 * preview that answers what was asked and still holds; and every refusal in English and Dutch.
 */
import {
  EQUIPMENT_REVIEW_REFUSALS,
  type EquipmentEntry,
  type EquipmentReviewPreview,
  type EquipmentReviewRequest,
} from '@whombat/home-api/v2';
import { EQUIPMENT_REQUEST, EQUIPMENT_REVIEW_EXAMPLES } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import {
  homeEquipmentBoundsText,
  homeEquipmentCheckKeys,
  homeEquipmentChoose,
  homeEquipmentConfirmInput,
  homeEquipmentEntryView,
  homeEquipmentErrorText,
  homeEquipmentForm,
  homeEquipmentFormCheck,
  homeEquipmentPreviewAnswers,
  homeEquipmentPreviewView,
  homeEquipmentRefusalText,
  homeEquipmentReviewAccess,
  homeEquipmentReviewWords,
} from './equipmentReview';

const EN = homeEquipmentReviewWords('en');
const NL = homeEquipmentReviewWords('nl');
const LIST = EQUIPMENT_REVIEW_EXAMPLES.list.output;
const CHARGER = LIST.devices[1] as unknown as Extract<EquipmentEntry, { status: 'missing' }>;
const PREVIEW = EQUIPMENT_REVIEW_EXAMPLES.preview.output as unknown as EquipmentReviewPreview;
const NARROW = EQUIPMENT_REVIEW_EXAMPLES.narrow.output as unknown as EquipmentReviewPreview;
const ASKED = EQUIPMENT_REQUEST as unknown as EquipmentReviewRequest;
const V36 = { major: 2, minor: 36 };
const V37 = { major: 2, minor: 37 };

describe('who is offered the review', () => {
  it('only the owner on the home network, from 2.37', () => {
    const owner = { role: 'owner' as const, route: 'home_network' as const, connected: true };
    expect(homeEquipmentReviewAccess(V37, owner)).toEqual({ view: 'shown', connected: true });
    expect(homeEquipmentReviewAccess(V37, { ...owner, connected: false })).toEqual({
      view: 'shown',
      connected: false,
    });
    expect(homeEquipmentReviewAccess(V36, owner)).toEqual({ view: 'older' });
    expect(homeEquipmentReviewAccess(null, owner)).toEqual({ view: 'older' });
    expect(homeEquipmentReviewAccess({ major: 3, minor: 0 }, owner)).toEqual({ view: 'older' });
    for (const role of ['admin', 'member', null] as const)
      expect(homeEquipmentReviewAccess(V37, { ...owner, role })).toEqual({ view: 'hidden', why: 'owner' });
    for (const route of ['own_link', 'whombat', null] as const)
      expect(homeEquipmentReviewAccess(V37, { ...owner, route })).toEqual({ view: 'hidden', why: 'route' });
  });
});

describe('where each device stands', () => {
  it('says what each status means and what happens next', () => {
    const pinned = homeEquipmentEntryView(LIST.devices[0] as unknown as EquipmentEntry, { locale: 'en' });
    expect(pinned).toMatchObject({ status: 'pinned', tone: 'ok', reviewable: false, chip: EN.status.pinned });
    expect(pinned.lines.join(' ')).toContain('MultiPlus-II 48/3000/35-32');
    expect(pinned.lines.join(' ')).toContain(EN.writeNames.minSoc);
    const missing = homeEquipmentEntryView(CHARGER, { locale: 'en' });
    expect(missing).toMatchObject({ name: EN.devices.carCharger, tone: 'warn', reviewable: true });
    for (const why of ['pin_invalid', 'pin_stale', 'source_mismatch'] as const) {
      const v = homeEquipmentEntryView({ device: 'victron-gx', status: 'invalid', why }, { locale: 'nl' });
      expect(v).toMatchObject({
        reviewable: false,
        help: NL.line.invalidHelp,
        lines: [NL.line.invalid[why]],
      });
    }
    expect(homeEquipmentEntryView({ device: 'ventilation', status: 'preserved' })).toMatchObject({
      reviewable: false,
      tone: 'plain',
    });
    expect(homeEquipmentEntryView({ device: 'ventilation', status: 'read_only' }).reviewable).toBe(false);
    expect(
      homeEquipmentEntryView({
        device: 'victron-gx',
        status: 'pinned',
        profile: 'p-new',
        model: 'X',
        writes: [],
      }).lines,
    ).toEqual([expect.stringContaining('p-new'), EN.line.pinnedNone]);
  });
});

describe('the owner’s form', () => {
  const filled = () => {
    let f = homeEquipmentChoose(homeEquipmentForm('car-charger'), 'victron-evcs-32a-v2');
    f = { ...f, model: '49187', serial: 'HQ2231XYZ7Q', firmware: '1.27' };
    return { ...f, writes: { charging: 'allow' as const, current: 'allow' as const } };
  };

  it('starts empty and asks for every decision', () => {
    const check = homeEquipmentFormCheck(homeEquipmentForm('car-charger'), CHARGER, 41);
    expect(check.request).toBeNull();
    expect(Object.keys(check.issues).sort()).toEqual(['firmware', 'model', 'profile', 'serial']);
    const chosen = homeEquipmentFormCheck(
      homeEquipmentChoose(homeEquipmentForm('car-charger'), 'victron-evcs-32a-v2'),
      CHARGER,
      41,
    );
    expect(chosen.undecided).toEqual(['charging', 'current']);
    expect(chosen.issues.writes).toBe(EN.form.issues.writes(2, { count: 2 }));
    expect(chosen.needs).toEqual({ model: true, serial: true, firmware: true });
  });

  it('makes exactly the request asked, writes as decided', () => {
    expect(homeEquipmentFormCheck(filled(), CHARGER, 41).request).toEqual(ASKED);
    const narrow = homeEquipmentFormCheck(
      { ...filled(), writes: { charging: 'allow', current: 'off' } },
      CHARGER,
      41,
    );
    expect(narrow.request?.writes).toEqual(['charging']);
    const none = homeEquipmentFormCheck(
      { ...filled(), writes: { charging: 'off', current: 'off' } },
      CHARGER,
      41,
    );
    expect(none.request).toBeNull();
    expect(none.issues.writes).toBe(EN.form.issues.allowOne);
  });

  it('compares the model exactly and trims nothing', () => {
    for (const model of [' 49187', '49187 ', 'EVCS 32A'])
      expect(homeEquipmentFormCheck({ ...filled(), model }, CHARGER, 41)).toMatchObject({
        request: null,
        issues: { model: expect.any(String) },
      });
    expect(homeEquipmentFormCheck({ ...filled(), model: 'EVCS 32A' }, CHARGER, 41).issues.model).toBe(
      EN.form.issues.modelNotTaken,
    );
    expect(homeEquipmentFormCheck({ ...filled(), serial: 'HQ 22' }, CHARGER, 41).issues.serial).toBe(
      EN.form.issues.serialFormat,
    );
  });

  it('never lets a needed part be none, and asks a plain none for the rest', () => {
    expect(
      homeEquipmentFormCheck({ ...filled(), serial: '', serialNone: true }, CHARGER, 41).issues.serial,
    ).toBe(EN.form.issues.valueRequired);
    const menerga = {
      device: 'ventilation' as const,
      status: 'missing' as const,
      choices: [
        {
          profile: 'menerga-eddc4-thermocond',
          models: ['E-DDC4.0'],
          identity: ['model' as const],
          writes: ['target'],
        },
      ],
    };
    let f = homeEquipmentChoose(homeEquipmentForm('ventilation'), 'menerga-eddc4-thermocond');
    f = { ...f, model: 'E-DDC4.0', writes: { target: 'allow' } };
    expect(homeEquipmentFormCheck(f, menerga, 7).issues).toEqual({
      serial: EN.form.issues.valueEmpty,
      firmware: EN.form.issues.valueEmpty,
    });
    expect(
      homeEquipmentFormCheck({ ...f, serialNone: true, firmwareNone: true }, menerga, 7).request,
    ).toEqual({
      device: 'ventilation',
      revision: 7,
      profile: 'menerga-eddc4-thermocond',
      identity: { model: 'E-DDC4.0', serial: null, firmware: null },
      writes: ['target'],
    });
  });

  it('decides the writes again when another profile is chosen', () => {
    const f = homeEquipmentChoose(filled(), 'victron-evcs-16a-limited');
    expect(f.writes).toEqual({});
    expect(f.model).toBe('49187');
    expect(homeEquipmentChoose(f, 'victron-evcs-16a-limited')).toBe(f);
  });
});

describe('the preview', () => {
  it('shows the serial masked, every bound and readback, and what stays off', () => {
    const v = homeEquipmentPreviewView(NARROW, { locale: 'en', timeZone: 'Europe/Amsterdam' });
    expect(v.identity).toEqual([
      { key: 'model', label: EN.preview.model, value: '49187' },
      {
        key: 'serial',
        label: EN.preview.serial,
        value: EN.preview.serialTail.replace('{tail}', '7Q').replace('{length}', '11'),
      },
      { key: 'firmware', label: EN.preview.firmware, value: '1.27' },
    ]);
    expect(JSON.stringify(v)).not.toContain('HQ2231XYZ7Q');
    expect(v.writes).toEqual([
      expect.objectContaining({ word: 'charging', bounds: EN.preview.bounds.boolean, independent: true }),
    ]);
    expect(v.keptOff).toEqual([{ word: 'current', label: 'Charging current' }]);
    expect(v.holds).toContain('10:06');
    expect(
      homeEquipmentPreviewView({ ...NARROW, writes: [], keptOff: ['charging', 'current'] }).noWrites,
    ).toBe(EN.preview.noWrites);
    const short = homeEquipmentPreviewView({
      ...NARROW,
      identity: { model: 'X', serial: { tail: null, length: 5 }, firmware: null },
    });
    expect(short.identity.slice(1).map((r) => r.value)).toEqual(['5 characters', EN.preview.none]);
  });

  it('says bounds in the reader’s language with a real minus sign', () => {
    const fill = (t: string, v: Record<string, string>) =>
      t.replace(/\{(\w+)\}/g, (_, k: string) => v[k] ?? '');
    expect(
      homeEquipmentBoundsText({ kind: 'number', min: 6, max: 32, step: 1, unit: 'A' }, { locale: 'en' }),
    ).toBe(fill(EN.preview.bounds.numberStep, { min: '6', max: '32', unit: 'A', step: '1' }));
    expect(
      homeEquipmentBoundsText({ kind: 'number', min: 15, max: 26, step: 0.5, unit: '°C' }, { locale: 'nl' }),
    ).toBe(fill(NL.preview.bounds.numberStep, { min: '15', max: '26', unit: '°C', step: '0,5' }));
    expect(homeEquipmentBoundsText({ kind: 'number', min: -3000, max: 3000, step: null, unit: 'W' })).toBe(
      fill(EN.preview.bounds.number, { min: '−3000', max: '3000', unit: 'W' }),
    );
    const modes = homeEquipmentBoundsText({ kind: 'enum', allowed: ['charger_only', 'off', 'new_mode'] });
    for (const said of [EN.states.chargerOnly, EN.states.off, 'new_mode']) expect(modes).toContain(said);
  });

  it('asks the owner to tick each allowed write, what stays off, or that only the safe stop works', () => {
    expect(homeEquipmentCheckKeys(PREVIEW)).toEqual(['write:charging', 'write:current']);
    expect(homeEquipmentCheckKeys(NARROW)).toEqual(['write:charging', 'kept-off']);
    expect(homeEquipmentCheckKeys({ ...NARROW, writes: [], keptOff: ['charging', 'current'] })).toEqual([
      'kept-off',
      'no-writes',
    ]);
  });

  it('makes a confirmation only from a preview that answers what was asked and still holds', () => {
    const before = Date.parse(PREVIEW.expires) - 1000;
    expect(homeEquipmentConfirmInput(ASKED, PREVIEW, before)).toEqual({
      action: 'confirm',
      ...ASKED,
      confirm: PREVIEW.confirm,
    });
    expect(homeEquipmentConfirmInput(ASKED, PREVIEW, Date.parse(PREVIEW.expires))).toBeNull();
    expect(homeEquipmentConfirmInput(ASKED, NARROW, before)).toBeNull();
    expect(homeEquipmentConfirmInput({ ...ASKED, revision: 40 }, PREVIEW, before)).toBeNull();
    expect(
      homeEquipmentConfirmInput(
        { ...ASKED, identity: { ...ASKED.identity, serial: 'HQ2231XYZ8Q' } },
        PREVIEW,
        before,
      ),
    ).toBeNull();
    expect(homeEquipmentPreviewAnswers(ASKED, PREVIEW)).toBe(true);
    expect(homeEquipmentPreviewAnswers(ASKED, NARROW)).toBe(false);
  });
});

describe('refusals and errors', () => {
  it('every refusal says what to do next, in English and Dutch', () => {
    for (const why of EQUIPMENT_REVIEW_REFUSALS) {
      const en = homeEquipmentRefusalText(why, { locale: 'en' });
      const nl = homeEquipmentRefusalText(why, { locale: 'nl' });
      expect(en.length).toBeGreaterThan(20);
      expect(nl).not.toBe(en);
    }
  });

  it('a Home box that doesn’t know the call says it doesn’t review equipment yet', () => {
    expect(
      homeEquipmentErrorText(new HomeBoxV2Error({ code: 'unknown_call', call: 'equipment.review' })),
    ).toBe(EN.older);
    expect(
      homeEquipmentErrorText(new HomeBoxV2Error({ code: 'not_allowed', need: 'owner' }), { locale: 'nl' }),
    ).toBe(NL.notOwner);
  });
});
