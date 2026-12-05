/** Each Whombat's agent as the phone remembers it: its name and look as seen, and the name the person kept. */
import { createRegistry, type KnownAppliance } from '@whombat/client/managed';
import { describe, expect, it } from 'vitest';
import { agentNameClashHere } from '../data/knownAgents';
import { agentRecordProps, withAgentSeen, withKeptAgentName } from './agentRecord';

function record(device: string, over: Partial<KnownAppliance> = {}): KnownAppliance {
  return {
    device,
    orgId: 'org_1',
    name: device === 'wb-home' ? 'Home' : 'Lab',
    peerId: `peer_${device}`,
    pinSource: 'claim',
    enrolled: true,
    kitPending: false,
    ...over,
  };
}

function memoryRegistry() {
  const store = new Map<string, string>();
  return createRegistry('acc_mara', {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => void store.set(k, v),
    removeItem: (k) => void store.delete(k),
  });
}

describe('withAgentSeen', () => {
  it('remembers the agent’s name and look, and writes nothing when they are the same', () => {
    const seen = withAgentSeen(record('wb-home'), { name: 'Penny', look: 'penny' });
    expect(seen).toMatchObject({ assistantName: 'Penny', assistantLook: 'penny' });
    expect(withAgentSeen(seen as KnownAppliance, { name: 'Penny', look: 'penny' })).toBeNull();
  });

  it('keeps what it knew when the pool hasn’t read the Whombat yet', () => {
    const known = record('wb-home', { assistantName: 'Penny', assistantLook: 'penny' });
    expect(withAgentSeen(known, { name: null, look: null })).toBeNull();
    expect(withAgentSeen(known, {})).toBeNull();
    expect(withAgentSeen(known, { name: '  ', look: 'bram' })).toMatchObject({
      assistantName: 'Penny',
      assistantLook: 'bram',
    });
  });
});

describe('withKeptAgentName', () => {
  it('keeps a name once', () => {
    const kept = withKeptAgentName(record('wb-home'), 'Dusty');
    expect(kept?.keptAgentName).toBe('Dusty');
    expect(withKeptAgentName(kept as KnownAppliance, 'Dusty')).toBeNull();
    expect(withKeptAgentName(record('wb-home'), ' ')).toBeNull();
  });
});

describe('agentRecordProps', () => {
  it('writes the open Whombat’s agent into the registry, and Keep both stops the notice until the name changes', () => {
    const registry = memoryRegistry();
    registry.put(record('wb-home'));
    registry.put(record('wb-lab', { assistantName: 'Dusty', assistantLook: 'dusty' }));
    let changes = 0;
    const props = agentRecordProps(registry, 'wb-home', () => changes++);

    props.onAgent({ name: 'Dusty', look: 'dusty' });
    expect(registry.get('wb-home')).toMatchObject({ assistantName: 'Dusty', assistantLook: 'dusty' });
    expect(changes).toBe(1);
    // The same again: nothing written, nothing drawn again.
    props.onAgent({ name: 'Dusty', look: 'dusty' });
    expect(changes).toBe(1);

    const clash = () =>
      agentNameClashHere({
        device: 'wb-home',
        agentName: registry.get('wb-home')?.assistantName,
        boxes: props.knownWhombats(),
      });
    expect(clash()).toBe('Lab');

    props.onKeepAgentName('Dusty');
    expect(registry.get('wb-home')?.keptAgentName).toBe('Dusty');
    expect(changes).toBe(2);
    expect(clash()).toBeNull();

    // A new name that clashes again asks again.
    registry.put(record('wb-lab', { assistantName: 'Penny', assistantLook: 'penny' }));
    props.onAgent({ name: 'Penny', look: 'dusty' });
    expect(clash()).toBe('Lab');
  });

  it('writes nothing for a Whombat the phone doesn’t know', () => {
    const registry = memoryRegistry();
    let changes = 0;
    const props = agentRecordProps(registry, 'wb-gone', () => changes++);
    props.onAgent({ name: 'Dusty', look: 'dusty' });
    props.onKeepAgentName('Dusty');
    expect(changes).toBe(0);
    expect(props.knownWhombats()).toEqual([]);
  });
});
