import { describe, expect, it } from 'vitest';
import {
  AGENT_LOOK_CHARACTERS,
  AGENT_LOOKS,
  AgentLookRead,
  agentLookOf,
  agentNameTaken,
  DEFAULT_AGENT_LOOK,
  lookForPurpose,
  suggestAgentLook,
  suggestAgentNames,
} from './agent-look.js';
import { Agent } from './principal.js';

describe('agent looks', () => {
  it('has one character per look, Dusty first, each with its own name and colour', () => {
    expect(AGENT_LOOK_CHARACTERS.map((c) => c.look)).toEqual([...AGENT_LOOKS]);
    expect(AGENT_LOOKS[0]).toBe(DEFAULT_AGENT_LOOK);
    expect(new Set(AGENT_LOOK_CHARACTERS.map((c) => c.name.toLowerCase())).size).toBe(AGENT_LOOKS.length);
    expect(new Set(AGENT_LOOK_CHARACTERS.map((c) => c.accent)).size).toBe(AGENT_LOOKS.length);
    for (const c of AGENT_LOOK_CHARACTERS) expect(c.name.toLowerCase()).toBe(c.look);
  });

  it('reads a missing or unknown look as Dusty', () => {
    expect(AgentLookRead.parse(undefined)).toBe('dusty');
    expect(AgentLookRead.parse('dragon')).toBe('dusty');
    expect(AgentLookRead.parse('penny')).toBe('penny');
    expect(agentLookOf(null)).toBe('dusty');
    expect(agentLookOf({ look: 'romy' })).toBe('romy');
    expect(agentLookOf({ look: 'dragon' as never })).toBe('dusty');
  });

  it('keeps an agent from an older box readable, and one from a newer box', () => {
    const agent = {
      id: 'prn_dusty',
      burrowId: 'bur_home',
      kind: 'agent',
      name: 'Dusty',
      handle: 'dusty',
      publicKey: 'a'.repeat(64),
      fingerprint: 'abcd 1234',
      createdAt: '2026-12-01T09:00:00.000Z',
      face: 'dusty',
      status: 'idle',
      doing: '',
      runtime: { provider: 'claude' },
    };
    expect(agentLookOf(Agent.parse(agent))).toBe('dusty');
    expect(Agent.parse({ ...agent, look: 'clover' }).look).toBe('clover');
    expect(Agent.parse({ ...agent, look: 'someone-new' }).look).toBe('dusty');
  });

  it('suggests the look a purpose suits, else the first one nobody has', () => {
    expect(lookForPurpose(null)).toBe('dusty');
    expect(lookForPurpose('home')).toBe('dusty');
    expect(lookForPurpose('finance')).toBe('penny');
    expect(suggestAgentLook('home')).toBe('dusty');
    expect(suggestAgentLook('home', { looks: ['dusty'] })).toBe('penny');
    expect(suggestAgentLook('software', { looks: ['dusty'] })).toBe('romy');
    expect(suggestAgentLook('software', { looks: ['romy', 'dusty'] })).toBe('penny');
    expect(suggestAgentLook('finance', { looks: [...AGENT_LOOKS] })).toBe('penny');
  });

  it('suggests the look’s own names first, skipping names already in use and the current one', () => {
    expect(suggestAgentNames('penny')).toEqual(['Penny', 'Nell', 'Mabel']);
    expect(suggestAgentNames('penny', { names: ['penny ', 'NELL'] })).toEqual(['Mabel', 'Moss', 'Fern']);
    expect(suggestAgentNames('dusty', {}, { current: 'Dusty', count: 2 })).toEqual(['Moss', 'Fern']);
    expect(suggestAgentNames('bram', {}, { count: 5 })).toHaveLength(5);
  });

  it('tells whether another Whombat’s agent has a name, whatever its case', () => {
    expect(agentNameTaken('dusty', { names: ['Dusty'] })).toBe(true);
    expect(agentNameTaken(' Dusty ', { names: ['Penny'] })).toBe(false);
    expect(agentNameTaken('Dusty', {})).toBe(false);
  });
});
