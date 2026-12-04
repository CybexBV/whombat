/**
 * Top-level pure Home Assistant -> Whombat House translator for automations, scripts, scenes, and
 * helpers. Translates in dependency order (helpers -> scenes -> scripts -> automations) and enforces
 * `checkHouseAutomationAllowed`, `checkHouseSequenceAllowed`, `checkSceneAllowed`, and structural
 * validation on every candidate program.
 */
import type {
  HouseHaChange,
  HouseHaMigrationSnapshot,
  HouseHaReason,
  RawHaStoredAutomation,
  RawHaStoredScript,
} from '../../domain/house-ha-automations.js';
import {
  automationHasOnlyAlarmTriggers,
  checkHouseAutomationAction,
  checkHouseAutomationAllowed,
  checkHouseSequenceAllowed,
  type HouseAllowlistCheckContext,
} from '../automations/allowlist.js';
import { referencedTriggerIds, stripUnusedTriggerIds } from '../automations/extended.js';
import {
  DEFAULT_MAX_RUNS_PER_HOUR,
  type HouseAutomationCapabilityInfo,
  type HouseAutomationCondition,
  type HouseAutomationMode,
  type HouseAutomationProgram,
  HouseAutomationProgram as HouseAutomationProgramSchema,
  type HouseAutomationStep,
  type HouseSequenceDefinition,
  HouseSequenceDefinition as HouseSequenceDefinitionSchema,
  type HouseSequenceId,
  type HouseValidationProblem,
  nestedStepLists,
  validateHouseAutomationStructure,
  validateHouseSequenceStructure,
} from '../automations/model.js';
import { stablePreviewId } from './duration.js';
import { translateHaHelper } from './helpers-translator.js';
import { translateHaScene } from './scenes-translator.js';
import { summarizeHouseProgram, summarizeHouseSequence } from './summarize.js';
import { translateHaConditions } from './translate-conditions.js';
import { noteScriptsWaitingForGood, settleStartedScripts, translateHaActions } from './translate-steps.js';
import { asRecord, type TriggerConditionCollector, translateHaTriggers } from './translate-triggers.js';
import {
  buildHouseHaLookupIndex,
  type HouseHaLookupIndex,
  type HouseHaTranslationContext,
  type TranslatedHaAutomation,
  type TranslatedHaBundle,
  type TranslatedHaHelper,
  type TranslatedHaScene,
  type TranslatedHaScript,
} from './types.js';

function dedupeReasons(reasons: readonly HouseHaReason[]): HouseHaReason[] {
  const seen = new Set<string>();
  const out: HouseHaReason[] = [];
  for (const r of reasons) {
    const key = `${r.code}|${r.allowlistCode ?? ''}|${r.entityId ?? ''}|${r.service ?? ''}|${r.platform ?? ''}|${r.blueprintPath ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}

function dedupeChanges(changes: readonly HouseHaChange[]): HouseHaChange[] {
  const seen = new Set<string>();
  const out: HouseHaChange[] = [];
  for (const ch of changes) {
    const key = `${ch.code}|${ch.entityId ?? ''}|${ch.from ?? ''}|${ch.to ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ch);
  }
  return out;
}

/**
 * The device of the step the safety check refused, looking inside branches and loops: the first step there that the
 * check refuses on its own.
 */
function refusedCapability(
  step: HouseAutomationStep | undefined,
  ctx: HouseAllowlistCheckContext,
): HouseAutomationCapabilityInfo | undefined {
  if (!step) return undefined;
  if (step.kind === 'capability') return ctx.getCapability(step.deviceId, step.capabilityId);
  for (const list of nestedStepLists(step)) {
    const refused = list.steps.find((child) => !checkHouseAutomationAction(child, ctx).allowed);
    if (refused) return refusedCapability(refused, ctx);
  }
  return undefined;
}

