/**
 * Translates Home Assistant scenes into Whombat `HouseSceneDefinition` objects and runs them
 * through the house automation safety allowlist (`checkSceneAllowed`).
 */
import {
  type HouseActionCommand,
  HouseSceneActionCommand as HouseSceneActionCommandSchema,
} from '../../domain/house.js';
import type { HouseHaChange, HouseHaReason, RawHaStoredScene } from '../../domain/house-ha-automations.js';
import type { HouseSceneId } from '../../ids.js';
import { checkCapabilityActionAllowed, checkSceneAllowed } from '../automations/allowlist.js';
import {
  type HouseAutomationCapabilityInfo,
  type HouseSceneDefinition,
  HouseSceneDefinition as HouseSceneDefinitionSchema,
  type HouseSceneTargetAction,
  MAX_SCENE_ACTIONS,
} from '../automations/model.js';
import { isCapabilityAllowedInScene, sceneActionFitsCapability } from '../scenes.js';
import { stablePreviewId } from './duration.js';
import { readHaLightValues } from './light-values.js';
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

function allocateSceneId(index: HouseHaLookupIndex, haEntityId: string): HouseSceneId {
  const existing = index.ctx.existingImports?.find(
    (imp) => imp.itemKind === 'scene' && imp.haEntityId.toLowerCase() === haEntityId.toLowerCase(),
  );
  if (existing) return existing.whombatId as HouseSceneId;
  if (index.ctx.allocateId) return index.ctx.allocateId('scene', haEntityId) as HouseSceneId;
  return stablePreviewId('hsc', haEntityId) as HouseSceneId;
}

type TranslatedSceneEntity =
  | { kind: 'scene_action'; action: HouseSceneTargetAction }
  | { kind: 'lock_step'; action: HouseSceneTargetAction };

