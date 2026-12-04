/**
 * What still needs Home Assistant: counting per entity, readings a move left behind, the owner's keep and drop, and
 * brought-over automations, scripts, scenes and helpers by what Whombat really made of them. Made-up house only.
 */
import { describe, expect, it } from 'vitest';
import type {
  HouseInventoryDecisionRecord,
  HouseInventoryStoredSnapshot,
} from '../domain/house-inventory.js';
import { HOUSE_HA_BLOCKERS_NAMED, type HouseHaNeedItem } from '../domain/house-switch-off.js';
import {
  computeHouseHaNeeds,
  decodeHaNeedsCursor,
  type HaNeedsCapabilityRow,
  type HaNeedsDeviceRow,
  type HaNeedsEntity,
  type HaNeedsImport,
  haImportInventoryKey,
  haNeedsEntitiesOf,
  houseHaBlockers,
  pageHouseHaNeeds,
} from './switch-off.js';

const AT = '2026-12-04T10:00:00.000Z';

function snapshot(over: Partial<HouseInventoryStoredSnapshot> = {}): HouseInventoryStoredSnapshot {
  return {
    haVersion: '2026.11.3',
    readWithAdminToken: false,
    missingParts: [],
    integrations: [],
    automations: [],
    scripts: [],
    scenes: [],
    helpers: [],
    notifications: [],
    appleHomeBridges: [],
    areaNames: {},
    areaFloorIds: {},
    areaLabels: {},
    entityNames: {},
    entityAreaIds: {},
    entityLabels: {},
    ...over,
  };
}

const decision = (
  itemKind: HouseInventoryDecisionRecord['itemKind'],
  itemKey: string,
  d: HouseInventoryDecisionRecord['decision'],
): HouseInventoryDecisionRecord => ({ itemKind, itemKey, decision: d, note: null, updatedAt: AT });

const entity = (
  entityId: string,
  key: string,
  state: HaNeedsEntity['state'],
  name = 'Kitchen lamp',
): HaNeedsEntity => ({ entityId, key, name, state, deviceId: 'hdv_kitchen', roomName: 'Kitchen' });

const automation = (entityId: string, alias: string, enabled = true) => ({
  key: `automation:${entityId}`,
  entityId,
  alias,
  enabled,
  configReadable: true,
  deviceRefs: [],
  entityIds: [],
  areaIds: [],
  floorIds: [],
  labelIds: [],
});

const imp = (
  over: Partial<HaNeedsImport> & Pick<HaNeedsImport, 'itemKind' | 'haEntityId'>,
): HaNeedsImport => ({
  id: `imp_${over.haEntityId}`,
  name: over.haEntityId,
  adopted: false,
  on: false,
  haOff: false,
  ...over,
});

const base = { snapshot: snapshot(), decisions: [], entities: [], imports: [], others: [] };

