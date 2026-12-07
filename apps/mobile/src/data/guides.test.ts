import { GUIDE_VALUE_MAX } from '@whombat/core/contracts';
import { GuideCard, type GuideField } from '@whombat/core/domain';
import { describe, expect, it } from 'vitest';
import {
  applyClientFile,
  connectAppLabel,
  connectLabel,
  connectNote,
  connectStartProblem,
  connectWebUrl,
  desktopClientError,
  formValues,
  guideAnswerText,
  guideText,
  guideView,
  missingFields,
  notAClientFile,
  parseClientSecretFile,
  toggleOption,
} from './guides';

const AT = '2026-09-26T10:00:00.000Z';

function card(over: Record<string, unknown> = {}): GuideCard {
  return GuideCard.parse({
    kind: 'guide',
    guide: 'email',
    node: 'provider',
    step: { index: 2, total: 6 },
    title: 'Connect your email',
    body: 'I’ll guide you through it.\n\nYou only do this once; after that it keeps working.',
    blocks: [
      {
        type: 'choices',
        id: 'provider',
        options: [
          { id: 'google', title: 'Google', icon: { brand: 'google' } },
          { id: 'microsoft', title: 'Microsoft 365', disabled: true, badge: { label: 'Coming soon' } },
        ],
      },
      { type: 'actions', actions: [{ id: 'later', label: 'Maybe later', style: 'quiet' }] },
    ],
    state: 'open',
    ...over,
  });
}

const FIELDS: GuideField[] = [
  { id: 'clientId', label: 'Client ID', kind: 'text', placeholder: null, optional: false },
  { id: 'clientSecret', label: 'Client secret', kind: 'secret', placeholder: null, optional: false },
  {
    id: 'clientJson',
    label: 'Or the downloaded JSON file',
    kind: 'json_file',
    placeholder: null,
    optional: true,
  },
];

const WEB_FILE = JSON.stringify({
  web: { client_id: ' 123-abc.apps.googleusercontent.com ', client_secret: 'GOCSPX-x', redirect_uris: [] },
});

describe('guide card view', () => {
  it('builds the label row, paragraphs and the open state', () => {
    const v = guideView(card());
    expect(v.label).toBe('SET UP · EMAIL · STEP 2 OF 6');
    expect(v.title).toBe('Connect your email');
    expect(v.paragraphs).toEqual([
      'I’ll guide you through it.',
      'You only do this once; after that it keeps working.',
    ]);
    expect(v.locked).toBe(false);
    expect(v.answer).toBeNull();
    expect(v.chosen).toEqual([]);
    expect(v.blocks.map((b) => b.type)).toEqual(['choices', 'actions']);
  });

  it('labels an unknown topic GUIDE and a card without a step by its topic', () => {
    expect(guideView(card({ guide: 'newer_topic', step: null })).label).toBe('GUIDE');
    expect(guideView(card({ guide: 'repair', step: null })).label).toBe('RECONNECT');
  });

  it('locks a done card with “You chose …” and the chosen options', () => {
    const v = guideView(
      card({
        state: 'done',
        answer: { actionId: 'provider', optionIds: ['google'], label: 'Google', at: AT },
      }),
    );
    expect(v.locked).toBe(true);
    expect(v.answer).toBe('You chose Google');
    expect(v.chosen).toEqual(['google']);
    // An expired card without an answer shows the expiry note instead.
    expect(guideView(card({ state: 'expired' })).answer).toBe(guideText().expired);
    expect(guideAnswerText({ state: 'open', answer: null })).toBeNull();
  });

  it('ticks and unticks options', () => {
    expect(toggleOption([], 'a')).toEqual(['a']);
    expect(toggleOption(['a', 'b'], 'a')).toEqual(['b']);
  });

  it('shows a locked Picnic product card summary directly without a “You chose” prefix', () => {
    const v = guideView(
      card({
        guide: 'picnic',
        step: null,
        state: 'done',
        answer: {
          actionId: 'items',
          optionIds: ['p0', 'p1'],
          label: 'Added 4 items · Cart €17.14 (saved €17.14)',
          at: AT,
        },
      }),
    );
    expect(v.label).toBe('PICNIC');
    expect(v.answer).toBe('Added 4 items · Cart €17.14 (saved €17.14)');
  });
});

describe('guide form', () => {
  it('asks for the required fields left empty', () => {
    expect(missingFields(FIELDS, { clientId: '  ' })).toEqual({
      clientId: 'Fill this in.',
      clientSecret: 'Fill this in.',
    });
    expect(missingFields(FIELDS, { clientId: 'a', clientSecret: 'b' })).toEqual({});
  });

  it('sends the filled values as typed and leaves empty ones out', () => {
    expect(formValues(FIELDS, { clientId: ' a ', clientSecret: 'b', clientJson: '' })).toEqual({
      clientId: ' a ',
      clientSecret: 'b',
    });
  });

  it('reads Google’s client file like the web: fills the first text and secret fields, keeps the file’s text', () => {
    expect(parseClientSecretFile('not json')).toEqual({ ok: false, error: notAClientFile() });
    expect(parseClientSecretFile('{"web":{"client_id":"x"}}')).toEqual({
      ok: false,
      error: notAClientFile(),
    });
    expect(applyClientFile(FIELDS, 'clientJson', WEB_FILE)).toEqual({
      values: {
        clientJson: WEB_FILE,
        clientId: '123-abc.apps.googleusercontent.com',
        clientSecret: 'GOCSPX-x',
      },
      error: null,
    });
    expect(applyClientFile(FIELDS, 'clientJson', '{"installed":{}}')).toEqual({
      values: {},
      error: desktopClientError(),
    });
    expect(applyClientFile(FIELDS, 'clientJson', ' '.repeat(GUIDE_VALUE_MAX + 1)).error).toBe(
      guideText().fileTooBig,
    );
  });
});

describe('guide links', () => {
  const managed = { applianceId: 'dev_1', uiOrigin: 'https://app.whombat.com/' };
  const demo = { applianceId: null, uiOrigin: 'https://app.whombat.com' };

  it('opens the card’s thread in Chat on the web for the connect block, without the guide marker', () => {
    const block = { returnTo: '/acme/chat?thread=msg_root&guide=msg_card' };
    expect(connectWebUrl(managed, block)).toBe(
      'https://app.whombat.com/appliances/dev_1/acme/chat?thread=msg_root',
    );
    expect(connectWebUrl(managed, { returnTo: '/acme/chat?guide=msg_card' })).toBe(
      'https://app.whombat.com/appliances/dev_1/acme/chat',
    );
    expect(connectWebUrl(demo, block)).toBeNull();
    // Each label names the provider, and a reconnect says so.
    expect(connectLabel({ provider: 'google', reconnect: false })).toContain('Google');
    expect(connectLabel({ provider: 'google', reconnect: true })).toMatch(/^Reconnect Google/);
    expect(connectNote({ provider: 'google' })).toContain('Google');
    // The phone starts the sign-in itself on a managed Whombat, so its label leaves out “on the web”.
    expect(connectAppLabel({ provider: 'google', reconnect: false })).toBe('Connect Google');
    expect(connectAppLabel({ provider: 'microsoft', reconnect: true })).toBe('Reconnect Microsoft');
    expect(connectStartProblem({ provider: 'google' })).toContain('Google');
  });
});
