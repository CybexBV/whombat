import { describe, expect, it } from 'vitest';
import { inputJsonSchema, MCP_TOOLS } from '../contracts/mcp.js';
import {
  HomeConnectorLabel,
  HomeConnectorProposal,
  HomeConnectorRequest,
  HomeQuestion,
  homeConnectorCanOffer,
  homeConnectorFits,
} from './home-question.js';

const request = HomeConnectorRequest.parse({
  intent: 'place',
  family: 'Philips Hue',
  evidence: 'family',
  requires: ['bridge'],
  allowed: true,
  devices: 2,
  rooms: 1,
});
const draft = HomeConnectorProposal.parse({
  intent: 'place',
  suggestions: [{ device: 2, name: 'Staande lamp', room: 1 }],
});

describe('what a private connector question can carry', () => {
  it('uses the existing device pill and never accepts a box, setup, credentials or command', () => {
    const root = { topic: 'device', assistant: 'prn_dusty', chat: 'cnv_mine', connector: request };
    expect(HomeQuestion.parse(root)).toEqual(root);
    expect(HomeQuestion.safeParse({ ...root, topic: 'control' }).success).toBe(false);
    for (const key of [
      'home',
      'actor',
      'address',
      'bridge',
      'session',
      'token',
      'code',
      'file',
      'approve',
      'action',
    ]) {
      expect(HomeConnectorRequest.safeParse({ ...request, [key]: 'x' }).success).toBe(false);
      expect(HomeConnectorProposal.safeParse({ ...draft, [key]: 'x' }).success).toBe(false);
    }
    expect(inputJsonSchema('post_card').properties).toHaveProperty('homeConnector');
    expect(
      MCP_TOOLS.post_card.input.shape.card.parse({
        kind: 'pill',
        text: 'Whombat Home',
        tone: 'neutral',
        homeConnector: draft,
        homeConnectorRequest: request,
      }),
    ).toEqual({ kind: 'pill', text: 'Whombat Home', tone: 'neutral' });
  });
  it('keeps pasted secrets, addresses, files and codes out of labels', () => {
    for (const text of [
      '10.100.0.4',
      'Lamp １２-３４',
      'Lamp ١٢–٣٤',
      'Hue.k nxproj',
      'project.knxproj',
      'pincode lamp',
      'secret key',
      'bridge.local',
      'aa:bb:cc:dd',
      'file/one',
    ]) {
      expect(HomeConnectorLabel.safeParse(text).success).toBe(false);
    }
    expect(HomeConnectorLabel.parse('Hue BSB002')).toBe('Hue BSB002');
  });
  it('a Chat request can open Home, but only a matching preview can receive placements', () => {
    expect(homeConnectorFits(null, { intent: 'resume', query: 'Hue' })).toBe(true);
    expect(homeConnectorFits(null, draft)).toBe(false);
    expect(homeConnectorFits(request, draft)).toBe(true);
    expect(homeConnectorFits(request, { intent: 'start' })).toBe(false);
    expect(homeConnectorFits(request, { intent: 'place' })).toBe(false);
    expect(homeConnectorFits({ ...request, allowed: false }, draft)).toBe(false);
    expect(homeConnectorFits({ ...request, devices: 1 }, draft)).toBe(false);
    expect(homeConnectorFits({ ...request, rooms: 0 }, draft)).toBe(false);
    for (const evidence of ['unsupported', 'unverified', 'unknown'] as const) {
      expect(homeConnectorFits({ ...request, evidence }, draft)).toBe(false);
    }
    for (const suggestions of [
      [],
      [{ device: 1 }],
      [{ device: 0, room: 1 }],
      [{ device: 1, room: 'kitchen' }],
      [
        { device: 1, room: 1 },
        { device: 1, name: 'Ceiling' },
      ],
      [{ device: 1, name: 'Ceiling', id: 'secret' }],
    ])
      expect(HomeConnectorProposal.safeParse({ intent: 'place', suggestions }).success).toBe(false);
    expect(HomeConnectorProposal.safeParse({ ...draft, intent: 'start' }).success).toBe(false);
  });
});

describe('help on a connector’s own page', () => {
  const help = {
    step: 'sign_in',
    guide: ['Open the key page on your recorder.', 'Name it and press Create API Key.'],
    found: 'whombat',
    problem: 'login_refused',
  } as const;
  const asked = {
    intent: 'help',
    family: 'UniFi Protect',
    evidence: 'family',
    requires: [],
    allowed: true,
    help,
  };

  it('says where the person is, in the page’s own words', () => {
    expect(HomeConnectorRequest.safeParse(asked).success).toBe(true);
    expect(HomeConnectorRequest.safeParse({ ...asked, help: undefined }).success).toBe(false);
    expect(HomeConnectorRequest.safeParse({ ...asked, intent: 'find' }).success).toBe(false);
    expect(
      HomeConnectorRequest.safeParse({ ...asked, help: { ...help, address: '192.168.20.10' } }).success,
    ).toBe(false);
    expect(
      HomeConnectorRequest.safeParse({ ...asked, help: { ...help, guide: ['two\nlines'] } }).success,
    ).toBe(false);
  });

  it('is answered in words, never with a card that leads away', () => {
    expect(homeConnectorCanOffer(HomeConnectorRequest.parse(asked))).toBe(false);
  });
});
