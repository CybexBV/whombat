/** The person's Whombats' agents as the phone knows them, and when two of them share a name. */
import type { KnownAgentOf } from '@whombat/client';
import { describe, expect, it } from 'vitest';
import { agentNameClashHere, knownAgentsOf, whombatNameOf } from './knownAgents';

const home: KnownAgentOf = {
  device: 'wb-home',
  name: 'Home',
  assistantName: 'Dusty',
  assistantLook: 'dusty',
};
const lab: KnownAgentOf = { device: 'wb-lab', name: 'Lab', assistantName: 'Dusty', assistantLook: 'dusty' };

describe('knownAgentsOf', () => {
  it('takes the pool’s live word over the registry’s, and keeps the registry’s where the pool knows nothing yet', () => {
    const boxes = knownAgentsOf(
      [home, lab],
      [
        { device: 'wb-lab', assistantName: 'Bram', assistantLook: 'bram' },
        { device: 'wb-home', assistantName: null, assistantLook: null },
      ],
    );
    expect(boxes).toEqual([home, { ...lab, assistantName: 'Bram', assistantLook: 'bram' }]);
    expect(knownAgentsOf([home])).toEqual([home]);
  });
});

describe('agentNameClashHere', () => {
  it('names the other Whombat whose agent has this one’s name', () => {
    expect(agentNameClashHere({ device: 'wb-home', agentName: 'Dusty', boxes: [home, lab] })).toBe('Lab');
    expect(agentNameClashHere({ device: 'wb-home', agentName: 'dusty ', boxes: [home, lab] })).toBe('Lab');
  });

  it('asks nothing once the person kept the name, until it changes', () => {
    const kept = { ...home, keptAgentName: 'Dusty' };
    expect(agentNameClashHere({ device: 'wb-home', agentName: 'Dusty', boxes: [kept, lab] })).toBeNull();
    const lab2 = { ...lab, assistantName: 'Penny' };
    expect(agentNameClashHere({ device: 'wb-home', agentName: 'Penny', boxes: [kept, lab2] })).toBe('Lab');
  });

  it('asks nothing with different names, one Whombat, or outside a Whombat (the demo world)', () => {
    expect(
      agentNameClashHere({
        device: 'wb-home',
        agentName: 'Dusty',
        boxes: [home, { ...lab, assistantName: 'Penny' }],
      }),
    ).toBeNull();
    expect(agentNameClashHere({ device: 'wb-home', agentName: 'Dusty', boxes: [home] })).toBeNull();
    expect(agentNameClashHere({ device: null, agentName: 'Dusty', boxes: [home, lab] })).toBeNull();
    expect(agentNameClashHere({ device: 'wb-home', agentName: null, boxes: [home, lab] })).toBeNull();
  });

  it('names a Whombat without a name by its device id', () => {
    expect(whombatNameOf({ device: 'wb-lab', name: null })).toBe('wb-lab');
    expect(
      agentNameClashHere({ device: 'wb-home', agentName: 'Dusty', boxes: [home, { ...lab, name: null }] }),
    ).toBe('wb-lab');
  });
});
