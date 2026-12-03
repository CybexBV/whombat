/**
 * Translates Home Assistant scenes into Whombat `HouseSceneDefinition` objects and runs them
 * through the house automation safety allowlist (`checkSceneAllowed`).
 */
import type { HouseActionCommand } from '../../domain/house.js';
import type { HouseHaChange, HouseHaReason, RawHaStoredScene } from '../../domain/house-ha-automations.js';
import type { HouseSceneId } from '../../ids.js';
import { checkSceneAllowed } from '../automations/allowlist.js';
import {
  type HouseAutomationCapabilityInfo,
  type HouseSceneDefinition,
  HouseSceneDefinition as HouseSceneDefinitionSchema,
  type HouseSceneTargetAction,
  MAX_SCENE_ACTIONS,
} from '../automations/model.js';
import { colorNameToRgb, hsToRgb, stablePreviewId, xyToRgb } from './duration.js';
import type { HouseHaLookupIndex, TranslatedHaScene } from './types.js';

const IGNORED_SCENE_ATTRS = new Set([
  'state',
  'friendly_name',
  'supported_features',
  'supported_color_modes',
  'color_mode',
  'min_color_temp_kelvin',
  'max_color_temp_kelvin',
  'min_mireds',
  'max_mireds',
  'icon',
  'device_class',
  'entity_picture',
  'hvac_modes',
  'min_temp',
  'max_temp',
  'target_temp_step',
  'current_temperature',
  'hvac_action',
  'preset_modes',
  'fan_modes',
  'swing_modes',
  'effect_list',
  'state_class',
  'unit_of_measurement',
  'assumed_state',
  'restored',
  'attribution',
  'is_volume_muted',
  'volume_level',
  'media_title',
  'media_artist',
  'source_list',
  'entity_id',
]);

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function finiteNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function parseRgb(raw: unknown): [number, number, number] | null {
  if (!Array.isArray(raw) || raw.length < 3) return null;
  const r = finiteNum(raw[0]);
  const g = finiteNum(raw[1]);
  const b = finiteNum(raw[2]);
  if (r === null || g === null || b === null) return null;
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return [clamp(r), clamp(g), clamp(b)];
}

function allocateSceneId(index: HouseHaLookupIndex, haEntityId: string): HouseSceneId {
  const existing = index.ctx.existingImports?.find(
    (imp) => imp.itemKind === 'scene' && imp.haEntityId.toLowerCase() === haEntityId.toLowerCase(),
  );
  if (existing) return existing.whombatId as HouseSceneId;
  if (index.ctx.allocateId) return index.ctx.allocateId('scene', haEntityId) as HouseSceneId;
  return stablePreviewId('hsc', haEntityId) as HouseSceneId;
}