/** A structural problem as a reason: steps and scripts nested too deep, or calling each other, are a safety refusal. */
function structureReason(p: HouseValidationProblem): HouseHaReason {
  if (p.code === 'condition_depth_exceeded') return { code: 'condition_depth_exceeded', detail: p.code };
  if (p.code === 'sequence_cycle' || p.code === 'sequence_depth_exceeded') {
    return { code: 'allowlist_refused', allowlistCode: p.code, detail: p.code };
  }
  return { code: 'validation_failed', detail: p.code };
}

/** Every helper an automation or script uses becomes Whombat's own copy; that is a change worth naming. */
function noteHelperCopies(c: TriggerConditionCollector): void {
  for (const dep of c.dependencies.values()) {
    if (dep.kind !== 'helper') continue;
    const helper = c.index.helperByEntityId.get(dep.haEntityId);
    if (!helper?.definition) continue;
    c.changes.push({ code: 'helper_copied', entityId: dep.haEntityId, targetName: helper.name });
  }
}

function translateMode(
  rawMode: unknown,
  changes: HouseHaChange[],
): { mode: HouseAutomationMode; sourceMode: string | null } {
  const sourceMode = typeof rawMode === 'string' ? rawMode.trim().toLowerCase() : null;
  if (!sourceMode || sourceMode === 'single') return { mode: 'ignore', sourceMode: sourceMode ?? 'single' };
  if (sourceMode === 'restart') return { mode: 'restart', sourceMode: 'restart' };
  changes.push({ code: 'mode_simplified', from: sourceMode, to: 'ignore' });
  return { mode: 'ignore', sourceMode };
}

function allocateScriptId(index: HouseHaLookupIndex, haEntityId: string): HouseSequenceId {
  const existing = index.ctx.existingImports?.find(
    (imp) => imp.itemKind === 'script' && imp.haEntityId.toLowerCase() === haEntityId.toLowerCase(),
  );
  if (existing) return existing.whombatId as HouseSequenceId;
  if (index.ctx.allocateId) return index.ctx.allocateId('script', haEntityId) as HouseSequenceId;
  return stablePreviewId('hsq', haEntityId) as HouseSequenceId;
}