describe('what still needs Home Assistant', () => {
  it('counts entities one by one and lists what is left by its device', () => {
    const needs = computeHouseHaNeeds({
      ...base,
      entities: [
        entity('light.kitchen', 'dev:ha_kitchen', 'replaced'),
        entity('sensor.kitchen_power', 'dev:ha_kitchen', 'on_ha'),
        entity('sensor.kitchen_energy', 'dev:ha_kitchen', 'on_ha'),
        // The same entity known twice counts once, as the most settled.
        entity('light.kitchen', 'dev:ha_kitchen', 'on_ha'),
        entity('switch.porch', 'ent:switch.porch', 'on_ha', 'Porch'),
      ],
    });
    expect(needs.totals.entities).toEqual({ total: 4, moved: 1, dropped: 0, needed: 3 });
    expect(needs.totals.devices).toBe(2);
    const kitchen = needs.items.find((i) => i.key === 'dev:ha_kitchen');
    expect(kitchen).toMatchObject({
      kind: 'device',
      reason: 'on_ha',
      todo: 'move',
      entityCount: 2,
      roomName: 'Kitchen',
      decide: { itemKind: 'device', itemKey: 'dev:ha_kitchen' },
    });
    expect(kitchen?.entityIds).toEqual(['sensor.kitchen_energy', 'sensor.kitchen_power']);
    expect(needs.items.some((i) => i.key === 'ent:switch.porch')).toBe(true);
  });

  it('keeps readings a move left behind until the owner drops them', () => {
    const entities = [
      entity('light.hall', 'dev:ha_hall', 'replaced', 'Hall lamp'),
      entity('sensor.hall_signal', 'dev:ha_hall', 'dropped_in_move', 'Hall lamp'),
    ];
    const before = computeHouseHaNeeds({ ...base, entities });
    expect(before.totals.entities).toEqual({ total: 2, moved: 1, dropped: 0, needed: 1 });
    expect(before.items).toEqual([
      expect.objectContaining({
        kind: 'device',
        key: 'dev:ha_hall',
        reason: 'dropped_in_move',
        todo: 'drop',
      }),
    ]);

    const after = computeHouseHaNeeds({
      ...base,
      entities,
      decisions: [decision('device', 'dev:ha_hall', 'drop')],
    });
    expect(after.totals.entities).toEqual({ total: 2, moved: 1, dropped: 1, needed: 0 });
    expect(after.items).toEqual([]);
  });

  it('counts “keep in Home Assistant” as still needing it, and a drop of the integration as done', () => {
    const snap = snapshot({
      integrations: [
        {
          key: 'entry:ce_hue',
          domain: 'hue',
          title: 'Hue Bridge',
          devices: [{ key: 'dev:ha_lamp' }],
        } as unknown as HouseInventoryStoredSnapshot['integrations'][number],
      ],
    });
    const entities = [entity('light.lamp', 'dev:ha_lamp', 'on_ha', 'Lamp')];
    const kept = computeHouseHaNeeds({
      ...base,
      snapshot: snap,
      entities,
      decisions: [decision('device', 'dev:ha_lamp', 'keep_in_ha')],
    });
    expect(kept.items[0]).toMatchObject({ reason: 'kept_in_ha', todo: 'decide' });
    expect(kept.totals.entities.needed).toBe(1);

    const droppedWhole = computeHouseHaNeeds({
      ...base,
      snapshot: snap,
      entities,
      decisions: [decision('integration', 'entry:ce_hue', 'drop')],
    });
    expect(droppedWhole.totals.entities).toMatchObject({ dropped: 1, needed: 0 });
    // The device's own word wins over its integration's.
    const deviceWins = computeHouseHaNeeds({
      ...base,
      snapshot: snap,
      entities,
      decisions: [
        decision('integration', 'entry:ce_hue', 'drop'),
        decision('device', 'dev:ha_lamp', 'keep_in_ha'),
      ],
    });
    expect(deviceWins.totals.entities.needed).toBe(1);
  });

  it('calls brought-over things moved only when Whombat really made them its own', () => {
    const snap = snapshot({
      automations: [
        automation('automation.sunset', 'Lights at sunset'),
        automation('automation.alarm', 'Alarm at night'),
        automation('automation.porch', 'Porch light'),
        automation('automation.old', 'Old one', false),
      ],
      scripts: [
        {
          key: 'script:script.all_off',
          entityId: 'script.all_off',
          alias: 'All off',
          configReadable: true,
          deviceRefs: [],
          entityIds: [],
          areaIds: [],
          floorIds: [],
          labelIds: [],
        },
      ],
      scenes: [
        {
          key: 'scene:scene.movie',
          entityId: 'scene.movie',
          name: 'Movie',
          configReadable: true,
          deviceRefs: [],
          entityIds: [],
          areaIds: [],
          floorIds: [],
          labelIds: [],
        },
      ],
      helpers: [
        {
          key: 'helper:ent:input_boolean.guest',
          entityId: 'input_boolean.guest',
          entryId: null,
          kind: 'input_boolean',
          name: 'Guest',
        },
      ] as HouseInventoryStoredSnapshot['helpers'],
    });
    const needs = computeHouseHaNeeds({
      ...base,
      snapshot: snap,
      imports: [
        // On here, Home Assistant's off: moved.
        imp({
          itemKind: 'automation',
          haEntityId: 'automation.sunset',
          adopted: true,
          on: true,
          haOff: true,
        }),
        // On here and there too.
        imp({
          itemKind: 'automation',
          haEntityId: 'automation.alarm',
          adopted: true,
          on: true,
          haOff: false,
        }),
        // A brought-over script that was never turned on is not moved (the inventory used to say it was).
        imp({ itemKind: 'script', haEntityId: 'script.all_off', adopted: false }),
        // A helper Whombat made: moved.
        imp({ itemKind: 'helper', haEntityId: 'input_boolean.guest', adopted: true }),
        // A scene brought over can't run here.
        imp({ itemKind: 'scene', haEntityId: 'scene.movie' }),
      ],
    });
    expect(needs.totals.automations).toEqual({ total: 4, moved: 1, dropped: 0, needed: 3 });
    expect(needs.totals.scripts).toEqual({ total: 1, moved: 0, dropped: 0, needed: 1 });
    expect(needs.totals.helpers).toEqual({ total: 1, moved: 1, dropped: 0, needed: 0 });
    expect(needs.totals.scenes).toEqual({ total: 1, moved: 0, dropped: 0, needed: 1 });
    const by = (key: string) => needs.items.find((i) => i.key === key);
    expect(by('automation:automation.alarm')).toMatchObject({ reason: 'both_on', todo: 'switch_off_in_ha' });
    expect(by('automation:automation.porch')).toMatchObject({ reason: 'on_ha', todo: 'move' });
    expect(by('automation:automation.old')).toMatchObject({ reason: 'off_in_ha', todo: 'drop' });
    expect(by('script:script.all_off')).toMatchObject({
      reason: 'not_adopted',
      todo: 'adopt',
      refId: 'imp_script.all_off',
    });
    expect(by('scene:scene.movie')).toMatchObject({ reason: 'not_adopted', todo: 'drop' });

    // The owner's drops reconcile: dropped items no longer count as needed.
    const dropped = computeHouseHaNeeds({
      ...base,
      snapshot: snap,
      decisions: [
        decision('automation', 'automation:automation.porch', 'drop'),
        decision('automation', 'automation:automation.old', 'drop'),
        decision('scene', 'scene:scene.movie', 'drop'),
      ],
    });
    expect(dropped.totals.automations).toMatchObject({ dropped: 2 });
    expect(dropped.totals.scenes).toMatchObject({ dropped: 1, needed: 0 });
  });

  it('lists a copy brought over of something Home Assistant no longer has until it is turned on or dropped', () => {
    const leftover = imp({ itemKind: 'script', haEntityId: 'script.gone', name: 'Gone script' });
    const needs = computeHouseHaNeeds({ ...base, imports: [leftover] });
    expect(needs.items).toEqual([
      expect.objectContaining({
        kind: 'script',
        key: 'script:script.gone',
        reason: 'not_adopted',
        name: 'Gone script',
      }),
    ]);
    const dropped = computeHouseHaNeeds({
      ...base,
      imports: [leftover],
      decisions: [decision('script', haImportInventoryKey(null, 'script', 'script.gone'), 'drop')],
    });
    expect(dropped.items).toEqual([]);
    expect(haImportInventoryKey(null, 'helper', 'input_boolean.x')).toBe('helper:ent:input_boolean.x');
  });

  it('takes Whombat’s own things as they are and names the first few when refusing', () => {
    const others: HouseHaNeedItem[] = Array.from({ length: 12 }, (_, i) => ({
      kind: 'reference',
      key: `scene:hsc_${i}`,
      name: `Scene ${String(i).padStart(2, '0')}`,
      reason: 'uses_ha',
      todo: 'change',
      refKind: 'scene',
    }));
    others.push({ kind: 'move', key: 'hmv_1', name: 'Hall lamp', reason: 'open', todo: 'finish_move' });
    const needs = computeHouseHaNeeds({ ...base, others });
    expect(needs.totals).toMatchObject({ references: 12, moves: 1, needed: 13 });
    const blockers = houseHaBlockers(needs.items);
    expect(blockers).toHaveLength(HOUSE_HA_BLOCKERS_NAMED);
    expect(blockers[0]).toEqual({ kind: 'reference', name: 'Scene 00', refKind: 'scene' });
  });

  it('pages by kind and cursor', () => {
    const others: HouseHaNeedItem[] = Array.from({ length: 5 }, (_, i) => ({
      kind: 'reference',
      key: `for_you:prn_${i}`,
      name: `Tile ${i}`,
      reason: 'uses_ha',
      todo: 'change',
    }));
    const { items } = computeHouseHaNeeds({ ...base, others });
    const first = pageHouseHaNeeds(items, { offset: 0, limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.total).toBe(5);
    const offset = decodeHaNeedsCursor(first.nextCursor);
    expect(offset).toBe(2);
    const rest = pageHouseHaNeeds(items, { offset: offset ?? 0, limit: 10 });
    expect(rest.items).toHaveLength(3);
    expect(rest.nextCursor).toBeNull();
    expect(pageHouseHaNeeds(items, { kind: 'device', offset: 0 }).total).toBe(0);
    expect(decodeHaNeedsCursor('x')).toBeNull();
  });
});

describe('which entities House used, from its devices and capabilities', () => {
  const HA = 'hsr_ha';
  const NATIVE = 'hsr_hue';
  const device = (over: Partial<HaNeedsDeviceRow>): HaNeedsDeviceRow => ({
    id: 'hdv_x',
    sourceId: HA,
    name: 'Device',
    roomId: 'hrm_keuken',
    goneAt: null,
    deviceExternalId: null,
    originHaSourceId: null,
    originHaDeviceId: null,
    ...over,
  });
  const cap = (over: Partial<HaNeedsCapabilityRow>): HaNeedsCapabilityRow => ({
    id: 'hcp_x',
    deviceId: 'hdv_x',
    sourceId: HA,
    entityId: null,
    deviceExternalId: null,
    originHaEntityId: null,
    ...over,
  });
  const of = (devices: HaNeedsDeviceRow[], capabilities: HaNeedsCapabilityRow[]) =>
    haNeedsEntitiesOf({
      sourceId: HA,
      devices,
      capabilities,
      roomNames: new Map([['hrm_keuken', 'Keuken']]),
      leftBehind: [],
    });

  it('keys a capability without its own device id by its device’s', () => {
    const [e] = of(
      [device({ id: 'hdv_lamp', name: 'Hanglamp', deviceExternalId: 'ha_lamp' })],
      [cap({ deviceId: 'hdv_lamp', entityId: 'light.hanglamp' })],
    );
    expect(e).toMatchObject({ key: 'dev:ha_lamp', state: 'on_ha', roomName: 'Keuken' });
  });

  it('calls an entity replaced only while the device it moved to is there', () => {
    const moved = (goneAt: string | null) =>
      of(
        [
          device({
            id: 'hdv_spots',
            sourceId: NATIVE,
            goneAt,
            originHaSourceId: HA,
            originHaDeviceId: 'ha_spots',
          }),
        ],
        [cap({ deviceId: 'hdv_spots', sourceId: NATIVE, originHaEntityId: 'light.spots' })],
      );
    expect(moved(null)).toMatchObject([{ key: 'dev:ha_spots', state: 'replaced' }]);
    expect(moved(AT)).toMatchObject([{ key: 'dev:ha_spots', state: 'on_ha' }]);
    // Counted, a gone replacement still needs Home Assistant.
    const needs = computeHouseHaNeeds({
      snapshot: snapshot(),
      decisions: [],
      entities: moved(AT),
      imports: [],
      others: [],
    });
    expect(needs.totals.entities).toEqual({ total: 1, moved: 0, dropped: 0, needed: 1 });
  });

  it('leaves out devices of other sources and Home Assistant devices that are gone', () => {
    expect(
      of(
        [device({ id: 'hdv_gone', goneAt: AT }), device({ id: 'hdv_other', sourceId: NATIVE })],
        [
          cap({ id: 'hcp_1', deviceId: 'hdv_gone', entityId: 'sensor.gone' }),
          cap({ id: 'hcp_2', deviceId: 'hdv_other', sourceId: NATIVE, entityId: null }),
        ],
      ),
    ).toEqual([]);
  });
});
