/** Guide cards, `guides.act`, `connections.finishGoogle` and the assistant's tools (assistant-guides.md, CT-80…CT-82). */
import { describe, expect, it } from 'vitest';
import {
  FinishGoogleBody,
  GUIDE_VALUE_MAX,
  GuideActBody,
  inputJsonSchema,
  MCP_POSTING_TOOLS,
  MCP_TOOLS,
  mcpRequiredKey,
  mcpToolConnector,
  mcpToolPersonalOnly,
  PERSONAL_ONLY_TOOL_NAMES,
  WHOMBAT_TOOL_NAMES,
} from '../contracts/index.js';
import { PostableCard } from './cards.js';
import {
  GuideBlock,
  GuideCard,
  GuideTopic,
  guideCardLabel,
  guideCardText,
  isKnownGuideTopic,
} from './index.js';

const AT = '2026-09-26T09:00:00.000Z';

/** The welcome card of AG-04. */
const welcome = {
  kind: 'guide',
  guide: 'welcome',
  node: 'menu',
  title: 'Hi Mara, I’m Hazel, your personal assistant.',
  body: 'Only you can see this conversation.\n\nWhat would you like to set up?',
  blocks: [
    {
      type: 'choices',
      id: 'topic',
      options: [
        { id: 'email', title: 'Email', icon: { icon: 'mail' } },
        { id: 'calendar', title: 'Calendar', icon: { icon: 'calendar' } },
        { id: 'files', title: 'Files', icon: { icon: 'folder' } },
      ],
    },
    { type: 'actions', actions: [{ id: 'later', label: 'Maybe later', style: 'quiet' }] },
  ],
  state: 'open',
} as const;

/** Step 4 of the admin's Google app guide (AG-06). */
const step4 = {
  kind: 'guide',
  guide: 'google_app',
  node: 'step_4',
  step: { index: 4, total: 6 },
  title: 'Create the OAuth client',
  blocks: [
    {
      type: 'copy',
      rows: [{ label: 'Authorized redirect URI', value: 'https://app.whombat.com/connect/google' }],
    },
    {
      type: 'links',
      links: [{ label: 'Create OAuth client', url: 'https://console.cloud.google.com/auth/clients/create' }],
    },
    {
      type: 'actions',
      actions: [
        { id: 'next', label: 'Done, next step', style: 'primary' },
        { id: 'stuck', label: 'I’m stuck', style: 'quiet' },
      ],
    },
  ],
  state: 'open',
} as const;

describe('guide cards (AG-02)', () => {
  it('are never postable by an agent', () => {
    expect(PostableCard.safeParse(welcome).success).toBe(false);
    expect(PostableCard.options.map((o) => o.shape.kind.value)).not.toContain('guide');
    expect(JSON.stringify(inputJsonSchema('post_card'))).not.toContain('"guide"');
  });

  it('are bounded', () => {
    const option = (i: number) => ({ id: `o${i}`, title: `Option ${i}` });
    const tooMany = { type: 'choices', id: 'x', options: Array.from({ length: 17 }, (_, i) => option(i)) };
    expect(GuideBlock.safeParse(tooMany).success).toBe(false);
    expect(GuideBlock.safeParse({ type: 'actions', actions: [] }).success).toBe(false);
    const action = (i: number) => ({ id: `a${i}`, label: 'Go' });
    expect(GuideBlock.safeParse({ type: 'actions', actions: [0, 1, 2, 3, 4].map(action) }).success).toBe(
      false,
    );
    expect(GuideCard.safeParse({ ...welcome, title: 'x'.repeat(121) }).success).toBe(false);
    expect(GuideCard.safeParse({ ...welcome, body: 'x'.repeat(1201) }).success).toBe(false);
    const seven = Array.from({ length: 7 }, () => welcome.blocks[1]);
    expect(GuideCard.safeParse({ ...welcome, blocks: seven }).success).toBe(false);
    expect(GuideCard.safeParse({ ...step4, step: { index: 7, total: 6 } }).success).toBe(false);
    expect(GuideCard.safeParse({ ...welcome, node: 'Has Spaces' }).success).toBe(false);
    // Links leave Whombat only over https; in-app paths never leave this origin.
    expect(
      GuideBlock.safeParse({ type: 'links', links: [{ label: 'x', url: 'http://example.com' }] }).success,
    ).toBe(false);
    expect(
      GuideBlock.safeParse({ type: 'actions', actions: [{ id: 'a', label: 'x', href: '//evil.com' }] })
        .success,
    ).toBe(false);
    expect(
      GuideBlock.safeParse({
        type: 'actions',
        actions: [{ id: 'a', label: 'x', href: 'javascript:alert(1)' }],
      }).success,
    ).toBe(false);
  });

  it('tolerate what a newer server may add: topics, block types, icons (CT-80)', () => {
    expect(GuideTopic.safeParse('ai_account').success).toBe(true);
    expect(GuideTopic.safeParse('Not A Topic').success).toBe(false);
    expect(isKnownGuideTopic('email')).toBe(true);
    expect(isKnownGuideTopic('ai_account')).toBe(false);
    const newer = GuideCard.parse({
      ...welcome,
      guide: 'ai_account',
      blocks: [
        { type: 'slider', id: 'x' },
        {
          type: 'choices',
          id: 'topic',
          options: [{ id: 'a', title: 'A', icon: { icon: 'rocket' } }],
        },
      ],
    });
    expect(newer.blocks).toHaveLength(1);
    expect(newer.blocks[0]?.type === 'choices' && newer.blocks[0].options[0]?.icon).toBeNull();
    expect(guideCardLabel(newer)).toBe('GUIDE');
    // A known block type must still be valid.
    expect(GuideCard.safeParse({ ...welcome, blocks: [{ type: 'actions', actions: [] }] }).success).toBe(
      false,
    );
  });

  it('label and read as text', () => {
    expect(guideCardLabel({ guide: 'email', step: null })).toBe('SET UP · EMAIL');
    expect(guideCardLabel({ guide: 'google_app', step: { index: 2, total: 6 } })).toBe(
      'SET UP · GOOGLE · STEP 2 OF 6',
    );
    expect(guideCardText({ title: 'Connect your email', answer: null })).toBe('[guide: Connect your email]');
    expect(
      guideCardText({
        title: 'Connect your email',
        answer: { actionId: 'provider', optionIds: ['google'], label: 'Google', at: AT },
      }),
    ).toBe('[guide: Connect your email; you chose Google]');
  });

  it('accepts interactive Picnic product picker cards with images, right-side prices and defaultSelected', () => {
    const ref = 'eyJjIjoiY29uX3BpY25pYyJ9.abcdefghijklmnop';
    const card = GuideCard.parse({
      kind: 'guide',
      guide: 'picnic',
      node: 'pick',
      title: 'This week’s offers on your usuals',
      body: 'Tick the ones you want in your cart.',
      state: 'open',
      blocks: [
        {
          type: 'choices',
          id: 'items',
          mode: 'multi',
          defaultSelected: ['i0'],
          submitLabel: 'Add selected to cart',
          options: [
            {
              id: 'i0',
              title: 'Becel Original',
              description: '500 g · Usually €3.49',
              image: { thing: 'connection:con_picnic_1', ref, alt: 'Becel Original' },
              right: '€3.49 · ×2',
              badge: { label: '1+1 gratis', tone: 'ok' },
            },
          ],
        },
        {
          type: 'actions',
          actions: [{ id: 'picnic_skip', label: 'Not now', style: 'quiet' }],
        },
      ],
      picnicCart: {
        connectionId: 'con_picnic_1',
        items: [{ optionId: 'i0', productId: 's1001', name: 'Becel Original', count: 2 }],
      },
    });
    expect(guideCardLabel(card)).toBe('PICNIC');
    expect(card.blocks[0]?.type === 'choices' && card.blocks[0].defaultSelected).toEqual(['i0']);
    expect(card.picnicCart?.items).toHaveLength(1);
    expect(
      GuideActBody.safeParse({
        actionId: 'items',
        optionIds: Array.from({ length: 12 }, (_, i) => `i${i}`),
      }).success,
    ).toBe(true);
  });
});