/** Translates one Home Assistant script into a Whombat `HouseSequenceDefinition`. */
export function translateHaScript(script: RawHaStoredScript, index: HouseHaLookupIndex): TranslatedHaScript {
  const haEntityId = script.entityId.trim().toLowerCase();
  const name = script.alias.trim().slice(0, 120) || haEntityId;
  const cfg = asRecord(script.config);

  if (!script.configReadable || !cfg) {
    return {
      kind: 'script',
      haEntityId,
      haSourceId: null,
      name,
      configReadable: false,
      sourceMode: null,
      status: 'stays_in_ha',
      changes: [],
      reasons: [{ code: 'config_unreadable', entityId: haEntityId, targetName: name }],
      sequence: null,
      dependencies: [],
      summary: { triggers: [], conditions: [], steps: [] },
    };
  }

  const bp = asRecord(cfg.use_blueprint);
  if (bp && !('sequence' in cfg)) {
    return {
      kind: 'script',
      haEntityId,
      haSourceId: null,
      name,
      configReadable: true,
      sourceMode: null,
      status: 'stays_in_ha',
      changes: [],
      reasons: [
        {
          code: 'blueprint_not_expandable',
          entityId: haEntityId,
          targetName: name,
          blueprintPath: typeof bp.path === 'string' ? bp.path.slice(0, 256) : undefined,
        },
      ],
      sequence: null,
      dependencies: [],
      summary: { triggers: [], conditions: [], steps: [] },
    };
  }

  const collector: TriggerConditionCollector = {
    index,
    changes: [],
    reasons: [],
    dependencies: new Map(),
    startedScripts: new Set(),
    allowTriggerDevice: false,
  };

  const { mode, sourceMode } = translateMode(cfg.mode, collector.changes);
  const steps = translateHaActions(cfg.sequence, collector, { allowConditionLift: false });
  settleStartedScripts(steps, collector);
  noteScriptsWaitingForGood(steps, collector);
  noteHelperCopies(collector);

  const reasons = dedupeReasons(collector.reasons);
  const changes = dedupeChanges(collector.changes);
  const dependencies = [...collector.dependencies.values()];

  if (reasons.length > 0 || steps.length === 0) {
    if (reasons.length === 0) reasons.push({ code: 'empty_actions', entityId: haEntityId, targetName: name });
    return {
      kind: 'script',
      haEntityId,
      haSourceId: null,
      name,
      configReadable: true,
      sourceMode,
      status: 'stays_in_ha',
      changes,
      reasons,
      sequence: null,
      dependencies,
      summary: { triggers: [], conditions: [], steps: [] },
    };
  }

  const id = allocateScriptId(index, haEntityId);
  const parsed = HouseSequenceDefinitionSchema.safeParse({
    id,
    name,
    revision: 1,
    mode,
    maxRunsPerHour: DEFAULT_MAX_RUNS_PER_HOUR,
    steps,
  });
  if (!parsed.success) {
    return {
      kind: 'script',
      haEntityId,
      haSourceId: null,
      name,
      configReadable: true,
      sourceMode,
      status: 'stays_in_ha',
      changes,
      reasons: [{ code: 'validation_failed', entityId: haEntityId, targetName: name }],
      sequence: null,
      dependencies,
      summary: { triggers: [], conditions: [], steps: [] },
    };
  }

  const sequence: HouseSequenceDefinition = parsed.data;
  const structProblems = validateHouseSequenceStructure(sequence, (seqId) =>
    index.allowlistLookup.getSequence?.(seqId),
  );
  if (structProblems.length > 0) {
    return {
      kind: 'script',
      haEntityId,
      haSourceId: null,
      name,
      configReadable: true,
      sourceMode,
      status: 'stays_in_ha',
      changes,
      reasons: structProblems.map(structureReason),
      sequence: null,
      dependencies,
      summary: { triggers: [], conditions: [], steps: [] },
    };
  }

  const allow = checkHouseSequenceAllowed(sequence, index.allowlistLookup);
  if (!allow.allowed) {
    const failing = allow.actionIndex !== undefined ? sequence.steps[allow.actionIndex] : undefined;
    const cap = refusedCapability(failing, {
      ...index.allowlistLookup,
      phase: 'save',
      triggeredByAlarm: false,
    });
    return {
      kind: 'script',
      haEntityId,
      haSourceId: null,
      name,
      configReadable: true,
      sourceMode,
      status: 'stays_in_ha',
      changes,
      reasons: [
        {
          code: 'allowlist_refused',
          allowlistCode: allow.nestedCode ?? allow.code,
          entityId: cap?.entityId ?? undefined,
          ...(cap ? { deviceId: cap.deviceId } : {}),
          targetName: cap?.deviceName ?? name,
        },
      ],
      sequence: null,
      dependencies,
      summary: { triggers: [], conditions: [], steps: [] },
    };
  }

  return {
    kind: 'script',
    haEntityId,
    haSourceId: null,
    name,
    configReadable: true,
    sourceMode,
    status: changes.length > 0 ? 'can_move_with_changes' : 'can_move',
    changes,
    reasons: [],
    sequence,
    dependencies,
    summary: summarizeHouseSequence(sequence, index),
  };
}

