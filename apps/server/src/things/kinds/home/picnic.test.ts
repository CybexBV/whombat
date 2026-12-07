import { ThingPagePanel, ThingPageTab } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { KeyCustody } from '../../../keys/custody';
import { slotProblems } from '../slots';
import { PICNIC_KIND, type PicnicPageContext, type PicnicSnapshot, picnicView } from './picnic';

const NOW = new Date('2026-12-07T10:00:00Z');
const TZ = 'Europe/Amsterdam';
const custody = new KeyCustody(Buffer.alloc(32, 5).toString('base64'));

const manageCtx: PicnicPageContext = {
  services: { custody },
  row: {
    id: 'con_picnic_1',
    access: 'manage',
    label: 'Picnic',
    catalogId: 'picnic',
    fields: { country: 'nl' },
  },
};

const readOnlyCtx: PicnicPageContext = {
  services: { custody },
  row: {
    id: 'con_picnic_1',
    access: 'read',
    label: 'Picnic',
    catalogId: 'picnic',
    fields: { country: 'nl' },
  },
};

function snapshot(over: Partial<PicnicSnapshot> = {}): PicnicSnapshot {
  return {
    readAt: NOW,
    cart: {
      id: 'shopping_cart',
      mts: 1,
      totalCount: 3,
      totalPrice: 2850,
      discount: 200,
      promotionSavings: 200,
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
          imageId: 'milkimg123456',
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
          imageId: 'berryimg123456',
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
          replacements: [
            {
              id: 's1003',
              name: 'irrelevant',
              imageId: null,
              displayPrice: 0,
              unitQuantity: '400 g',
              maxCount: 10,
            },
          ],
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
    slots: {
      selectedSlot: {
        slotId: 'slot-1',
        state: 'EXPLICIT',
        isExplicitSelection: true,
        windowStart: '2026-12-07T17:00:00+01:00',
        windowEnd: '2026-12-07T18:00:00+01:00',
      },
      slots: [
        {
          slotId: 'slot-1',
          windowStart: '2026-12-07T17:00:00+01:00',
          windowEnd: '2026-12-07T18:00:00+01:00',
          cutOffTime: '2026-12-07T14:00:00+01:00',
          isAvailable: true,
          isSelected: true,
          isGreenChoice: false,
          minimumOrderValue: 3500,
        },
        {
          slotId: 'slot-2',
          windowStart: '2026-12-08T17:00:00+01:00',
          windowEnd: '2026-12-08T19:00:00+01:00',
          cutOffTime: '2026-12-07T22:00:00+01:00',
          isAvailable: true,
          isSelected: false,
          isGreenChoice: true,
          minimumOrderValue: 3500,
        },
      ],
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
    offers: [
      {
        productId: 's_becel',
        name: 'Becel Original',
        unitQuantity: '500 g',
        price: '€3.49',
        priceCents: 349,
        effectiveUnitPrice: '€1.75',
        effectiveUnitCents: 175,
        imageId: 'becelimg123456',
        promo: ['1+1 gratis'],
        suggestedCount: 2,
        section: 'Zuivel',
        orderCount: 3,
        inFavorites: true,
        score: 40,
      },
    ],
    ...over,
  };
}

describe('Picnic connection page', () => {
  it('conforms to service slots, includes product photos, inline actions, offers shelf and delivery slots tab', () => {
    expect(PICNIC_KIND.checks).toEqual([]);
    expect(Object.keys(PICNIC_KIND.actions ?? {}).sort()).toEqual([
      'cart_add',
      'cart_remove',
      'cart_swap',
      'select_slot',
    ]);

    const view = picnicView(snapshot(), NOW, TZ, manageCtx);
    expect(slotProblems(view)).toEqual([]);
    for (const panel of view.panels) expect(ThingPagePanel.safeParse(panel).success).toBe(true);
    for (const tab of view.tabs) expect(ThingPageTab.safeParse(tab).success).toBe(true);
    expect(view.notices).toEqual([]);
    expect(view.status?.status).toBe('ok');

    // Cart gallery rows with photos + inline actions (+1/-1 and Swap/Remove for unavailable)
    const live = view.panels.find((p) => p.id === 'cart');
    expect(live?.kind).toBe('gallery');
    if (live?.kind === 'gallery') {
      expect(live.look).toBe('rows');
      expect(live.shape).toBe('square');
      expect(live.items).toHaveLength(2);
      expect(live.items[0]?.image?.shape).toBe('square');
      expect(live.items[0]?.actions?.map((a) => a.action)).toEqual(['cart_add', 'cart_remove']);
      expect(live.items[0]?.actions?.[0]?.allowed).toBe(true);
      expect(live.items[1]?.badge).toEqual({ text: 'Unavailable', tone: 'warn' });
      expect(live.items[1]?.actions?.map((a) => a.action)).toEqual(['cart_swap', 'cart_remove']);
    }

    // Offers shelf with product photos and Add ×2 button
    const offersShelf = view.panels.find((p) => p.id === 'offers');
    expect(offersShelf?.kind).toBe('gallery');
    if (offersShelf?.kind === 'gallery') {
      expect(offersShelf.look).toBe('shelf');
      expect(offersShelf.items).toHaveLength(1);
      expect(offersShelf.items[0]?.image?.shape).toBe('square');
      expect(offersShelf.items[0]?.badge).toEqual({ text: '1+1 gratis', tone: 'ok' });
      expect(offersShelf.items[0]?.actions?.[0]).toMatchObject({
        action: 'cart_add',
        target: 's_becel',
        value: 2,
        label: 'Add ×2',
        allowed: true,
      });
    }

    // Delivery slots tab with Pick slot button on open slot
    const slotsTab = view.tabs.find((t) => t.key === 'slots');
    expect(slotsTab?.label).toBe('Delivery slots');
    const slotsPanel = slotsTab?.panels[0];
    expect(slotsPanel?.kind).toBe('list');
    if (slotsPanel?.kind === 'list') {
      expect(slotsPanel.items).toHaveLength(2);
      expect(slotsPanel.items[0]?.right).toBe('Selected');
      expect(slotsPanel.items[1]?.detail).toContain('Green choice');
      expect(slotsPanel.items[1]?.actions?.[0]).toMatchObject({
        action: 'select_slot',
        target: 'slot-2',
        label: 'Pick slot',
      });
    }

    // Look only disables buttons with a plain reason
    const roView = picnicView(snapshot(), NOW, TZ, readOnlyCtx);
    const roCart = roView.panels.find((p) => p.id === 'cart');
    if (roCart?.kind === 'gallery') {
      expect(roCart.items[0]?.actions?.[0]?.allowed).toBe(false);
      expect(roCart.items[0]?.actions?.[0]?.reason).toContain('Look only');
    }
  });

  it('shows live delivery ETA when the driver is on the way', () => {
    const onTheWay = snapshot({
      tracking: {
        routeVersion: 1,
        inProgress: true,
        queryInterval: 30_000,
        eta: Date.parse('2026-12-07T17:20:00+01:00'),
        etaWindowStart: '2026-12-07T17:10:00+01:00',
        etaWindowEnd: '2026-12-07T17:30:00+01:00',
        routeTime: 0,
      },
    });
    const view = picnicView(onTheWay, NOW, TZ, manageCtx);
    expect(slotProblems(view)).toEqual([]);
    expect(view.status?.badge).toBe('On the way · 17:10–17:30');
    const summary = view.panels.find((p) => p.id === 'summary');
    if (summary?.kind === 'list') {
      const delivery = summary.items.find((i) => i.id === 'delivery');
      expect(delivery?.figure?.value).toBe('17:10–17:30');
      expect(delivery?.figure?.note).toContain('On the way');
    }
  });

  it('handles an empty cart with no offers, slots or upcoming delivery', () => {
    const empty = snapshot({
      cart: {
        ...snapshot().cart,
        totalCount: 0,
        totalPrice: 0,
        discount: 0,
        items: [],
        selectedSlot: null,
      },
      slots: null,
      offers: [],
      nextDelivery: null,
    });
    const view = picnicView(empty, NOW, TZ);
    expect(slotProblems(view)).toEqual([]);
    expect(view.status?.badge).toBe('Cart empty');
    expect(view.panels.find((p) => p.id === 'offers')).toBeUndefined();
    expect(view.tabs).toEqual([]);
  });
});
