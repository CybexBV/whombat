import { describe, expect, it } from 'vitest';
import { readCall } from '../src/v2/envelope.js';
import { HOME_ONLINE_SIGN_IN_MINOR } from '../src/v2/online-sign-in.js';
import { HOME_API } from '../src/v2/version.js';
import { BEDS_FLOW_ZONE, BEDS_ZONE, WELL_SUPPLY } from '../src/v2/workflows-examples.js';
import { WorkflowsSetupInput, WorkflowsSetupOutput } from '../src/v2/workflows-setup.js';
import { WaterSetupItem, WaterZone } from '../src/v2/workflows-water.js';
import {
  HOME_WATER_FLOW_MINOR,
  WATER_ZONE_MEASURES,
  waterFlowAnswerRefusal,
  waterFlowInputAt,
  waterFlowSetupRefusal,
  waterFlowSpoken,
  waterItemsUseFlow,
  waterItemUsesFlow,
  waterZoneMeasures,
} from '../src/v2/workflows-water-flow.js';

const AT = HOME_WATER_FLOW_MINOR;
const BEFORE = AT - 1;
const BOX = { major: 2, minor: AT } as const;
const json = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const flowPut = {
  kind: 'water',
  action: 'put',
  draft: 4,
  put: { section: 'zone', item: BEDS_FLOW_ZONE },
} as const;
const UPDATE = { code: 'unsupported_version', homeBox: BOX, whoMustUpdate: 'whombat' } as const;

describe('Home API 2.42: a water zone measured by a flow switch', () => {
  it('is minor 42, after the online sign-in', () => {
    expect(HOME_WATER_FLOW_MINOR).toBe(42);
    expect(HOME_WATER_FLOW_MINOR).toBeGreaterThan(HOME_ONLINE_SIGN_IN_MINOR);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_WATER_FLOW_MINOR);
    expect(waterFlowSpoken(AT)).toBe(true);
    expect(waterFlowSpoken(BEFORE)).toBe(false);
    expect(waterFlowSpoken(Number.NaN)).toBe(false);
  });

  it('takes a zone measured by flow there and back, and a position as before, without the word', () => {
    const flow = WaterSetupItem.parse(json({ section: 'zone', item: BEDS_FLOW_ZONE }));
    expect(json(flow)).toEqual({ section: 'zone', item: BEDS_FLOW_ZONE });
    expect(waterZoneMeasures(flow.item)).toBe('flow');
    // A zone that never names it reads exactly as before, so its digest stays.
    const position = WaterSetupItem.parse(json({ section: 'zone', item: BEDS_ZONE }));
    expect(JSON.stringify(position)).toBe(JSON.stringify({ section: 'zone', item: BEDS_ZONE }));
    expect(waterZoneMeasures(position.item)).toBe('position');
    expect(waterZoneMeasures({ ...BEDS_ZONE, feedback: null })).toBeNull();
    expect(WATER_ZONE_MEASURES).toEqual(['position', 'flow']);
  });

  it('has one way to say a position, and keeps the flow switch apart from the valve it watches', () => {
    for (const measures of ['position', 'pressure', 'FLOW', '', null, true])
      expect(
        WaterZone.safeParse({ ...BEDS_ZONE, feedback: { ...BEDS_ZONE.feedback, measures } }).success,
        String(measures),
      ).toBe(false);
    expect(
      WaterZone.safeParse({
        ...BEDS_FLOW_ZONE,
        feedback: { ...BEDS_FLOW_ZONE.feedback, valueId: BEDS_FLOW_ZONE.output.valueId },
      }).success,
    ).toBe(false);
    // Nothing else of a supply or the zone can carry the word.
    expect(
      WaterSetupItem.safeParse({ section: 'supply', item: { ...WELL_SUPPLY, measures: 'flow' } }).success,
    ).toBe(false);
    expect(WaterZone.safeParse({ ...BEDS_ZONE, measures: 'flow' }).success).toBe(false);
  });

  it('takes it in a put and a page of the draft at 2.42', () => {
    expect(readCall('home_box', 'workflows.setup', flowPut, AT, AT)).toMatchObject({ ok: true });
    expect(
      WorkflowsSetupOutput.safeParse({
        status: 'items',
        kind: 'water',
        draft: 4,
        items: [{ section: 'zone', item: BEDS_FLOW_ZONE }],
        next: null,
      }).success,
    ).toBe(true);
  });
});