/** Translates one Home Assistant automation config into a Whombat `HouseAutomationProgram` proposal. */
export function translateHaAutomation(
  automation: RawHaStoredAutomation,
  index: HouseHaLookupIndex,
): TranslatedHaAutomation {
  const haEntityId = automation.entityId.trim().toLowerCase();
  const name = automation.alias.trim().slice(0, 120) || haEntityId;
  const cfg = asRecord(automation.config);
  const haSourceId =
    automation.haAutomationId ??
    (typeof cfg?.id === 'string' && cfg.id.trim() ? cfg.id.trim().slice(0, 256) : null);

  if (!automation.configReadable || !cfg) {
    return {
      kind: 'automation',
      haEntityId,
      haSourceId,
      name,
      haEnabled: automation.enabled,
      configReadable: false,
      sourceMode: null,
      status: 'stays_in_ha',
      changes: [],
      reasons: [{ code: 'config_unreadable', entityId: haEntityId, targetName: name }],
      program: null,
      dependencies: [],
      summary: { triggers: [], conditions: [], steps: [] },
    };
  }

  // Unexpanded blueprint (`use_blueprint` without expanded triggers/actions).
  const bp = asRecord(cfg.use_blueprint);
  const rawTriggers = cfg.triggers ?? cfg.trigger;
  const rawConditions = cfg.conditions ?? cfg.condition;
  const rawActions = cfg.actions ?? cfg.action;

  if (bp && (rawTriggers === undefined || rawActions === undefined)) {
    return {
      kind: 'automation',
      haEntityId,
      haSourceId,
      name,
      haEnabled: automation.enabled,
      configReadable: true,
      sourceMode: typeof cfg.mode === 'string' ? cfg.mode : null,
      status: 'stays_in_ha',
      changes: [],
      reasons: [
        {
          code: 'blueprint_not_expandable',
          entityId: haEntityId,
          targetName: name,
          blueprintPath: typeof bp.path === 'string' ? bp.path.slice(0, 256) : undefined,
        },
      ],
      program: null,
      dependencies: [],
      summary: { triggers: [], conditions: [], steps: [] },
    };
  }

  const collector: TriggerConditionCollector = {
    index,
    changes: [],
    reasons: [],
    dependencies: new Map(),
    startedScripts: new Set(),
    allowTriggerDevice: false,
  };

  const { mode, sourceMode } = translateMode(cfg.mode, collector.changes);
  const rawTranslatedTriggers = translateHaTriggers(rawTriggers, collector, { includeDefaultIds: true });
  collector.allowTriggerDevice =
    collector.reasons.length === 0 &&
    rawTranslatedTriggers.length > 0 &&
    rawTranslatedTriggers.every((t) => t.kind === 'state' || t.kind === 'numeric' || t.kind === 'event');
  const conditions: HouseAutomationCondition[] = translateHaConditions(rawConditions, collector);
  const steps = translateHaActions(rawActions, collector, {
    allowConditionLift: true,
    liftedConditions: conditions,
  });
  // Keep a trigger's id only when some condition references it; dropping unused ids keeps plan cards clean
  // and keeps automations without trigger checks readable by older apps.
  const triggers = stripUnusedTriggerIds(rawTranslatedTriggers, referencedTriggerIds({ conditions, steps }));
  settleStartedScripts(steps, collector);
  noteScriptsWaitingForGood(steps, collector);
  noteHelperCopies(collector);
  if (cfg.initial_state === true || cfg.initial_state === 'true' || cfg.initial_state === 'on') {
    // Home Assistant turns its original back on at every restart, even after it was switched off for this one.
    collector.changes.push({ code: 'ha_turns_it_back_on', entityId: haEntityId, targetName: name });
  } else if (cfg.initial_state === false || cfg.initial_state === 'false' || cfg.initial_state === 'off') {
    // Home Assistant switches its original off at every restart; once on, Whombat's stays on.
    collector.changes.push({ code: 'ha_starts_it_off', entityId: haEntityId, targetName: name });
  }

  const reasons = dedupeReasons(collector.reasons);
  const changes = dedupeChanges(collector.changes);
  const dependencies = [...collector.dependencies.values()];

  if (reasons.length > 0 || triggers.length === 0 || steps.length === 0) {
    if (reasons.length === 0) {
      if (triggers.length === 0)
        reasons.push({ code: 'empty_triggers', entityId: haEntityId, targetName: name });
      if (steps.length === 0) reasons.push({ code: 'empty_actions', entityId: haEntityId, targetName: name });
    }
    return {
      kind: 'automation',
      haEntityId,
      haSourceId,
      name,
      haEnabled: automation.enabled,
      configReadable: true,
      sourceMode,
      status: 'stays_in_ha',
      changes,
      reasons,
      program: null,
      dependencies,
      summary: { triggers: [], conditions: [], steps: [] },
    };
  }

  const parsed = HouseAutomationProgramSchema.safeParse({
    revision: 1,
    triggers,
    conditions,
    steps,
    mode,
    maxRunsPerHour: DEFAULT_MAX_RUNS_PER_HOUR,
  });
  if (!parsed.success) {
    return {
      kind: 'automation',
      haEntityId,
      haSourceId,
      name,
      haEnabled: automation.enabled,
      configReadable: true,
      sourceMode,
      status: 'stays_in_ha',
      changes,
      reasons: [{ code: 'validation_failed', entityId: haEntityId, targetName: name }],
      program: null,
      dependencies,
      summary: { triggers: [], conditions: [], steps: [] },
    };
  }

  const program: HouseAutomationProgram = parsed.data;
  const structProblems = validateHouseAutomationStructure(program, (seqId) =>
    index.allowlistLookup.getSequence?.(seqId),
  );
  if (structProblems.length > 0) {
    return {
      kind: 'automation',
      haEntityId,
      haSourceId,
      name,
      haEnabled: automation.enabled,
      configReadable: true,
      sourceMode,
      status: 'stays_in_ha',
      changes,
      reasons: structProblems.map(structureReason),
      program: null,
      dependencies,
      summary: { triggers: [], conditions: [], steps: [] },
    };
  }

  // Enforce HOU-40 safety allowlist across the whole program (including alarm-only siren rules and climate limits).
  const allow = checkHouseAutomationAllowed(program, index.allowlistLookup);
  if (!allow.allowed) {
    const failing = allow.actionIndex !== undefined ? program.steps[allow.actionIndex] : undefined;
    const cap = refusedCapability(failing, {
      ...index.allowlistLookup,
      phase: 'save',
      triggeredByAlarm: automationHasOnlyAlarmTriggers(program, index.allowlistLookup),
    });
    return {
      kind: 'automation',
      haEntityId,
      haSourceId,
      name,
      haEnabled: automation.enabled,
      configReadable: true,
      sourceMode,
      status: 'stays_in_ha',
      changes,
      reasons: [
        {
          code: 'allowlist_refused',
          allowlistCode: allow.nestedCode ?? allow.code,
          entityId: cap?.entityId ?? undefined,
          ...(cap ? { deviceId: cap.deviceId } : {}),
          targetName: cap?.deviceName ?? name,
        },
      ],
      program: null,
      dependencies,
      summary: summarizeHouseProgram(program, index),
    };
  }

  return {
    kind: 'automation',
    haEntityId,
    haSourceId,
    name,
    haEnabled: automation.enabled,
    configReadable: true,
    sourceMode,
    status: changes.length > 0 ? 'can_move_with_changes' : 'can_move',
    changes,
    reasons: [],
    program,
    dependencies,
    summary: summarizeHouseProgram(program, index),
  };
}