describe('guides.act (AG-03)', () => {
  it('takes an action, options or bounded form values', () => {
    expect(GuideActBody.safeParse({ actionId: 'provider', optionIds: ['google'] }).success).toBe(true);
    expect(
      GuideActBody.safeParse({
        actionId: 'client',
        values: { clientId: '1234567890ab.apps.googleusercontent.com', json: 'x'.repeat(GUIDE_VALUE_MAX) },
      }).success,
    ).toBe(true);
    expect(
      GuideActBody.safeParse({ actionId: 'client', values: { json: 'x'.repeat(GUIDE_VALUE_MAX + 1) } })
        .success,
    ).toBe(false);
    const seven = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`f${i}`, 'v']));
    expect(GuideActBody.safeParse({ actionId: 'client', values: seven }).success).toBe(false);
    expect(GuideActBody.safeParse({ actionId: 'provider', optionIds: [] }).success).toBe(false);
    expect(GuideActBody.safeParse({ actionId: 'Bad Id' }).success).toBe(false);
  });
});

describe('connections.finishGoogle (AG-14)', () => {
  it('takes the redirect’s code and state, or its error', () => {
    expect(FinishGoogleBody.safeParse({ code: '4/0AbCd', state: 'oas_12345678' }).success).toBe(true);
    expect(FinishGoogleBody.safeParse({ state: 'oas_12345678', error: 'access_denied' }).success).toBe(true);
    expect(FinishGoogleBody.safeParse({ code: '4/0AbCd' }).success).toBe(false);
    expect(FinishGoogleBody.safeParse({ code: 'x'.repeat(2049), state: 's' }).success).toBe(false);
  });
});

describe('the assistant’s tools (AG-18)', () => {
  it('are personal-agent tools that need no key', () => {
    // The tools that touch the person's money, secrets, backups and settings stay theirs alone.
    expect([...PERSONAL_ONLY_TOOL_NAMES]).toEqual(
      expect.arrayContaining([
        'backup_bring_back',
        'finance_bank_act',
        'finance_post',
        'finance_reverse',
        'settings_change',
        'share_link',
        'vault_ask',
        'vault_save',
        'whombat_backup',
      ]),
    );
    for (const name of PERSONAL_ONLY_TOOL_NAMES) {
      expect(mcpToolPersonalOnly(name)).toBe(true);
      expect(mcpToolConnector(name)).toBeNull();
      expect(mcpRequiredKey(name, {})).toBeNull();
      expect(WHOMBAT_TOOL_NAMES).not.toContain(name);
    }
    expect(mcpToolPersonalOnly('post_message')).toBe(false);
    expect(MCP_POSTING_TOOLS.has('start_guide')).toBe(true);
  });

  it('start only the guides an agent may start', () => {
    const input = MCP_TOOLS.start_guide.input;
    expect(input.safeParse({ topic: 'email' }).success).toBe(true);
    expect(input.safeParse({ topic: 'repair' }).success).toBe(false);
    expect(input.safeParse({ topic: 'ai_account' }).success).toBe(false);
  });
});
