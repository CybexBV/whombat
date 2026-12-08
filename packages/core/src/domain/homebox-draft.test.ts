import { describe, expect, it } from 'vitest';
import { HOMEBOX_MCP_TOOLS, HOMEBOX_TOOL_NAMES, MCP_TOOLS } from '../contracts/index.js';
import { describeActivity } from './activity.js';
import { CARD_KINDS, cardTitle, MessageCard, PostableCard, StoredCard } from './cards.js';
import {
  HOMEBOX_RULES_AUTHORING_GUIDE,
  HomeBoxDraftCard,
  homeBoxDraftCardText,
  homeBoxDraftMessageText,
} from './homebox-draft.js';

const BOX = '12D3KooWQYhTNQdmr3ArTeUHRYzFg94BKyTkoWBDWez9kSCVe2Xo';
const DRAFT_ID = 'hd_abcdefghijklmnop';
const RULE_ID = 'hr_abcdefghijklmnop';
const SCENE_ID = 'hs_abcdefghijklmnop';

const sampleCard: HomeBoxDraftCard = {
  kind: 'homebox_draft',
  draftKind: 'rule',
  box: BOX,
  boxName: 'Linden Lane',
  draftId: DRAFT_ID,
  targetId: null,
  name: 'Afternoon sun',
  says: 'When the sun comes round to the living room, the front blind closes to 80 %.',
  before: null,
  willBe: 'off',
  rooms: ['living-room'],
  sets: ['living-blind.position'],
  takesOver: [
    { entity: 'automation.living_room_blinds_afternoon_sun', name: 'Living room blinds: afternoon sun' },
  ],
  until: '2026-12-13T14:32:00.000Z',
  state: 'waiting',
  savedId: null,
  savedOn: null,
  decidedById: null,
  decidedAt: null,
};

describe('HomeBoxDraftCard', () => {
  it('parses valid rule and scene draft cards in MessageCard and StoredCard', () => {
    expect(CARD_KINDS).toContain('homebox_draft');
    expect(HomeBoxDraftCard.parse(sampleCard)).toEqual(sampleCard);
    expect(MessageCard.parse(sampleCard)).toEqual(sampleCard);
    expect(StoredCard.parse(sampleCard)).toEqual(sampleCard);

    const sceneCard = HomeBoxDraftCard.parse({
      ...sampleCard,
      draftKind: 'scene',
      targetId: SCENE_ID,
      name: 'Dinner',
      says: 'The ceiling light off and the dining table light on.',
      before: { name: 'Dinner', says: 'The ceiling light at 20 %.' },
      willBe: null,
      rooms: ['kitchen'],
      sets: ['kitchen-ceiling.on', 'kitchen-dining-table.on'],
      takesOver: [],
      state: 'saved',
      savedId: SCENE_ID,
      savedOn: null,
      decidedById: 'prn_mara',
      decidedAt: '2026-12-12T14:35:00.000Z',
    });
    expect(sceneCard.state).toBe('saved');
    expect(cardTitle(sampleCard)).toBe('Afternoon sun');
  });

  it('cannot be forged by an agent via PostableCard', () => {
    expect(PostableCard.safeParse(sampleCard).success).toBe(false);
  });

  it('provides English and Dutch default message copy and audit text', () => {
    expect(homeBoxDraftMessageText('rule', false, 'en')).toContain('starts off');
    expect(homeBoxDraftMessageText('rule', false, 'nl')).toContain('begint uit');
    expect(homeBoxDraftMessageText('rule', true, 'nl')).toContain('aangepaste');
    expect(homeBoxDraftMessageText('scene', false, 'en')).toContain('scene');
    expect(homeBoxDraftMessageText('scene', true, 'nl')).toContain('scène');
    expect(homeBoxDraftCardText('Afternoon sun', 'rule', false)).toContain('Afternoon sun');
    expect(homeBoxDraftCardText('Dinner', 'scene', true)).toContain('Dinner');
  });
});

describe('HOMEBOX_MCP_TOOLS', () => {
  it('exposes only read and draft tools, never save, switch, delete or apply', () => {
    expect(HOMEBOX_TOOL_NAMES).toEqual(['homebox_read', 'homebox_draft_rule', 'homebox_draft_scene']);
    for (const name of HOMEBOX_TOOL_NAMES) {
      expect(MCP_TOOLS[name]).toBe(HOMEBOX_MCP_TOOLS[name]);
      expect(MCP_TOOLS[name].personal).toBe(true);
      expect(MCP_TOOLS[name].requiredKey).toBeNull();
    }
    expect(MCP_TOOLS.homebox_read.readOnly).toBe(true);
    expect(MCP_TOOLS.homebox_draft_rule.readOnly).toBe(false);
    expect(MCP_TOOLS.homebox_draft_scene.readOnly).toBe(false);
    // No tool in MCP_TOOLS lets the agent save, switch, delete or apply a Home box rule or scene.
    for (const name of Object.keys(MCP_TOOLS)) {
      if (name.startsWith('homebox_')) {
        expect(name).not.toMatch(/save|switch|delete|apply|control/);
      }
    }
    expect(HOMEBOX_RULES_AUTHORING_GUIDE).toContain('only read and draft');
  });

  it('validates tool inputs and rejects invalid counterpart entity ids', () => {
    expect(
      MCP_TOOLS.homebox_draft_rule.input.safeParse({
        rule: RULE_ID,
        name: 'Afternoon sun',
        body: {
          kind: 'steps',
          when: [{ on: 'start' }],
          onlyIf: [],
          do: [{ do: 'wait', seconds: 5 }],
          until: null,
        },
        takesOver: ['automation.living_room_blinds_afternoon_sun', 'switch.energie_manager_control'],
      }).success,
    ).toBe(true);
    // Lights and scripts are never valid Home Assistant counterparts.
    expect(
      MCP_TOOLS.homebox_draft_rule.input.safeParse({
        name: 'Bad counterpart',
        body: {
          kind: 'steps',
          when: [{ on: 'start' }],
          onlyIf: [],
          do: [{ do: 'wait', seconds: 5 }],
          until: null,
        },
        takesOver: ['light.kitchen_ceiling'],
      }).success,
    ).toBe(false);
  });

  it('renders plain activity titles with homebox_read marked routine', () => {
    const read = describeActivity({
      kind: 'whombat',
      tool: 'whombat.homebox_read',
      status: 'done',
      object: null,
      exitCode: null,
      failure: null,
      keyNeeded: null,
    });
    expect(read.title).toBe('Read Whombat Home');
    expect(read.important).toBe(false);

    const draft = describeActivity({
      kind: 'whombat',
      tool: 'whombat.homebox_draft_rule',
      status: 'done',
      object: null,
      exitCode: null,
      failure: null,
      keyNeeded: null,
    });
    expect(draft.title).toBe('Drafted a home automation');
    expect(draft.important).toBe(true);
  });
});
