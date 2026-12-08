/**
 * Stateful Home API 2.1 rules & scenes backend for `startFakeHomeBoxV2` integration tests.
 *
 * Validates devices, writable controls and ranges, writes plain sentences (`says`) in English or Dutch, holds drafts
 * for 24 hours without mutating saved rules/scenes, saves new rules switched OFF (`on: false`) and changed rules
 * keeping their switch, and records every call so tests can prove no agent call ever saved or switched a rule on.
 */
import { randomInt } from 'node:crypto';
import {
  type AppFrame,
  type HomeError,
  type Lang,
  type LinkFrame,
  type RuleBody,
  type RuleDetail,
  type RuleDraft,
  type RuleDraftId,
  RuleDraftInput,
  type RuleId,
  type RuleRow,
  RuleSaveInput,
  RuleSwitchInput,
  type SceneDraft,
  SceneDraftInput,
  type SceneId,
  type SceneRow,
  type ValueRange,
} from '@whombat/home-api/v2';
import { CALL_EXAMPLES, RULE_IDS } from '@whombat/home-api/v2/examples';
import type { z } from 'zod';

type SceneDraftData = z.output<typeof SceneDraft>;

type CallResult = Extract<AppFrame, { t: 'result' }>['result'];

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
function randomId(prefix: 'hr' | 'hs' | 'hd'): string {
  let out = `${prefix}_`;
  for (let i = 0; i < 16; i++) out += BASE32[randomInt(0, BASE32.length)] ?? 'a';
  return out;
}

interface DeviceControlSpec {
  readonly room: string;
  readonly name: string;
  readonly writable: boolean;
  readonly range?: ValueRange;
}

/** Known controls in the test home, with writable flags and allowed ranges. */
const CONTROLS: Record<string, DeviceControlSpec> = {
  'living-room-blind-left.closed': {
    room: 'living-room',
    name: 'left blind',
    writable: true,
    range: { kind: 'number', min: 0, max: 100, step: 1, unit: '%' },
  },
  'hall-ceiling.on': {
    room: 'hall',
    name: 'hall light',
    writable: true,
    range: { kind: 'on' },
  },
  'kitchen-ceiling.on': {
    room: 'kitchen',
    name: 'kitchen ceiling light',
    writable: true,
    range: { kind: 'on' },
  },
  'kitchen-island.brightness': {
    room: 'kitchen',
    name: 'kitchen island light',
    writable: true,
    range: { kind: 'number', min: 0, max: 100, step: 1, unit: '%' },
  },
  'kitchen-table.on': {
    room: 'kitchen',
    name: 'dining table light',
    writable: true,
    range: { kind: 'on' },
  },
  'kitchen-thermostat.temperature': {
    room: 'kitchen',
    name: 'kitchen temperature',
    writable: false,
  },
};

function validateSetStep(
  device: string,
  control: string,
  value: boolean | number | string,
): HomeError | null {
  const valueId = `${device}.${control}`;
  const spec = CONTROLS[valueId];
  if (!spec) {
    const knownDevice = Object.keys(CONTROLS).some((k) => k.startsWith(`${device}.`));
    return knownDevice ? { code: 'not_found', what: 'value' } : { code: 'not_found', what: 'device' };
  }
  if (!spec.writable || !spec.range) {
    return { code: 'not_controllable', value: valueId, why: 'read_only' };
  }
  const range = spec.range;
  if (range.kind === 'on' || range.kind === 'open') {
    if (typeof value !== 'boolean') return { code: 'out_of_range', value: valueId, range };
  } else if (range.kind === 'number') {
    if (typeof value !== 'number' || value < range.min || value > range.max) {
      return { code: 'out_of_range', value: valueId, range };
    }
  } else if (range.kind === 'state') {
    if (typeof value !== 'string' || !range.states.includes(value)) {
      return { code: 'out_of_range', value: valueId, range };
    }
  }
  return null;
}