function translateSceneEntity(
  cap: HouseAutomationCapabilityInfo,
  entityId: string,
  spec: unknown,
  index: HouseHaLookupIndex,
  changes: HouseHaChange[],
  reasons: HouseHaReason[],
): TranslatedSceneEntity | null {
  const rec = asRecord(spec);
  const rawState =
    typeof spec === 'string'
      ? spec.trim().toLowerCase()
      : typeof rec?.state === 'string'
        ? rec.state.trim().toLowerCase()
        : null;

  if (cap.kind === 'light') {
    if (rawState === 'off') {
      return {
        kind: 'scene_action',
        action: { deviceId: cap.deviceId, capabilityId: cap.capabilityId, command: { kind: 'turn_off' } },
      };
    }
    if (rawState === 'on' || (rawState === null && rec !== null)) {
      const read = readHaLightValues(rec ?? {}, 'scene', { allowRgbww: cap.meta.supportsWhite === true });
      if (!read.ok) {
        reasons.push({
          code: 'scene_unsupported_state',
          entityId,
          targetName: cap.deviceName,
          detail: read.detail,
        });
        return null;
      }
      const { brightness, rounded, colorTempK, rgb, white } = read.values;
      const cmd: Extract<HouseActionCommand, { kind: 'turn_on' }> = { kind: 'turn_on' };
      if (brightness !== undefined) cmd.brightness = brightness;
      if (colorTempK !== undefined) cmd.colorTempK = colorTempK;
      if (rgb) cmd.rgb = rgb;
      if (white !== undefined) cmd.white = white;
      if (rounded)
        changes.push({ code: 'brightness_rounded', entityId, targetName: cap.deviceName, ...rounded });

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
      return {
        kind: 'scene_action',
        action: { deviceId: cap.deviceId, capabilityId: cap.capabilityId, command: cmd },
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

  if (cap.kind === 'switch' || cap.kind === 'fan' || cap.kind === 'media') {
    if (rawState === 'on') {
      return {
        kind: 'scene_action',
        action: { deviceId: cap.deviceId, capabilityId: cap.capabilityId, command: { kind: 'turn_on' } },
      };
    }
    if (rawState === 'off') {
      return {
        kind: 'scene_action',
        action: { deviceId: cap.deviceId, capabilityId: cap.capabilityId, command: { kind: 'turn_off' } },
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

  if (cap.kind === 'cover') {
    const pos = finiteNum(rec?.position) ?? finiteNum(rec?.current_position);
    const tilt =
      finiteNum(rec?.tilt_position) ?? finiteNum(rec?.current_tilt_position) ?? finiteNum(rec?.tilt);
    if (pos !== null || tilt !== null) {
      return {
        kind: 'scene_action',
        action: {
          deviceId: cap.deviceId,
          capabilityId: cap.capabilityId,
          command: {
            kind: 'set_cover',
            ...(pos !== null ? { position: Math.max(0, Math.min(100, Math.round(pos))) } : {}),
            ...(tilt !== null ? { tilt: Math.max(0, Math.min(100, Math.round(tilt))) } : {}),
          },
        },
      };
    }
    if (rawState === 'open' || rawState === 'opening') {
      return {
        kind: 'scene_action',
        action: {
          deviceId: cap.deviceId,
          capabilityId: cap.capabilityId,
          command: { kind: 'set_cover', command: 'open' },
        },
      };
    }
    if (rawState === 'closed' || rawState === 'closing') {
      return {
        kind: 'scene_action',
        action: {
          deviceId: cap.deviceId,
          capabilityId: cap.capabilityId,
          command: { kind: 'set_cover', command: 'close' },
        },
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
          kind: 'scene_action',
          action: {
            deviceId: cap.deviceId,
            capabilityId: cap.capabilityId,
            command: { kind: 'set_climate_mode', mode: rawState.slice(0, 40) },
          },
        };
      }
      return {
        kind: 'scene_action',
        action: {
          deviceId: cap.deviceId,
          capabilityId: cap.capabilityId,
          command: { kind: 'set_temperature', temperature: temp },
        },
      };
    }
    if (rawState) {
      return {
        kind: 'scene_action',
        action: {
          deviceId: cap.deviceId,
          capabilityId: cap.capabilityId,
          command: { kind: 'set_climate_mode', mode: rawState.slice(0, 40) },
        },
      };
    }
    reasons.push({ code: 'scene_unsupported_state', entityId, targetName: cap.deviceName });
    return null;
  }

  if (cap.kind === 'lock') {
    // Whombat scenes never hold locks: allowed locking becomes a step in automations that use the scene;
    // unlocking is never automatic and stays for the owner.
    if (rawState === 'locked') {
      const action: HouseSceneTargetAction = {
        deviceId: cap.deviceId,
        capabilityId: cap.capabilityId,
        command: { kind: 'door', command: 'lock' },
      };
      const allow = checkCapabilityActionAllowed(action, {
        ...index.allowlistLookup,
        phase: 'save',
        triggeredByAlarm: false,
      });
      if (!allow.allowed) {
        reasons.push({
          code: 'allowlist_refused',
          allowlistCode: allow.code,
          entityId,
          deviceId: cap.deviceId,
          targetName: cap.deviceName,
        });
        return null;
      }
      return { kind: 'lock_step', action };
    }
    if (rawState === 'unlocked' || rawState === 'open') {
      reasons.push({
        code: 'allowlist_refused',
        allowlistCode: 'unlock_not_allowed',
        entityId,
        deviceId: cap.deviceId,
        targetName: cap.deviceName,
      });
      return null;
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
        kind: 'scene_action',
        action: {
          deviceId: cap.deviceId,
          capabilityId: cap.capabilityId,
          command: { kind: 'door', command: 'arm_home' },
        },
      };
    }
    if (rawState === 'armed_away') {
      return {
        kind: 'scene_action',
        action: {
          deviceId: cap.deviceId,
          capabilityId: cap.capabilityId,
          command: { kind: 'door', command: 'arm_away' },
        },
      };
    }
    if (rawState === 'armed_night') {
      return {
        kind: 'scene_action',
        action: {
          deviceId: cap.deviceId,
          capabilityId: cap.capabilityId,
          command: { kind: 'door', command: 'arm_night' },
        },
      };
    }
    if (rawState === 'disarmed') {
      return {
        kind: 'scene_action',
        action: {
          deviceId: cap.deviceId,
          capabilityId: cap.capabilityId,
          command: { kind: 'door', command: 'disarm' },
        },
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
      return {
        kind: 'scene_action',
        action: { deviceId: cap.deviceId, capabilityId: cap.capabilityId, command: { kind: 'turn_off' } },
      };
    }
    if (rawState === 'open' || rawState === 'on') {
      return {
        kind: 'scene_action',
        action: { deviceId: cap.deviceId, capabilityId: cap.capabilityId, command: { kind: 'turn_on' } },
      };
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

  const actions: HouseSceneTargetAction[] = [];
  const automationLockSteps: HouseSceneTargetAction[] = [];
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
    const translated = translateSceneEntity(cap, eid, spec, index, changes, reasons);
    if (!translated) continue;
    if (translated.kind === 'lock_step') automationLockSteps.push(translated.action);
    else actions.push(translated.action);
  }

  if (actions.length > MAX_SCENE_ACTIONS) {
    reasons.push({
      code: 'too_many_steps',
      entityId: haEntityId,
      targetName: name,
      detail: String(actions.length),
    });
  }

  if (reasons.length > 0) {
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

  // A lock-only HA scene cannot be kept as a Whombat scene, but an automation calling it runs its locks as steps.
  if (actions.length === 0 && automationLockSteps.length > 0) {
    reasons.push({ code: 'scene_locks_not_allowed', entityId: haEntityId, targetName: name });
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
      automationLockSteps,
      summary: {
        triggers: [],
        conditions: [],
        steps: automationLockSteps.map((a) => {
          const cap = index.allowlistLookup.getCapability(a.deviceId, a.capabilityId);
          return {
            kind: 'capability' as const,
            targetName: cap?.deviceName ?? a.deviceId,
            command: a.command,
          };
        }),
        sceneActionCount: 0,
      },
    };
  }

  if (actions.length === 0) {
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
      ...(cap ? { deviceId: cap.deviceId } : {}),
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

  // Whombat scenes hold everyday controls only (never doors, alarms, or valves).
  for (const target of sceneDef.actions) {
    const cap = index.allowlistLookup.getCapability(target.deviceId, target.capabilityId);
    const cmdParsed = HouseSceneActionCommandSchema.safeParse(target.command);
    if (
      !cap ||
      (cap.ownerSetClass && cap.deviceClass === 'door') ||
      !isCapabilityAllowedInScene(cap) ||
      !cmdParsed.success ||
      !sceneActionFitsCapability(cap.kind, cmdParsed.data)
    ) {
      reasons.push({
        code: 'scene_model_unsupported',
        entityId: cap?.entityId ?? undefined,
        ...(cap ? { deviceId: cap.deviceId } : {}),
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
  }

  if (automationLockSteps.length > 0) {
    const lockNames = [
      ...new Set(
        automationLockSteps.map(
          (a) => index.allowlistLookup.getCapability(a.deviceId, a.capabilityId)?.deviceName ?? a.deviceId,
        ),
      ),
    ];
    changes.push({
      code: 'scene_locks_to_steps',
      entityId: haEntityId,
      targetName: name,
      names: lockNames.slice(0, 12),
    });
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
    ...(automationLockSteps.length > 0 ? { automationLockSteps } : {}),
    summary: {
      triggers: [],
      conditions: [],
      steps: sceneDef.actions.map((a) => {
        const cap = index.allowlistLookup.getCapability(a.deviceId, a.capabilityId);
        return {
          kind: 'capability' as const,
          targetName: cap?.deviceName ?? a.deviceId,
          command: a.command,
          ...(a.durationSeconds ? { durationSeconds: a.durationSeconds } : {}),
        };
      }),
      sceneActionCount: sceneDef.actions.length,
    },
  };
}