describe('older apps', () => {
  it('can’t send what a zone measures', () => {
    const pairs: readonly (readonly [number, number])[] = [
      [BEFORE, AT],
      [AT, BEFORE],
      [33, AT],
    ];
    for (const [app, box] of pairs)
      expect(readCall('home_box', 'workflows.setup', flowPut, app, box)).toEqual({
        ok: false,
        error: { code: 'invalid_input', paths: ['put.item.feedback.measures'] },
      });
    expect(waterFlowInputAt('workflows.setup', flowPut)).toBe('put.item.feedback.measures');
    // A position switch, and every other input, goes on as before.
    const positionPut = { ...flowPut, put: { section: 'zone', item: BEDS_ZONE } };
    expect(readCall('home_box', 'workflows.setup', positionPut, BEFORE, AT)).toMatchObject({ ok: true });
    expect(waterFlowInputAt('workflows.setup', positionPut)).toBeNull();
    expect(waterFlowInputAt('workflows.setup', { kind: 'water', action: 'open', from: 'saved' })).toBeNull();
    expect(waterFlowInputAt('workflows.control', flowPut)).toBeNull();
    expect(waterFlowInputAt('workflows.setup', null)).toBeNull();
  });

  it('can only throw the draft away while the saved setup holds a zone measured by flow', () => {
    const saved = { saved: true, draft: false };
    const inputs: WorkflowsSetupInput[] = [
      { kind: 'water', action: 'open', from: 'saved' },
      { kind: 'water', action: 'open', from: 'empty' },
      { kind: 'water', action: 'read', section: 'zone' },
      { kind: 'water', action: 'put', draft: 4, put: { section: 'zone', item: BEDS_ZONE } },
      { kind: 'water', action: 'remove', draft: 4, remove: { section: 'zone', id: 'beds' } },
      { kind: 'water', action: 'preview', draft: 4 },
      { kind: 'water', action: 'save', confirm: 'a'.repeat(64), request: 'save-0001' },
      { kind: 'water', action: 'enable', revision: 3, digest: 'b'.repeat(32), request: 'enable-0001' },
      { kind: 'water', action: 'undo', revision: 3, undo: 'wu_ZWxtLWNvdXJ0LXdhdGVyMQ' },
    ];
    for (const input of inputs) {
      expect(WorkflowsSetupInput.safeParse(input).success, input.action).toBe(true);
      expect(waterFlowSetupRefusal(input, BEFORE, saved, BOX), input.action).toEqual(UPDATE);
      expect(waterFlowSetupRefusal(input, AT, saved, BOX), input.action).toBeNull();
    }
    expect(waterFlowSetupRefusal({ kind: 'water', action: 'discard' }, BEFORE, saved, BOX)).toBeNull();
  });

  it('can’t read, change, check or save a draft that holds one, but may open another in its place', () => {
    const draft = { saved: false, draft: true };
    for (const action of ['read', 'put', 'remove', 'preview', 'save'] as const)
      expect(waterFlowSetupRefusal({ kind: 'water', action }, BEFORE, draft, BOX), action).toEqual(UPDATE);
    for (const action of ['open', 'discard', 'enable', 'undo'] as const)
      expect(waterFlowSetupRefusal({ kind: 'water', action }, BEFORE, draft, BOX), action).toBeNull();
  });

  it('keep every other setup as before: no zone measured by flow, or climate and charging', () => {
    const none = { saved: false, draft: false };
    for (const action of ['open', 'read', 'put', 'preview', 'save', 'enable', 'undo'] as const)
      expect(waterFlowSetupRefusal({ kind: 'water', action }, 33, none, BOX), action).toBeNull();
    for (const kind of ['climate', 'charging'] as const)
      expect(
        waterFlowSetupRefusal({ kind, action: 'read' }, 33, { saved: true, draft: true }, BOX),
      ).toBeNull();
  });

  it('never hear a page that holds a zone measured by flow', () => {
    const page = (items: unknown[]) => ({ status: 'items', kind: 'water', draft: 4, items, next: null });
    const flow = page([
      { section: 'zone', item: BEDS_ZONE },
      { section: 'zone', item: { ...BEDS_FLOW_ZONE, id: 'lawn' } },
    ]);
    expect(waterFlowAnswerRefusal('workflows.setup', flow, BEFORE, BOX)).toEqual(UPDATE);
    expect(waterFlowAnswerRefusal('workflows.setup', flow, AT, BOX)).toBeNull();
    expect(
      waterFlowAnswerRefusal('workflows.setup', page([{ section: 'zone', item: BEDS_ZONE }]), BEFORE, BOX),
    ).toBeNull();
    expect(waterFlowAnswerRefusal('workflows', flow, BEFORE, BOX)).toBeNull();
    expect(
      waterFlowAnswerRefusal(
        'workflows.setup',
        { status: 'refused', why: 'stale', revision: 3, issues: [] },
        33,
        BOX,
      ),
    ).toBeNull();
  });

  it('count any word a zone says it measures, never another section’s', () => {
    expect(waterItemUsesFlow({ section: 'zone', item: BEDS_FLOW_ZONE })).toBe(true);
    expect(
      waterItemUsesFlow({
        section: 'zone',
        item: { ...BEDS_ZONE, feedback: { ...BEDS_ZONE.feedback, measures: 'x' } },
      }),
    ).toBe(true);
    expect(waterItemUsesFlow({ section: 'zone', item: BEDS_ZONE })).toBe(false);
    expect(waterItemUsesFlow({ section: 'zone', item: { ...BEDS_ZONE, feedback: null } })).toBe(false);
    expect(waterItemUsesFlow({ section: 'supply', item: { feedback: { measures: 'flow' } } })).toBe(false);
    expect(waterItemsUseFlow([{ section: 'zone', item: BEDS_ZONE }])).toBe(false);
    expect(waterItemsUseFlow(new Set([{ section: 'zone', item: BEDS_FLOW_ZONE }]))).toBe(true);
  });
});