function sentenceForRule(name: string, body: RuleBody, lang: Lang): string {
  if (body.kind === 'program') {
    return lang === 'nl'
      ? `Programma ${name} draait op de Home-box.`
      : `Program ${name} runs on the Home box.`;
  }
  const firstDo = body.do[0];
  if (firstDo?.do === 'set') {
    const spec = CONTROLS[`${firstDo.device}.${firstDo.control}`];
    const target = spec?.name ?? firstDo.device;
    const val =
      typeof firstDo.value === 'boolean'
        ? firstDo.value
          ? lang === 'nl'
            ? 'aan'
            : 'on'
          : lang === 'nl'
            ? 'uit'
            : 'off'
        : `${firstDo.value} %`;
    return lang === 'nl'
      ? `Voor ${name} zet Home ${target} op ${val}.`
      : `For ${name}, Home sets the ${target} to ${val}.`;
  }
  return lang === 'nl' ? `${name} draait volgens zijn stappen.` : `${name} runs its steps on the Home box.`;
}

function sentenceForScene(
  sets: readonly { device: string; control: string; value: boolean | number | string }[],
  lang: Lang,
): string {
  const parts = sets.map((s) => {
    const spec = CONTROLS[`${s.device}.${s.control}`];
    const target = spec?.name ?? s.device;
    const val =
      typeof s.value === 'boolean'
        ? s.value
          ? lang === 'nl'
            ? 'aan'
            : 'on'
          : lang === 'nl'
            ? 'uit'
            : 'off'
        : `${s.value} %`;
    return `${target} ${val}`;
  });
  return lang === 'nl' ? `Zet ${parts.join(' en ')}.` : `Sets ${parts.join(' and ')}.`;
}

export interface FakeHomeRulesBackend {
  readonly rules: Map<RuleId, RuleDetail>;
  readonly scenes: Map<SceneId, SceneRow>;
  readonly ruleDrafts: Map<RuleDraftId, RuleDraft>;
  readonly sceneDrafts: Map<RuleDraftId, SceneDraftData>;
  readonly calls: Array<{ channel: 'link' | 'app'; call: string; lang: Lang }>;
  onLinkAsk(
    frame: Extract<LinkFrame, { t: 'ask' }>,
    link: { readonly person: string; readonly role: string },
  ): CallResult;
  onAppCall(
    frame: Extract<AppFrame, { t: 'call' }>,
    session: { readonly person: string; readonly name: string; readonly role: string },
  ): CallResult;
}

