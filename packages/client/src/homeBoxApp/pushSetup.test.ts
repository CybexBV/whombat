/**
 * Local MQTT and ESPHome setup in words (Home API 2.25, `push.setup`): each family's budget before and after a change,
 * at, below and above its limit; only a ready, fresh candidate can be added; writes go at Ask me only where the device
 * takes them; a change that doesn't fit offers nothing to confirm; a node takes only a key that is free or its own
 * spare; what to do when something stopped.
 */
import type {
  PushCandidate,
  PushChange,
  PushEndpointRow,
  PushKey,
  PushNode,
  PushPreview,
  PushSummary,
} from '@whombat/home-api/v2';
import { PUSH_EXAMPLES, PUSH_REFS, PUSH_SUMMARY } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  homePushAddChange,
  homePushCandidatesInput,
  homePushCandidateView,
  homePushConnectionView,
  homePushDraftCapacity,
  homePushEndpointView,
  homePushNodeCapacities,
  homePushNodeView,
  homePushPreviewInput,
  homePushPreviewView,
  homePushRefusalText,
  homePushRemoveChange,
  homePushSavedText,
  homePushSummaryView,
  PUSH_CHANGE_MAX,
} from './pushSetup';

/** The examples are read-only literals; the views take what a call answers. */
const plain = <T>(x: unknown): T => structuredClone(x) as T;
const summary = plain<PushSummary>(PUSH_SUMMARY);

const candidates = plain<PushCandidate[]>(PUSH_EXAMPLES.candidates.output.candidates);
const candidate = (ref: string) => {
  const c = candidates.find((x) => x.candidate === ref);
  if (!c) throw new Error(`candidate ${ref}`);
  return c;
};
const endpoints = plain<PushEndpointRow[]>(PUSH_EXAMPLES.endpoints.output.endpoints);
const nodes = plain<PushNode[]>(PUSH_EXAMPLES.nodes.output.nodes);
const keys = plain<PushKey[]>(PUSH_EXAMPLES.keys.output.keys);
const names = {
  connections: new Map([[PUSH_REFS.broker, 'Home broker']]),
  nodes: new Map(nodes.map((n) => [n.node, n.name])),
  keys: new Map(keys.map((k) => [k.key, k.name])),
};

describe('the summary', () => {
  it('writes each family’s endpoints against its budget, and ESPHome’s nodes', () => {
    const view = homePushSummaryView(summary);
    expect(view.capacity.map((c) => [c.family, c.full])).toEqual([
      ['mqtt', false],
      ['esphome', false],
    ]);
    expect(view.capacity[0]?.line).toContain('48');
    expect(view.capacity[1]?.nodes).toContain('32');
    expect(view.stats.find((s) => s.stat === 'stopped')?.warn).toBe(false);
    expect(view.found.length).toBeGreaterThan(0);
  });
});

describe('what was found', () => {
  it('lets the owner add only a ready, fresh candidate', () => {
    expect(homePushCandidateView(candidate(PUSH_REFS.shedPlug), names).addable).toBe(true);
    for (const ref of [PUSH_REFS.hallFan, PUSH_REFS.hallMotion, PUSH_REFS.porchBulb, PUSH_REFS.gardenTemp]) {
      const view = homePushCandidateView(candidate(ref), names);
      expect(view.addable).toBe(false);
    }
    const ready = candidate(PUSH_REFS.shedPlug);
    const stale = { ...ready, fresh: { ...ready.fresh, availability: 'stale' as const } };
    expect(homePushCandidateView(stale, names).addable).toBe(false);
  });

  it('names each field Home can’t use, and why an ambiguous one waits', () => {
    const fan = homePushCandidateView(candidate(PUSH_REFS.hallFan), names);
    expect(fan.unsupported.length).toBe(candidate(PUSH_REFS.hallFan).unsupported.length);
    expect(fan.unsupported.length).toBeGreaterThan(0);
    expect(homePushCandidateView(candidate(PUSH_REFS.hallMotion), names).why).toBeTruthy();
    expect(homePushCandidateView(candidate(PUSH_REFS.porchBulb), names).why).toBeTruthy();
  });

  it('says which broker or node it came through by name, and nothing else', () => {
    const shed = homePushCandidateView(candidate(PUSH_REFS.shedPlug), names);
    expect(shed.line).toContain('Home broker');
    const unnamed = homePushCandidateView(candidate(PUSH_REFS.shedPlug), {});
    expect(unnamed.line).not.toContain(PUSH_REFS.broker);
  });

  it('reads with only the filters set', () => {
    expect(homePushCandidatesInput({})).toEqual({ action: 'candidates', limit: 50 });
    expect(homePushCandidatesInput({ family: 'esphome', status: 'ready' })).toEqual({
      action: 'candidates',
      limit: 50,
      family: 'esphome',
      status: 'ready',
    });
  });
});

