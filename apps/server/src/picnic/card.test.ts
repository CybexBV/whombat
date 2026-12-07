/**
 * Tests for interactive Picnic product cards (`buildPicnicProductCard`, `formatPicnicCartAnswer`, and guide
 * transition locking).
 */
import { PICNIC_CARD_CHOICES, PICNIC_CARD_DECLINE } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { type GuideFacts, transition } from '../guides/flows';
import { KeyCustody } from '../keys/custody';
import { readImageRef } from '../things/image-refs';
import { buildPicnicProductCard, formatPicnicCartAnswer } from './card';

const custody = new KeyCustody(Buffer.alloc(32, 9).toString('base64'));
const now = new Date('2026-12-07T15:00:00Z');
const facts = {
  personName: 'John',
  agentName: 'Dusty',
  google: { mode: 'off', enabled: false, appReady: false, appInConfig: false },
  connection: null,
  setup: {
    redirectUri: 'https://example.com/cb',
    appName: 'Whombat',
    supportEmail: '',
    authorizedDomain: 'example.com',
    enableApisUrl: 'https://example.com/apis',
    links: {
      createProject: 'https://example.com',
      consentScreen: 'https://example.com',
      audience: 'https://example.com',
      createClient: 'https://example.com',
    },
  },
  timeZone: 'Europe/Amsterdam',
  chatPath: '/home/chat',
  threadRootId: null,
  dontAsk: [],
} as unknown as GuideFacts;

describe('buildPicnicProductCard', () => {
  it('signs product image refs, formats right-side price/qty, and stores picnicCart items', () => {
    const card = buildPicnicProductCard({
      custody,
      connectionId: 'con_picnic_1',
      now,
      input: {
        title: 'This week’s offers on your usuals',
        body: 'Tick what you want to add to your Picnic cart.',
        items: [
          {
            productId: 's1001',
            name: 'Becel Original',
            count: 2,
            price: '€3.49',
            badge: '1+1 gratis',
            note: '500 g · €1.75 each with 1+1',
            imageId: 'abcdef123456',
            selected: true,
          },
          {
            productId: 's1002',
            name: 'Alpro Havermelk',
            count: 2,
            price: '2 for €4.00',
            badge: '2 voor €4,00',
            note: '1 L · Usually €2.99',
            imageId: '../evil',
          },
        ],
      },
    });

    expect(card.guide).toBe('picnic');
    expect(card.state).toBe('open');
    expect(card.picnicCart).toEqual({
      connectionId: 'con_picnic_1',
      items: [
        { optionId: 'p0', productId: 's1001', name: 'Becel Original', count: 2 },
        { optionId: 'p1', productId: 's1002', name: 'Alpro Havermelk', count: 2 },
      ],
    });

    const choices = card.blocks[0];
    expect(choices?.type).toBe('choices');
    if (choices?.type !== 'choices') return;
    expect(choices.defaultSelected).toEqual(['p0']);
    expect(choices.options[0]?.right).toBe('€3.49 · ×2');
    expect(choices.options[0]?.image?.thing).toBe('connection:con_picnic_1');
    const verified = readImageRef(custody, choices.options[0]?.image?.ref ?? '', now);
    expect(verified).toMatchObject({ c: 'con_picnic_1', s: 'p', p: '/abcdef123456/medium.png' });
    // Invalid imageId is omitted safely, and price already starting with "2 for" isn't duplicated with "· ×2".
    expect(choices.options[1]?.image).toBeUndefined();
    expect(choices.options[1]?.right).toBe('2 for €4.00');

    // Transition locks cleanly with the server-provided answer and wakes nobody.
    const added = transition(
      card,
      { actionId: PICNIC_CARD_CHOICES, optionIds: ['p0'] },
      facts,
      undefined,
      undefined,
      undefined,
      undefined,
      { outcome: 'added', label: 'Added 2 items · Cart €10.48' },
    );
    expect(added).toEqual({ label: 'Added 2 items · Cart €10.48', effects: [], next: [] });

    const skipped = transition(
      card,
      { actionId: PICNIC_CARD_DECLINE },
      facts,
      undefined,
      undefined,
      undefined,
      undefined,
      { outcome: 'declined', label: 'Skipped.' },
    );
    expect(skipped).toEqual({ label: 'Skipped.', effects: [], next: [] });
  });

  it('formats concise locked cart summaries with savings and minimum order progress', () => {
    expect(
      formatPicnicCartAnswer({
        addedCount: 2,
        failedCount: 0,
        totalUnits: 4,
        cartTotalCents: 1714,
        discountCents: 1714,
        minimumOrderCents: 4500,
      }),
    ).toBe('Added 4 items · Cart €17.14 (saved €17.14 · €27.86 to €45.00 min)');

    expect(
      formatPicnicCartAnswer({
        addedCount: 1,
        failedCount: 0,
        totalUnits: 1,
        cartTotalCents: 5200,
        discountCents: 0,
        minimumOrderCents: 4500,
      }),
    ).toBe('Added 1 item · Cart €52.00 (ready in Picnic)');

    expect(
      formatPicnicCartAnswer({
        addedCount: 2,
        failedCount: 1,
        totalUnits: 2,
        cartTotalCents: 1200,
        discountCents: 0,
        minimumOrderCents: null,
      }),
    ).toBe('Added 2 of 3 items (1 unavailable) · Cart €12.00');
  });
});