function translateSceneEntity(
  cap: HouseAutomationCapabilityInfo,
  entityId: string,
  spec: unknown,
  changes: HouseHaChange[],
  reasons: HouseHaReason[],
): HouseSceneTargetAction | null {
  const rec = asRecord(spec);
  const rawState =
    typeof spec === 'string'
      ? spec.trim().toLowerCase()
      : typeof rec?.state === 'string'
        ? rec.state.trim().toLowerCase()
        : null;

  if (cap.kind === 'light') {
    if (rawState === 'off') {
      return { deviceId: cap.deviceId, capabilityId: cap.capabilityId, command: { kind: 'turn_off' } };
    }
    if (rawState === 'on' || (rawState === null && rec !== null)) {
      const cmd: Extract<HouseActionCommand, { kind: 'turn_on' }> = { kind: 'turn_on' };
      const bpct = finiteNum(rec?.brightness_pct);
      const b255 = finiteNum(rec?.brightness);
      if (bpct !== null) {
        cmd.brightness = Math.max(0, Math.min(100, Math.round(bpct)));
      } else if (b255 !== null) {
        cmd.brightness = Math.max(0, Math.min(100, Math.round((b255 / 255) * 100)));
      }
      const kelvin = finiteNum(rec?.color_temp_kelvin) ?? finiteNum(rec?.kelvin);
      const mireds = finiteNum(rec?.color_temp);
      if (kelvin !== null && kelvin >= 1000 && kelvin <= 20000) {
        cmd.colorTempK = Math.round(kelvin);
      } else if (mireds !== null && mireds > 0) {
        const k = Math.round(1_000_000 / mireds);
        if (k >= 1000 && k <= 20000) cmd.colorTempK = k;
      }
      const rgb = parseRgb(rec?.rgb_color);
      if (rgb) {
        cmd.rgb = rgb;
      } else if (Array.isArray(rec?.hs_color) && rec.hs_color.length >= 2) {
        const h = finiteNum(rec.hs_color[0]);
        const s = finiteNum(rec.hs_color[1]);
        if (h !== null && s !== null) cmd.rgb = hsToRgb(h, s);
      } else if (Array.isArray(rec?.xy_color) && rec.xy_color.length >= 2) {
        const x = finiteNum(rec.xy_color[0]);
        const y = finiteNum(rec.xy_color[1]);
        if (x !== null && y !== null) cmd.rgb = xyToRgb(x, y);
      } else if (typeof rec?.color_name === 'string') {
        const named = colorNameToRgb(rec.color_name);
        if (named) cmd.rgb = named;
      }

      if (
        typeof rec?.effect === 'string' &&
        rec.effect.trim() &&
        rec.effect.trim().toLowerCase() !== 'none'
      ) {
        reasons.push({
          code: 'scene_unsupported_state',
          entityId,
          targetName: cap.deviceName,
          detail: `effect:${rec.effect.trim().slice(0, 40)}`,
        });
        return null;
      }
      if (rec && 'transition' in rec && rec.transition !== null && rec.transition !== undefined) {
        changes.push({
          code: 'scene_attribute_omitted',
          entityId,
          targetName: cap.deviceName,
          from: 'transition',
        });
      }
      return { deviceId: cap.deviceId, capabilityId: cap.capabilityId, command: cmd };
    }
    reasons.push({
      code: 'scene_unsupported_state',
      entityId,
      targetName: cap.deviceName,
      detail: rawState ?? undefined,
    });
    return null;
  }

  if (cap.kind === 'switch' || cap.kind === 'fan' || cap.kind === 'media') {
    if (rawState === 'on') {
      return { deviceId: cap.deviceId, capabilityId: cap.capabilityId, command: { kind: 'turn_on' } };
    }
    if (rawState === 'off') {
      return { deviceId: cap.deviceId, capabilityId: cap.capabilityId, command: { kind: 'turn_off' } };
    }
    reasons.push({
      code: 'scene_unsupported_state',
      entityId,
      targetName: cap.deviceName,
      detail: rawState ?? undefined,
    });
    return null;
  }

  if (cap.kind === 'cover') {
    const pos = finiteNum(rec?.position) ?? finiteNum(rec?.current_position);
    const tilt =
      finiteNum(rec?.tilt_position) ?? finiteNum(rec?.current_tilt_position) ?? finiteNum(rec?.tilt);
    if (pos !== null || tilt !== null) {
      return {
        deviceId: cap.deviceId,
        capabilityId: cap.capabilityId,
        command: {
          kind: 'set_cover',
          ...(pos !== null ? { position: Math.max(0, Math.min(100, Math.round(pos))) } : {}),
          ...(tilt !== null ? { tilt: Math.max(0, Math.min(100, Math.round(tilt))) } : {}),
        },
      };
    }
    if (rawState === 'open' || rawState === 'opening') {
      return {
        deviceId: cap.deviceId,
        capabilityId: cap.capabilityId,
        command: { kind: 'set_cover', command: 'open' },
      };
    }
    if (rawState === 'closed' || rawState === 'closing') {
      return {
        deviceId: cap.deviceId,
        capabilityId: cap.capabilityId,
        command: { kind: 'set_cover', command: 'close' },
      };
    }
    reasons.push({
      code: 'scene_unsupported_state',
      entityId,
      targetName: cap.deviceName,
      detail: rawState ?? undefined,
    });
    return null;
  }

  if (cap.kind === 'climate') {
    const temp = finiteNum(rec?.temperature);
    if (temp !== null && temp >= -40 && temp <= 150) {
      if (
        rawState &&
        rawState !== 'auto' &&
        rawState !== 'heat' &&
        rawState !== 'cool' &&
        rawState !== 'heat_cool'
      ) {
        // Mode change like `off` in a scene must be checked by allowlist as `set_climate_mode`.
        return {
          deviceId: cap.deviceId,
          capabilityId: cap.capabilityId,
          command: { kind: 'set_climate_mode', mode: rawState.slice(0, 40) },
        };
      }
      return {
        deviceId: cap.deviceId,
        capabilityId: cap.capabilityId,
        command: { kind: 'set_temperature', temperature: temp },
      };
    }
    if (rawState) {
      return {
        deviceId: cap.deviceId,
        capabilityId: cap.capabilityId,
        command: { kind: 'set_climate_mode', mode: rawState.slice(0, 40) },
      };
    }
    reasons.push({ code: 'scene_unsupported_state', entityId, targetName: cap.deviceName });
    return null;
  }

  if (cap.kind === 'lock') {
    if (rawState === 'locked') {
      return {
        deviceId: cap.deviceId,
        capabilityId: cap.capabilityId,
        command: { kind: 'door', command: 'lock' },
      };
    }
    if (rawState === 'unlocked' || rawState === 'open') {
      return {
        deviceId: cap.deviceId,
        capabilityId: cap.capabilityId,
        command: { kind: 'door', command: 'unlock' },
      };
    }
    reasons.push({
      code: 'scene_unsupported_state',
      entityId,
      targetName: cap.deviceName,
      detail: rawState ?? undefined,
    });
    return null;
  }

  if (cap.kind === 'alarm') {
    if (rawState === 'armed_home') {
      return {
        deviceId: cap.deviceId,
        capabilityId: cap.capabilityId,
        command: { kind: 'door', command: 'arm_home' },
      };
    }
    if (rawState === 'armed_away') {
      return {
        deviceId: cap.deviceId,
        capabilityId: cap.capabilityId,
        command: { kind: 'door', command: 'arm_away' },
      };
    }
    if (rawState === 'disarmed') {
      return {
        deviceId: cap.deviceId,
        capabilityId: cap.capabilityId,
        command: { kind: 'door', command: 'disarm' },
      };
    }
    reasons.push({
      code: 'scene_unsupported_state',
      entityId,
      targetName: cap.deviceName,
      detail: rawState ?? undefined,
    });
    return null;
  }

  if (cap.kind === 'valve') {
    if (rawState === 'closed' || rawState === 'off') {
      return { deviceId: cap.deviceId, capabilityId: cap.capabilityId, command: { kind: 'turn_off' } };
    }
    if (rawState === 'open' || rawState === 'on') {
      return { deviceId: cap.deviceId, capabilityId: cap.capabilityId, command: { kind: 'turn_on' } };
    }
  }

  // Note ignored unknown attributes if present on unsupported capabilities.
  if (rec) {
    const extraKeys = Object.keys(rec).filter((k) => !IGNORED_SCENE_ATTRS.has(k));
    reasons.push({
      code: 'scene_unsupported_state',
      entityId,
      targetName: cap.deviceName,
      detail: extraKeys[0] ?? rawState ?? cap.kind,
    });
  } else {
    reasons.push({ code: 'scene_unsupported_state', entityId, targetName: cap.deviceName, detail: cap.kind });
  }
  return null;
}

