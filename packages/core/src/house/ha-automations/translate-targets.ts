/**
 * What a Home Assistant service call reaches: its `target` and legacy `entity_id`, `device_id`, `area_id`,
 * `floor_id` and `label_id`, resolved to the house's capabilities.
 */
import type { HouseAutomationCapabilityInfo } from '../automations/model.js';
import { hasTemplateSyntax } from './templates.js';
import { asRecord, parseEntityIdList, type TriggerConditionCollector } from './translate-common.js';

function strList(raw: unknown): { values: string[]; templated: boolean } {
  const out: string[] = [];
  let templated = false;
  const push = (v: unknown) => {
    if (typeof v === 'string') {
      if (hasTemplateSyntax(v)) {
        templated = true;
        return;
      }
      for (const part of v.split(',')) {
        const clean = part.trim();
        if (clean && clean !== 'none') out.push(clean);
      }
    } else if (Array.isArray(v)) {
      for (const item of v) push(item);
    }
  };
  push(raw);
  return { values: [...new Set(out)], templated };
}

export function capabilitiesForDomain(
  caps: readonly HouseAutomationCapabilityInfo[],
  domain: string,
): HouseAutomationCapabilityInfo[] {
  const dom = domain.toLowerCase();
  if (dom === 'homeassistant') {
    return caps.filter(
      (cap) =>
        cap.kind === 'light' ||
        cap.kind === 'switch' ||
        cap.kind === 'fan' ||
        cap.kind === 'media' ||
        cap.kind === 'cover' ||
        cap.kind === 'valve',
    );
  }
  if (
    dom === 'light' ||
    dom === 'switch' ||
    dom === 'fan' ||
    dom === 'cover' ||
    dom === 'climate' ||
    dom === 'lock' ||
    dom === 'valve' ||
    dom === 'button'
  ) {
    return caps.filter((cap) => cap.kind === dom);
  }
  if (dom === 'media_player') return caps.filter((cap) => cap.kind === 'media');
  if (dom === 'motion_blinds') return caps.filter((cap) => cap.kind === 'cover');
  if (dom === 'alarm_control_panel') return caps.filter((cap) => cap.kind === 'alarm');
  if (dom === 'siren') {
    return caps.filter(
      (cap) =>
        cap.isSiren === true ||
        cap.meta.haDomain?.toLowerCase() === 'siren' ||
        cap.meta.deviceClass?.toLowerCase() === 'siren',
    );
  }
  return [];
}

/**
 * True when Home Assistant's own registry has nothing a call of this domain reaches in these areas (an entity's area
 * is its own or its device's). Unknown when the read missed a registry, which counts as holding something.
 */
function haAreasHoldNothingFor(
  areaIds: ReadonlySet<string>,
  domain: string,
  c: TriggerConditionCollector,
): boolean {
  const meta = c.index.ctx.snapshotMeta;
  if (!meta || meta.missingParts?.some((p) => p === 'areas' || p === 'devices' || p === 'entities'))
    return false;
  const dom = domain.toLowerCase();
  for (const [eid, areaId] of Object.entries(meta.entityAreaIds ?? {})) {
    if (!areaIds.has(areaId)) continue;
    // `homeassistant.*` reaches entities of many domains; anything in the area counts.
    if (dom === 'homeassistant' || eid.toLowerCase().startsWith(`${dom}.`)) return false;
  }
  return true;
}