/**
 * Translates a full Home Assistant migration snapshot in dependency order:
 * 1. Helpers (`input_boolean`, `input_number`, `input_select`, `timer`, …)
 * 2. Scenes (validated through `checkSceneAllowed`)
 * 3. Scripts -> Named sequences (multi-pass so scripts calling other scripts resolve cleanly)
 * 4. Automations -> `HouseAutomationProgram`s (checked through `checkHouseAutomationAllowed`)
 */
export function translateHaMigrationSnapshot(
  snapshot: HouseHaMigrationSnapshot,
  ctx: HouseHaTranslationContext,
): TranslatedHaBundle {
  const index = buildHouseHaLookupIndex({
    ...ctx,
    snapshotMeta: ctx.snapshotMeta ?? {
      areaNames: snapshot.areaNames,
      areaFloorIds: snapshot.areaFloorIds,
      areaLabels: snapshot.areaLabels,
      entityNames: snapshot.entityNames,
      entityAreaIds: snapshot.entityAreaIds,
      entityLabels: snapshot.entityLabels,
      deviceLabels: snapshot.deviceLabels,
      entityRegistryIds: snapshot.entityRegistryIds,
      missingParts: snapshot.missingParts,
    },
  });

  // 1. Helpers
  const helpers: TranslatedHaHelper[] = [];
  for (const h of snapshot.helpers) {
    const tr = translateHaHelper(h, index.ctx);
    helpers.push(tr);
    index.helperByEntityId.set(tr.haEntityId, tr);
    if (tr.definition) index.helperById.set(tr.definition.id, tr);
  }

  // 2. Scenes
  const scenes: TranslatedHaScene[] = [];
  for (const sc of snapshot.scenes) {
    const tr = translateHaScene(sc, index);
    scenes.push(tr);
    index.sceneByEntityId.set(tr.haEntityId, tr);
    if (tr.scene) index.sceneById.set(tr.scene.id, tr);
  }

  // 3. Scripts (up to 4 fixpoint passes so scripts referencing other scripts resolve regardless of order)
  let scripts: TranslatedHaScript[] = [];
  for (let pass = 0; pass < 4; pass++) {
    let resolvedCount = 0;
    const nextScripts: TranslatedHaScript[] = [];
    for (const s of snapshot.scripts) {
      const tr = translateHaScript(s, index);
      nextScripts.push(tr);
      const prev = index.scriptByEntityId.get(tr.haEntityId);
      index.scriptByEntityId.set(tr.haEntityId, tr);
      if (tr.sequence) {
        index.scriptById.set(tr.sequence.id, tr);
        if (!prev?.sequence) resolvedCount++;
      }
    }
    scripts = nextScripts;
    if (resolvedCount === 0 && pass > 0) break;
  }

  // 4. Automations
  const automations: TranslatedHaAutomation[] = [];
  const automationByEntityId = new Map<string, TranslatedHaAutomation>();
  for (const a of snapshot.automations) {
    const tr = translateHaAutomation(a, index);
    automations.push(tr);
    automationByEntityId.set(tr.haEntityId, tr);
  }

  // A helper brought over is a copy: what stays in Home Assistant and uses it keeps using Home Assistant's own.
  for (const helper of helpers) {
    if (!helper.definition) continue;
    const users = [...automations, ...scripts]
      .filter(
        (item) =>
          item.status === 'stays_in_ha' && item.dependencies.some((d) => d.haEntityId === helper.haEntityId),
      )
      .map((item) => item.name)
      .sort((a, b) => a.localeCompare(b));
    helper.changes.push({
      code: 'helper_copied',
      entityId: helper.haEntityId,
      targetName: helper.name,
      ...(users.length > 0 ? { names: users.slice(0, 12) } : {}),
    });
    if (helper.status === 'can_move') helper.status = 'can_move_with_changes';
  }

  helpers.sort((a, b) => a.name.localeCompare(b.name) || a.haEntityId.localeCompare(b.haEntityId));
  scenes.sort((a, b) => a.name.localeCompare(b.name) || a.haEntityId.localeCompare(b.haEntityId));
  scripts.sort((a, b) => a.name.localeCompare(b.name) || a.haEntityId.localeCompare(b.haEntityId));
  automations.sort((a, b) => a.name.localeCompare(b.name) || a.haEntityId.localeCompare(b.haEntityId));

  return {
    helpers,
    scenes,
    scripts,
    automations,
    helperByEntityId: index.helperByEntityId,
    sceneByEntityId: index.sceneByEntityId,
    scriptByEntityId: index.scriptByEntityId,
    automationByEntityId,
  };
}