describe('the owner’s changes', () => {
  it('asks for writes at Ask me only where the device takes them', () => {
    const draft = new Map([
      [PUSH_REFS.shedPlug, { write: true }],
      [PUSH_REFS.kitchenButton, { write: true }],
    ]);
    const canWrite = new Map(candidates.map((c) => [c.candidate, c.canWrite]));
    const change = homePushAddChange(draft, canWrite);
    expect(change).toEqual({
      kind: 'add',
      candidates: [
        { candidate: PUSH_REFS.shedPlug, write: candidate(PUSH_REFS.shedPlug).canWrite },
        { candidate: PUSH_REFS.kitchenButton, write: candidate(PUSH_REFS.kitchenButton).canWrite },
      ],
    });
    expect(homePushAddChange(new Map([[PUSH_REFS.shedPlug, { write: true }]]), new Map())).toEqual({
      kind: 'add',
      candidates: [{ candidate: PUSH_REFS.shedPlug, write: false }],
    });
  });

  it('holds no more than one change may, and nothing empty', () => {
    expect(homePushAddChange(new Map(), new Map())).toBeNull();
    const many = new Map(
      Array.from({ length: PUSH_CHANGE_MAX + 1 }, (_, i) => [
        `pd_many${String(i).padStart(12, 'a')}`,
        { write: false },
      ]),
    );
    expect(homePushAddChange(many, new Map())).toBeNull();
    expect(homePushRemoveChange(new Set())).toBeNull();
    expect(homePushRemoveChange(new Set([PUSH_REFS.gardenSensorEndpoint]))).toEqual({
      kind: 'remove',
      endpoints: [PUSH_REFS.gardenSensorEndpoint],
    });
  });

  it('previews at the revision the owner saw, as the contract takes it', () => {
    const change = PUSH_EXAMPLES.addPreview.input.change;
    expect(homePushPreviewInput(17, plain<PushChange>(change))).toEqual(PUSH_EXAMPLES.addPreview.input);
    expect(() => homePushPreviewInput(17, { kind: 'add', candidates: [] })).toThrow();
  });

  it('works out whether a draft fits at, below and above each budget before asking', () => {
    const nodeCaps = homePushNodeCapacities(nodes);
    const mqtt = { family: 'mqtt' as const, node: null };
    const at = { ...summary.capacity, mqtt: { endpoints: 47, max: 48 } };
    expect(homePushDraftCapacity(at, nodeCaps, { add: [mqtt], remove: [] }).fits).toBe(true);
    expect(homePushDraftCapacity(at, nodeCaps, { add: [mqtt, mqtt], remove: [] }).fits).toBe(false);
    const full = { ...summary.capacity, mqtt: { endpoints: 48, max: 48 } };
    expect(homePushDraftCapacity(full, nodeCaps, { add: [], remove: [] }).fits).toBe(true);
    expect(homePushDraftCapacity(full, nodeCaps, { add: [mqtt], remove: [mqtt] }).fits).toBe(true);
    const kitchen = nodes.find((n) => n.node === PUSH_REFS.kitchenNode);
    if (!kitchen) throw new Error('kitchen node');
    const atNode = [{ ...kitchen.capacity, entities: kitchen.capacity.max }];
    const esp = { family: 'esphome' as const, node: PUSH_REFS.kitchenNode };
    expect(homePushDraftCapacity(summary.capacity, atNode, { add: [esp], remove: [] }).fits).toBe(false);
  });

  it('offers nothing to confirm when a change doesn’t fit', () => {
    const over = homePushPreviewView(plain<PushPreview>(PUSH_EXAMPLES.addOverBudget.output), names);
    expect(over.fits).toBe(false);
    expect(over.expires).toBeNull();
    const fits = homePushPreviewView(plain<PushPreview>(PUSH_EXAMPLES.addPreview.output), names);
    expect(fits.fits).toBe(true);
    expect(fits.expires).toBeTruthy();
    expect(fits.fitsText).not.toBe(over.fitsText);
    expect(fits.endpoints.map((e) => e.effect)).toHaveLength(2);
    expect(fits.endpoints[0]?.effect).not.toBe(fits.endpoints[1]?.effect);
  });

  it('says a key rotation keeps the endpoints, waiting for the key, and names the key and node', () => {
    const view = homePushPreviewView(plain<PushPreview>(PUSH_EXAMPLES.keyRotatePreview.output), names);
    expect(view.title).toContain('kitchen-node');
    expect(view.endpoints.every((e) => !e.warn)).toBe(true);
    expect(view.rules).toHaveLength(1);
    expect(homePushSavedText('key.set', false)).not.toBe(homePushSavedText('key.set', true));
  });

  it('has a sentence for every refusal, shared or its own', () => {
    const whys = [
      'stale',
      'expired',
      'unknown_confirm',
      'request_reused',
      'route',
      'unknown_ref',
      'nothing_to_revoke',
      'not_ready',
      'unsupported',
      'ambiguous',
      'native_route',
      'already_added',
      'key_in_use',
      'same_key',
    ] as const;
    for (const why of whys) {
      expect(homePushRefusalText(why)).toBeTruthy();
      expect(homePushRefusalText(why, { locale: 'nl' })).not.toBe(homePushRefusalText(why));
    }
  });
});