/** Resolves `target` + legacy `entity_id`/`device_id`/`area_id`/`floor_id`/`label_id` into capabilities & raw entities. */
export function resolveActionTargets(
  raw: Record<string, unknown>,
  data: Record<string, unknown>,
  domain: string,
  c: TriggerConditionCollector,
): {
  capabilities: HouseAutomationCapabilityInfo[];
  rawEntityIds: string[];
  hadTarget: boolean;
} {
  const target = asRecord(raw.target) ?? {};
  const entityParsed = parseEntityIdList([target.entity_id, raw.entity_id, data.entity_id]);
  const deviceParsed = strList([target.device_id, raw.device_id, data.device_id]);
  const areaParsed = strList([target.area_id, raw.area_id, data.area_id]);
  const floorParsed = strList([target.floor_id, raw.floor_id, data.floor_id]);
  const labelParsed = strList([target.label_id, raw.label_id, data.label_id]);

  if (
    entityParsed.templated ||
    deviceParsed.templated ||
    areaParsed.templated ||
    floorParsed.templated ||
    labelParsed.templated
  ) {
    c.reasons.push({ code: 'unsupported_template', service: domain });
    return { capabilities: [], rawEntityIds: [], hadTarget: true };
  }
  if (entityParsed.all) {
    c.reasons.push({ code: 'wildcard_target_all', service: domain });
    return { capabilities: [], rawEntityIds: [], hadTarget: true };
  }

  const hadTarget =
    entityParsed.ids.length > 0 ||
    deviceParsed.values.length > 0 ||
    areaParsed.values.length > 0 ||
    floorParsed.values.length > 0 ||
    labelParsed.values.length > 0;

  const capSet = new Map<string, HouseAutomationCapabilityInfo>();
  const addCap = (cap: HouseAutomationCapabilityInfo) => {
    capSet.set(`${cap.deviceId}:${cap.capabilityId}`, cap);
  };

  for (const eid of entityParsed.ids) {
    // `homeassistant.turn_on`/`turn_off`/`toggle` handles helpers, scripts and scenes on its own path so a bridged
    // helper entity (such as `input_boolean.*`) never goes to the House switch capability.
    if (
      domain === 'homeassistant' &&
      (eid.startsWith('input_') ||
        eid.startsWith('timer.') ||
        eid.startsWith('script.') ||
        eid.startsWith('scene.'))
    ) {
      continue;
    }
    const cap = c.index.byEntityId.get(eid);
    if (cap) {
      addCap(cap);
    } else {
      c.reasons.push({
        code: 'unmapped_entity',
        entityId: eid,
        targetName: c.index.ctx.snapshotMeta?.entityNames?.[eid] ?? eid,
      });
    }
  }

  for (const devId of deviceParsed.values) {
    const matched = capabilitiesForDomain(c.index.byHaDeviceId.get(devId) ?? [], domain);
    if (matched.length === 0) {
      c.reasons.push({ code: 'unmapped_device', entityId: devId, service: domain });
    } else {
      for (const cap of matched) addCap(cap);
    }
  }

  // An area or floor Home Assistant knows holds nothing this call reaches: Home Assistant does nothing there and goes
  // on with the rest. Refused only when nothing at all is left.
  const emptyPlaces: { entityId: string; targetName: string }[] = [];

  for (const areaId of areaParsed.values) {
    const room = c.index.roomByAreaId.get(areaId);
    if (!room) {
      c.reasons.push({
        code: 'unmapped_area',
        entityId: areaId,
        targetName: c.index.ctx.snapshotMeta?.areaNames?.[areaId] ?? areaId,
      });
      continue;
    }
    const matched = capabilitiesForDomain(c.index.byRoomId.get(room.id) ?? [], domain);
    if (matched.length === 0) {
      const place = { entityId: areaId, targetName: room.name };
      if (haAreasHoldNothingFor(new Set([areaId]), domain, c)) emptyPlaces.push(place);
      else c.reasons.push({ code: 'unmapped_area', ...place });
      continue;
    }
    c.changes.push({
      code: 'area_target_expanded',
      entityId: areaId,
      targetName: room.name,
      count: matched.length,
    });
    for (const cap of matched) addCap(cap);
  }

  for (const floorId of floorParsed.values) {
    const group = c.index.groupByFloorId.get(floorId);
    if (!group) {
      c.reasons.push({ code: 'unmapped_area', entityId: floorId });
      continue;
    }
    const rooms = c.index.roomsByGroupId.get(group.id) ?? [];
    const matched: HouseAutomationCapabilityInfo[] = [];
    for (const r of rooms) {
      matched.push(...capabilitiesForDomain(c.index.byRoomId.get(r.id) ?? [], domain));
    }
    if (matched.length === 0) {
      const place = { entityId: floorId, targetName: group.name };
      const floorAreas = Object.entries(c.index.ctx.snapshotMeta?.areaFloorIds ?? {})
        .filter(([, f]) => f === floorId)
        .map(([areaId]) => areaId);
      if (haAreasHoldNothingFor(new Set(floorAreas), domain, c)) emptyPlaces.push(place);
      else c.reasons.push({ code: 'unmapped_area', ...place });
      continue;
    }
    c.changes.push({
      code: 'floor_target_expanded',
      entityId: floorId,
      targetName: group.name,
      count: matched.length,
    });
    for (const cap of matched) addCap(cap);
  }

  for (const labelId of labelParsed.values) {
    const meta = c.index.ctx.snapshotMeta;
    const labelEids = new Set<string>();
    if (meta) {
      for (const [eid, lbls] of Object.entries(meta.entityLabels ?? {})) {
        if (lbls.includes(labelId)) labelEids.add(eid.toLowerCase());
      }
      for (const [aid, lbls] of Object.entries(meta.areaLabels ?? {})) {
        if (!lbls.includes(labelId)) continue;
        const room = c.index.roomByAreaId.get(aid);
        if (!room) continue;
        for (const cap of capabilitiesForDomain(c.index.byRoomId.get(room.id) ?? [], domain)) {
          if (cap.entityId) labelEids.add(cap.entityId.toLowerCase());
        }
      }
      for (const [haDevId, lbls] of Object.entries(meta.deviceLabels ?? {})) {
        if (!lbls.includes(labelId)) continue;
        for (const cap of capabilitiesForDomain(c.index.byHaDeviceId.get(haDevId) ?? [], domain)) {
          if (cap.entityId) labelEids.add(cap.entityId.toLowerCase());
        }
      }
    }
    const matched = [...labelEids]
      .map((eid) => c.index.byEntityId.get(eid))
      .filter((x): x is HouseAutomationCapabilityInfo => Boolean(x));
    const filtered = capabilitiesForDomain(matched, domain);
    if (filtered.length === 0) {
      c.reasons.push({ code: 'unmapped_entity', entityId: `label:${labelId}` });
      continue;
    }
    c.changes.push({ code: 'label_target_expanded', entityId: labelId, count: filtered.length });
    for (const cap of filtered) addCap(cap);
  }

  if (capSet.size === 0 && entityParsed.ids.length === 0) {
    for (const place of emptyPlaces) c.reasons.push({ code: 'unmapped_area', ...place });
  }

  return {
    capabilities: [...capSet.values()],
    rawEntityIds: entityParsed.ids,
    hadTarget,
  };
}
