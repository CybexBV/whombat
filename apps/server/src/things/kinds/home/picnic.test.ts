import { describe, expect, it } from 'vitest';
import { slotProblems } from '../slots';
import { PICNIC_KIND, type PicnicSnapshot, picnicView } from './picnic';

const NOW = new Date('2026-12-07T10:00:00Z');
const TZ = 'Europe/Amsterdam';

function snapshot(over: Partial<PicnicSnapshot> = {}): PicnicSnapshot {
  return {
    readAt: NOW,
    cart: {
      id: 'shopping_cart',
      mts: 1,
      totalCount: 2,
      totalPrice: 2850,
      discount: 0,
      promotionSavings: 0,
      membershipSavings: 0,
      deposits: [],
      depositTotal: 0,
      fees: [],
      minimumOrderValue: 3500,
      items: [
        {
          id: 'line-1',
          productId: 's1001',
          name: 'Halfvolle melk',
          unitQuantity: '1 L',
          imageId: null,
          quantity: 2,
          maxCount: 50,
          displayPrice: 278,
          originalPrice: null,
          priceColor: null,
          priceRanges: null,
          labels: [],
          basePrice: null,
          comparisonPrice: null,
          freshness: null,
          characteristics: [],
          isUnavailable: false,
          unavailableReason: null,
          replacements: [],
          bundlesLink: null,
          recipeId: null,
        },
        {
          id: 'line-2',
          productId: 's1002',
          name: 'Verse aardbeien',
          unitQuantity: '400 g',
          imageId: null,
          quantity: 1,
          maxCount: 10,
          displayPrice: 399,
          originalPrice: null,
          priceColor: null,
          priceRanges: null,
          labels: [],
          basePrice: null,
          comparisonPrice: null,
          freshness: null,
          characteristics: [],
          isUnavailable: true,
          unavailableReason: 'OUT_OF_STOCK',
          replacements: [],
          bundlesLink: null,
          recipeId: null,
        },
      ],
      recipes: [],
      selectedSlot: {
        slotId: 'slot-1',
        state: 'EXPLICIT',
        isExplicitSelection: true,
        windowStart: '2026-12-07T17:00:00+01:00',
        windowEnd: '2026-12-07T18:00:00+01:00',
      },
    },
    nextDelivery: {
      id: 'del-1',
      status: 'CURRENT',
      creationTime: '2026-12-06T12:00:00+01:00',
      windowStart: '2026-12-08T18:00:00+01:00',
      windowEnd: '2026-12-08T19:00:00+01:00',
      orderCount: 1,
      totalPrice: 4825,
      itemCount: 14,
    },
    ...over,
  };
}

describe('Picnic connection page', () => {
  it('conforms to service slots, starts calm with no alerts, and shows cart, slot and delivery', () => {
    expect(PICNIC_KIND.checks).toEqual([]);
    const view = picnicView(snapshot(), NOW, TZ);
    expect(slotProblems(view)).toEqual([]);
    expect(view.notices).toEqual([]);
    expect(view.status?.status).toBe('ok');

    const live = view.panels.find((p) => p.id === 'cart');
    expect(live?.kind).toBe('list');
    if (live?.kind === 'list') {
      expect(live.items).toHaveLength(2);
      expect(live.items[0]?.right).toBe('€2.78');
      expect(live.items[1]?.tone).toBe('warn');
      expect(live.items[1]?.detail).toContain('Unavailable');
    }

    const summary = view.panels.find((p) => p.id === 'summary');
    expect(summary?.kind).toBe('list');
    if (summary?.kind === 'list') {
      const cartCount = summary.items.find((i) => i.id === 'cart');
      expect(cartCount?.figure?.value).toBe('€28.50');
      expect(cartCount?.figure?.note).toContain('€6.50');
      expect(cartCount?.figure?.tone).toBe('warn');
      const slotCount = summary.items.find((i) => i.id === 'slot');
      expect(slotCount?.figure?.value).toContain('Today');
      expect(slotCount?.figure?.note).toBe('Picked');
      const deliveryCount = summary.items.find((i) => i.id === 'delivery');
      expect(deliveryCount?.figure?.note).toContain('14 items');
      expect(deliveryCount?.figure?.note).toContain('€48.25');
    }

    const factText = view.facts.map((f) => f.map((p) => p.text).join('')).join(' | ');
    expect(factText).toContain('Beta');
    expect(factText).toContain('Picnic app');
  });

  it('handles an empty cart with no selected slot or upcoming delivery', () => {
    const empty = snapshot({
      cart: {
        ...snapshot().cart,
        totalCount: 0,
        totalPrice: 0,
        items: [],
        selectedSlot: null,
      },
      nextDelivery: null,
    });
    const view = picnicView(empty, NOW, TZ);
    expect(slotProblems(view)).toEqual([]);
    expect(view.status?.badge).toBe('Cart empty');
  });
});