describe('connections, nodes and keys', () => {
  it('offers a node only keys that are free or its own spare, never its current one', () => {
    const kitchen = nodes.find((n) => n.node === PUSH_REFS.kitchenNode);
    if (!kitchen) throw new Error('kitchen node');
    const view = homePushNodeView(kitchen, keys);
    expect(view.keyChoices.map((k) => k.key)).not.toContain(PUSH_REFS.kitchenKey);
    const taken = keys.map((k) => ({ ...k, node: 'pn_someotheraaaaaaa' }));
    expect(homePushNodeView(kitchen, taken).keyChoices).toEqual([]);
    expect(view.mayRevokeKey).toBe(true);
  });

  it('takes no key on a node whose identity changed, and says what to do', () => {
    const kitchen = nodes.find((n) => n.node === PUSH_REFS.kitchenNode);
    if (!kitchen) throw new Error('kitchen node');
    const view = homePushNodeView({ ...kitchen, state: 'identity_changed' }, keys);
    expect(view.mayKey).toBe(false);
    expect(view.repair).toBeTruthy();
  });

  it('says what to do with a broker that stopped, and never offers revoking twice', () => {
    const [broker] = summary.connections;
    if (!broker) throw new Error('broker');
    expect(homePushConnectionView(broker).repair).toBeNull();
    const refused = homePushConnectionView({ ...broker, state: 'refused' });
    expect(refused.repair).toBeTruthy();
    expect(refused.tone).toBe('warn');
    expect(homePushConnectionView({ ...broker, state: 'revoked' }).mayRevoke).toBe(false);
  });

  it('says what an endpoint ignored and what to do when it stopped', () => {
    for (const e of endpoints) {
      const view = homePushEndpointView(e, names);
      expect(view.repair === null).toBe(e.status === 'live');
    }
    const garden = endpoints.find((e) => e.endpoint === PUSH_REFS.gardenSensorEndpoint);
    if (!garden) throw new Error('garden');
    expect(homePushEndpointView(garden, names).ignored.length).toBeGreaterThan(0);
    const stopped = homePushEndpointView({ ...garden, status: 'key_revoked' }, names);
    expect(stopped.stopped).toBe(true);
    expect(stopped.tone).toBe('warn');
  });
});