/** Translates one Home Assistant scene snapshot into a Whombat `HouseSceneDefinition`. */
export function translateHaScene(scene: RawHaStoredScene, index: HouseHaLookupIndex): TranslatedHaScene {
  const haEntityId = scene.entityId.trim().toLowerCase();
  const name = scene.name.trim().slice(0, 120) || haEntityId;
  const changes: HouseHaChange[] = [];
  const reasons: HouseHaReason[] = [];

  const cfg = asRecord(scene.config);
  const entitiesRec = asRecord(cfg?.entities);

  if (!scene.configReadable || !entitiesRec) {
    reasons.push({ code: 'config_unreadable', entityId: haEntityId, targetName: name });
    return {
      kind: 'scene',
      haEntityId,
      haSourceId: scene.haSceneId,
      name,
      configReadable: false,
      status: 'stays_in_ha',
      changes,
      reasons,
      scene: null,
      summary: { triggers: [], conditions: [], steps: [], sceneActionCount: 0 },
    };
  }

  const entries = Object.entries(entitiesRec).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) {
    reasons.push({ code: 'scene_empty', entityId: haEntityId, targetName: name });
    return {
      kind: 'scene',
      haEntityId,
      haSourceId: scene.haSceneId,
      name,
      configReadable: true,
      status: 'stays_in_ha',
      changes,
      reasons,
      scene: null,
      summary: { triggers: [], conditions: [], steps: [], sceneActionCount: 0 },
    };
  }

  if (entries.length > MAX_SCENE_ACTIONS) {
    reasons.push({
      code: 'too_many_steps',
      entityId: haEntityId,
      targetName: name,
      detail: String(entries.length),
    });
  }

  const actions: HouseSceneTargetAction[] = [];
  for (const [rawEid, spec] of entries) {
    const eid = rawEid.trim().toLowerCase();
    const cap = index.byEntityId.get(eid);
    if (!cap) {
      reasons.push({
        code: 'unmapped_entity',
        entityId: eid,
        targetName: index.ctx.snapshotMeta?.entityNames?.[eid] ?? eid,
      });
      continue;
    }
    const action = translateSceneEntity(cap, eid, spec, changes, reasons);
    if (action) actions.push(action);
  }

  if (reasons.length > 0 || actions.length === 0) {
    if (reasons.length === 0) reasons.push({ code: 'scene_empty', entityId: haEntityId, targetName: name });
    return {
      kind: 'scene',
      haEntityId,
      haSourceId: scene.haSceneId,
      name,
      configReadable: true,
      status: 'stays_in_ha',
      changes,
      reasons,
      scene: null,
      summary: { triggers: [], conditions: [], steps: [], sceneActionCount: 0 },
    };
  }

  const id = allocateSceneId(index, haEntityId);
  const parsed = HouseSceneDefinitionSchema.safeParse({ id, name, actions });
  if (!parsed.success) {
    reasons.push({ code: 'validation_failed', entityId: haEntityId, targetName: name });
    return {
      kind: 'scene',
      haEntityId,
      haSourceId: scene.haSceneId,
      name,
      configReadable: true,
      status: 'stays_in_ha',
      changes,
      reasons,
      scene: null,
      summary: { triggers: [], conditions: [], steps: [], sceneActionCount: 0 },
    };
  }

  const sceneDef: HouseSceneDefinition = parsed.data;
  const allow = checkSceneAllowed(sceneDef, {
    ...index.allowlistLookup,
    phase: 'save',
    triggeredByAlarm: false,
  });
  if (!allow.allowed) {
    const failing = allow.actionIndex !== undefined ? sceneDef.actions[allow.actionIndex] : undefined;
    const cap = failing
      ? index.allowlistLookup.getCapability(failing.deviceId, failing.capabilityId)
      : undefined;
    reasons.push({
      code: 'allowlist_refused',
      allowlistCode: allow.nestedCode ?? allow.code,
      entityId: cap?.entityId ?? undefined,
      targetName: cap?.deviceName ?? name,
    });
    return {
      kind: 'scene',
      haEntityId,
      haSourceId: scene.haSceneId,
      name,
      configReadable: true,
      status: 'stays_in_ha',
      changes,
      reasons,
      scene: null,
      summary: { triggers: [], conditions: [], steps: [], sceneActionCount: 0 },
    };
  }

  return {
    kind: 'scene',
    haEntityId,
    haSourceId: scene.haSceneId,
    name,
    configReadable: true,
    status: changes.length > 0 ? 'can_move_with_changes' : 'can_move',
    changes,
    reasons,
    scene: sceneDef,
    summary: {
      triggers: [],
      conditions: [],
      steps: sceneDef.actions.map((a) => {
        const cap = index.allowlistLookup.getCapability(a.deviceId, a.capabilityId);
        return {
          kind: 'capability',
          targetName: cap?.deviceName ?? a.deviceId,
          actionKind: a.command.kind === 'door' ? a.command.command : a.command.kind,
          detail: formatCommandDetail(a.command),
        };
      }),
      sceneActionCount: sceneDef.actions.length,
    },
  };
}

export function formatCommandDetail(command: HouseActionCommand): string | undefined {
  switch (command.kind) {
    case 'turn_on': {
      const parts: string[] = [];
      if (command.brightness !== undefined) parts.push(`${command.brightness}%`);
      if (command.colorTempK !== undefined) parts.push(`${command.colorTempK}K`);
      if (command.rgb !== undefined) parts.push(`rgb(${command.rgb.join(',')})`);
      return parts.length > 0 ? parts.join(' · ') : undefined;
    }
    case 'set_brightness':
      return `${command.brightness}%`;
    case 'set_color_temp':
      return `${command.colorTempK}K`;
    case 'set_color':
      return `rgb(${command.rgb.join(',')})`;
    case 'set_cover': {
      if (command.position !== undefined) return `${command.position}%`;
      if (command.tilt !== undefined) return `tilt ${command.tilt}%`;
      return command.command;
    }
    case 'set_temperature':
      return `${command.temperature}°`;
    case 'set_climate_mode':
      return command.mode;
    case 'door':
      return command.command;
    case 'set_value':
      return String(command.value);
    default:
      return undefined;
  }
}