export function createFakeHomeRulesBackend(): FakeHomeRulesBackend {
  const rules = new Map<RuleId, RuleDetail>();
  const scenes = new Map<SceneId, SceneRow>();
  const ruleDrafts = new Map<RuleDraftId, RuleDraft>();
  const sceneDrafts = new Map<RuleDraftId, SceneDraftData>();
  const calls: Array<{ channel: 'link' | 'app'; call: string; lang: Lang }> = [];

  // Seed initial rules and scenes from the Home API 2.1 canonical examples.
  const livingSunRow = structuredClone(CALL_EXAMPLES.rules.output.rules[0]) as unknown as RuleRow;
  const livingSunRule: RuleDetail = {
    ...livingSunRow,
    rule: RULE_IDS.livingSun,
    name: 'Afternoon sun',
    on: true,
    body: {
      kind: 'steps',
      when: [{ on: 'value', value: 'sun.azimuth', test: { is: 'above', than: 200 } }],
      onlyIf: [],
      do: [{ do: 'set', device: 'living-room-blind-left', control: 'closed', value: 80 }],
      until: null,
    },
    settings: [],
    runs: [],
  };
  rules.set(RULE_IDS.livingSun, livingSunRule);
  const energyRule = structuredClone(CALL_EXAMPLES.rule.output) as unknown as RuleDetail;
  rules.set(energyRule.rule, energyRule);
  const initialScene = structuredClone(CALL_EXAMPLES.scenes.output.scenes[0]) as unknown as SceneRow;
  scenes.set(initialScene.scene, initialScene);

  const rowOf = (r: RuleDetail): RuleRow => {
    const { body: _b, settings: _s, runs: _r, ...rest } = r;
    return rest;
  };

  const handle = (
    channel: 'link' | 'app',
    call: string,
    input: unknown,
    lang: Lang,
    actor: { who: 'agent' | 'person'; name: string },
  ): CallResult => {
    calls.push({ channel, call, lang });
    switch (call) {
      case 'overview':
        return { ok: true, output: CALL_EXAMPLES.overview.output };
      case 'room':
        return { ok: true, output: CALL_EXAMPLES.room.output };
      case 'devices':
        return { ok: true, output: CALL_EXAMPLES.devices.output };
      case 'device':
        return { ok: true, output: CALL_EXAMPLES.device.output };
      case 'rules': {
        const room = (input as { room?: string }).room;
        const list = [...rules.values()].filter((r) => !room || r.rooms.includes(room)).map(rowOf);
        return { ok: true, output: { rules: list, total: list.length, next: null } };
      }
      case 'rule': {
        const id = (input as { rule: RuleId }).rule;
        const found = rules.get(id);
        return found
          ? { ok: true, output: found }
          : { ok: false, error: { code: 'not_found', what: 'rule' } };
      }
      case 'rules.runs': {
        const id = (input as { rule: RuleId }).rule;
        if (!rules.has(id)) return { ok: false, error: { code: 'not_found', what: 'rule' } };
        return { ok: true, output: CALL_EXAMPLES['rules.runs'].output };
      }
      case 'scenes': {
        const room = (input as { room?: string }).room;
        const list = [...scenes.values()].filter((s) => !room || s.room === room);
        return { ok: true, output: { scenes: list, total: list.length, next: null } };
      }
      case 'rules.draft': {
        const parsed = RuleDraftInput.safeParse(input);
        if (!parsed.success) return { ok: false, error: { code: 'invalid_input', paths: ['body'] } };
        const data = parsed.data;
        const existing = data.rule ? rules.get(data.rule) : undefined;
        if (data.rule && !existing) return { ok: false, error: { code: 'not_found', what: 'rule' } };
        const sets: string[] = [];
        const rooms = new Set<string>();
        if (data.body.kind === 'steps') {
          const allSteps = [...data.body.do, ...(data.body.until?.do ?? [])];
          for (const step of allSteps) {
            if (step.do === 'set') {
              const err = validateSetStep(step.device, step.control, step.value);
              if (err) return { ok: false, error: err };
              const valueId = `${step.device}.${step.control}`;
              if (!sets.includes(valueId)) sets.push(valueId);
              const spec = CONTROLS[valueId];
              if (spec) rooms.add(spec.room);
            } else if (step.do === 'scene') {
              const sc = scenes.get(step.scene);
              if (!sc) return { ok: false, error: { code: 'not_found', what: 'scene' } };
              if (sc.room) rooms.add(sc.room);
              for (const s of sc.sets) {
                const valueId = `${s.device}.${s.control}`;
                if (!sets.includes(valueId)) sets.push(valueId);
              }
            }
          }
        }
        const draftId = randomId('hd') as RuleDraftId;
        const draft: RuleDraft = {
          draft: draftId,
          rule: existing ? existing.rule : null,
          name: data.name,
          says: sentenceForRule(data.name, data.body, lang),
          body: data.body,
          rooms: [...rooms],
          sets,
          takesOver: data.takesOver.map((entity) => ({
            entity,
            name: entity.replace(/^automation\./, '').replace(/_/g, ' '),
            state: 'on',
            switched: null,
          })),
          willBe: existing ? (existing.on ? 'on' : 'off') : 'off',
          by: { who: actor.who, name: actor.name },
          until: new Date(Date.now() + 24 * 3600_000).toISOString(),
        };
        ruleDrafts.set(draftId, draft);
        return { ok: true, output: draft };
      }
      case 'rules.save': {
        const parsed = RuleSaveInput.safeParse(input);
        if (!parsed.success) return { ok: false, error: { code: 'invalid_input', paths: ['draft'] } };
        const draft = ruleDrafts.get(parsed.data.draft);
        if (!draft) return { ok: false, error: { code: 'not_found', what: 'draft' } };
        ruleDrafts.delete(parsed.data.draft);
        const nowIso = new Date().toISOString();
        const existing = draft.rule ? rules.get(draft.rule) : undefined;
        const ruleId = existing ? existing.rule : (randomId('hr') as RuleId);
        const saved: RuleDetail = {
          rule: ruleId,
          name: draft.name,
          says: draft.says,
          // New rules ALWAYS start off; changes keep their switch (HOM-98).
          on: existing ? existing.on : false,
          kind: draft.body.kind,
          rooms: draft.rooms,
          sets: draft.sets,
          takesOver: draft.takesOver,
          lastRun: existing ? existing.lastRun : null,
          problem: null,
          made: existing ? existing.made : { by: actor.name, at: nowIso },
          changed: { by: actor.name, at: nowIso },
          body: draft.body,
          settings: existing ? existing.settings : [],
          runs: existing ? existing.runs : [],
        };
        rules.set(ruleId, saved);
        return { ok: true, output: saved };
      }
      case 'rules.switch': {
        const parsed = RuleSwitchInput.safeParse(input);
        if (!parsed.success) return { ok: false, error: { code: 'invalid_input', paths: ['rule'] } };
        const existing = rules.get(parsed.data.rule);
        if (!existing) return { ok: false, error: { code: 'not_found', what: 'rule' } };
        const updated: RuleDetail = { ...existing, on: parsed.data.on };
        rules.set(existing.rule, updated);
        return { ok: true, output: rowOf(updated) };
      }
      case 'scenes.draft': {
        const parsed = SceneDraftInput.safeParse(input);
        if (!parsed.success) return { ok: false, error: { code: 'invalid_input', paths: ['sets'] } };
        const data = parsed.data;
        const existing = data.scene ? scenes.get(data.scene) : undefined;
        if (data.scene && !existing) return { ok: false, error: { code: 'not_found', what: 'scene' } };
        for (const s of data.sets) {
          const err = validateSetStep(s.device, s.control, s.value);
          if (err) return { ok: false, error: err };
        }
        const draftId = randomId('hd') as RuleDraftId;
        const draft: SceneDraftData = {
          draft: draftId,
          scene: existing ? existing.scene : null,
          name: data.name,
          says: sentenceForScene(data.sets, lang),
          room: data.room,
          sets: data.sets,
          by: { who: actor.who, name: actor.name },
          until: new Date(Date.now() + 24 * 3600_000).toISOString(),
        };
        sceneDrafts.set(draftId, draft);
        return { ok: true, output: draft };
      }
      case 'scenes.save': {
        const parsed = RuleSaveInput.safeParse(input);
        if (!parsed.success) return { ok: false, error: { code: 'invalid_input', paths: ['draft'] } };
        const draft = sceneDrafts.get(parsed.data.draft);
        if (!draft) return { ok: false, error: { code: 'not_found', what: 'draft' } };
        sceneDrafts.delete(parsed.data.draft);
        const existing = draft.scene ? scenes.get(draft.scene) : undefined;
        const sceneId = existing ? existing.scene : (randomId('hs') as SceneId);
        const saved: SceneRow = {
          scene: sceneId,
          name: draft.name,
          says: draft.says,
          room: draft.room,
          sets: draft.sets,
          from: existing ? existing.from : null,
          lastApplied: existing ? existing.lastApplied : null,
          problem: null,
          usedBy: existing ? existing.usedBy : [],
        };
        scenes.set(sceneId, saved);
        return { ok: true, output: saved };
      }
      default:
        return { ok: false, error: { code: 'unknown_call', call } };
    }
  };

  return {
    rules,
    scenes,
    ruleDrafts,
    sceneDrafts,
    calls,
    onLinkAsk(frame) {
      return handle('link', frame.call, frame.input, frame.lang, { who: 'agent', name: 'Dusty' });
    },
    onAppCall(frame, session) {
      return handle('app', frame.call, frame.input, 'en', { who: 'person', name: session.name });
    },
  };
}
