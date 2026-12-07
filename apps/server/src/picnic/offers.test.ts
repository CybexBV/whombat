/**
 * Tests for server-side Picnic personalization helpers (`readPersonalizedOffers`, `readForgottenItems`) and promo
 * quantity/price math (`inferPromoCount`, `effectivePromoUnitCents`).
 */
import type PicnicClient from 'picnic-api';
import { describe, expect, it, vi } from 'vitest';
import { effectivePromoUnitCents, inferPromoCount } from './format';
import { readForgottenItems, readPersonalizedOffers } from './offers';

type ProductTile = PicnicClient.Types.catalog.ProductTile;
type CartLineItem = PicnicClient.Types.cart.CartLineItem;

function makeTile(
  overrides: Partial<ProductTile> & { id: string; name: string; displayPrice: number },
): ProductTile {
  return {
    namePrefix: null,
    brand: null,
    qualityCue: null,
    imageId: `img_${overrides.id}`,
    originalPrice: null,
    unitPrice: null,
    comparisonPrice: null,
    priceRanges: null,
    unitQuantity: '500 gram',
    labels: [],
    isUnavailable: false,
    numberOfOrders: null,
    ...overrides,
  };
}

function makeCartItem(
  overrides: Partial<CartLineItem> & {
    productId: string;
    name: string;
    displayPrice: number;
    quantity: number;
  },
): CartLineItem {
  return {
    id: `line_${overrides.productId}`,
    unitQuantity: '500 gram',
    imageId: `img_${overrides.productId}`,
    maxCount: 50,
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
    ...overrides,
  };
}

describe('promo count & effective price math', () => {
  it('infers bundle quantities from Dutch, German, French and English labels', () => {
    expect(inferPromoCount(['1+1 gratis'])).toBe(2);
    expect(inferPromoCount(['2+1 gratis'])).toBe(3);
    expect(inferPromoCount(['2e halve prijs'])).toBe(2);
    expect(inferPromoCount(['2 voor €4,99'])).toBe(2);
    expect(inferPromoCount(['3 für €5'])).toBe(3);
    expect(inferPromoCount(['−25%'])).toBe(1);
    expect(inferPromoCount([])).toBe(1);
  });

  it('computes effective unit prices for 1+1, 2e halve prijs and N voor €X', () => {
    const onePlusOne = makeTile({
      id: 's1',
      name: 'Becel',
      displayPrice: 349,
      labels: [{ position: 'topLeft', type: 'PROMO', text: '1+1 gratis' }],
    });
    expect(effectivePromoUnitCents(onePlusOne, 2)).toBe(175);

    const secondHalf = makeTile({
      id: 's2',
      name: 'Bertolli',
      displayPrice: 400,
      labels: [{ position: 'topLeft', type: 'PROMO', text: '2e halve prijs' }],
    });
    expect(effectivePromoUnitCents(secondHalf, 2)).toBe(300);

    const twoFor = makeTile({
      id: 's3',
      name: 'Alpro',
      displayPrice: 299,
      labels: [{ position: 'topLeft', type: 'PROMO', text: '2 voor €4,50' }],
    });
    expect(effectivePromoUnitCents(twoFor, 2)).toBe(225);
  });
});

describe('readPersonalizedOffers', () => {
  it('matches promos against favorites and order history, expands matching promo groups and compares against past prices', async () => {
    const getPromotionGroup = vi.fn(async (groupId: string) => {
      if (groupId === 'grp_alpro') {
        return {
          id: 'grp_alpro',
          name: 'Alpro vers',
          products: [
            makeTile({
              id: 's_alpro',
              name: 'Alpro Havermelk',
              brand: 'Alpro',
              displayPrice: 249,
              originalPrice: 299,
              labels: [{ position: 'topLeft', type: 'PROMO', text: '2 voor €4,00' }],
            }),
          ],
        };
      }
      return { id: groupId, name: 'Other', products: [] };
    });

    const client = {
      catalog: {
        getPromotions: vi.fn(async () => ({
          sections: [
            {
              id: 'sec_1',
              title: 'Uitgelicht',
              products: [
                makeTile({
                  id: 's_becel',
                  name: 'Becel Original',
                  displayPrice: 349,
                  labels: [{ position: 'topLeft', type: 'PROMO', text: '1+1 gratis' }],
                }),
                makeTile({
                  id: 's_coffee',
                  name: 'Koffiebonen',
                  displayPrice: 1299,
                  labels: [{ position: 'topLeft', type: 'PROMO', text: '−10%' }],
                }),
                makeTile({
                  id: 's_unrelated',
                  name: 'Random Soda',
                  displayPrice: 199,
                  labels: [{ position: 'topLeft', type: 'PROMO', text: '−20%' }],
                }),
              ],
              groups: [
                { id: 'grp_alpro', name: 'Alpro vers', example: 'Havermelk', label: '2 voor €4,00' },
                { id: 'grp_catfood', name: 'Whiskas kattenvoer', example: 'Kattenvoer', label: '−20%' },
              ],
            },
          ],
        })),
        getFavorites: vi.fn(async () => ({
          aisles: [
            {
              id: 'DAIRY',
              title: 'Zuivel',
              complete: true,
              products: [
                makeTile({ id: 's_becel', name: 'Becel Original', displayPrice: 349 }),
                makeTile({ id: 's_alpro', name: 'Alpro Havermelk', brand: 'Alpro', displayPrice: 299 }),
              ],
            },
          ],
        })),
        getPromotionGroup,
      },
      delivery: {
        getDeliverySummaries: vi.fn(async () => [
          {
            id: 'del_1',
            status: 'COMPLETED',
            creationTime: '2026-12-01T10:00:00Z',
            windowStart: null,
            windowEnd: null,
            orderCount: 1,
            totalPrice: 5000,
            itemCount: 5,
          },
          {
            id: 'del_2',
            status: 'COMPLETED',
            creationTime: '2026-11-24T10:00:00Z',
            windowStart: null,
            windowEnd: null,
            orderCount: 1,
            totalPrice: 4000,
            itemCount: 4,
          },
        ]),
        getDelivery: vi.fn(async (id: string) => ({
          id,
          status: 'COMPLETED',
          creationTime: '2026-12-01T10:00:00Z',
          windowStart: null,
          windowEnd: null,
          orders: [
            {
              id: `ord_${id}`,
              status: 'COMPLETED',
              creationTime: '2026-12-01T10:00:00Z',
              items: [
                makeCartItem({
                  productId: 's_becel',
                  name: 'Becel Original',
                  displayPrice: 349,
                  quantity: 1,
                }),
                // Paid €11.99 before -> current €12.99 is NOT cheaper!
                makeCartItem({ productId: 's_coffee', name: 'Koffiebonen', displayPrice: 1199, quantity: 1 }),
              ],
              totalPrice: 1548,
              checkoutTotalPrice: 1548,
              promotionSavings: 0,
              membershipSavings: 0,
              deposits: [],
              depositTotal: 0,
              fees: [],
              cancellable: false,
              payment: null,
            },
          ],
          returnedContainers: [],
          totalPrice: 1548,
          totalCount: 2,
          discount: 0,
          promotionSavings: 0,
          membershipSavings: 0,
          deposits: [],
          depositTotal: 0,
          fees: [],
          cancellable: false,
        })),
      },
    } as unknown as Pick<PicnicClient, 'catalog' | 'delivery'>;

    const result = await readPersonalizedOffers(client, { includeOtherHighlights: true });

    // Only expanded grp_alpro (matched token "alpro"/"havermelk"), skipped unrelated Whiskas group.
    expect(getPromotionGroup).toHaveBeenCalledTimes(1);
    expect(getPromotionGroup).toHaveBeenCalledWith('grp_alpro');

    expect(result.stats).toMatchObject({
      ordersChecked: 2,
      favoritesCount: 2,
      groupsExpanded: 1,
      matchedCount: 3,
    });
    expect(result.matchedOffers.map((m) => m.productId)).toEqual(['s_becel', 's_alpro', 's_coffee']);

    const becel = result.matchedOffers[0];
    expect(becel).toMatchObject({
      productId: 's_becel',
      suggestedCount: 2,
      effectiveUnitPrice: '€1.75',
      lowestPaid: '€3.49',
      cheaperThanLowestPaid: true,
      orderCount: 2,
      inFavorites: true,
      imageId: 'img_s_becel',
    });

    const coffee = result.matchedOffers[2];
    expect(coffee).toMatchObject({
      productId: 's_coffee',
      notCheaperThanBefore: true,
      lowestPaid: '€11.99',
    });

    expect(result.otherHighlights?.map((h) => h.productId)).toEqual(['s_unrelated']);
  });
});

describe('readForgottenItems', () => {
  it('lists missing recurring staples, Picnic suggestions and cart readiness warnings', async () => {
    const client = {
      cart: {
        getCart: vi.fn(async () => ({
          id: 'cart',
          mts: 1,
          items: [
            makeCartItem({ productId: 's_bread', name: 'Volkoren brood', displayPrice: 229, quantity: 1 }),
            makeCartItem({
              productId: 's_berries',
              name: 'Blauwe bessen',
              displayPrice: 349,
              quantity: 1,
              isUnavailable: true,
              unavailableReason: 'OUT_OF_STOCK',
              replacements: [
                {
                  id: 's_berries_alt',
                  name: '',
                  imageId: null,
                  displayPrice: 0,
                  unitQuantity: '300g',
                  maxCount: 10,
                },
              ],
            }),
          ],
          totalCount: 2,
          totalPrice: 578,
          discount: 0,
          promotionSavings: 0,
          membershipSavings: 0,
          deposits: [],
          depositTotal: 0,
          fees: [],
          minimumOrderValue: 4500,
          selectedSlot: {
            slotId: 'slot_1',
            state: 'IMPLICIT',
            windowStart: '2026-12-08T18:00:00Z',
            windowEnd: '2026-12-08T19:00:00Z',
            isExplicitSelection: false,
          },
          recipes: [],
        })),
        getCartFooter: vi.fn(async () => ({
          loyaltyPoints: null,
          recommendations: {
            title: 'Niets vergeten?',
            pageId: 'rec_1',
            tiles: [
              { productId: 's_milk', imageId: 'img_milk', backgroundColor: null, hasPromo: true },
              { productId: 's_bread', imageId: 'img_bread', backgroundColor: null, hasPromo: false }, // already in cart
            ],
          },
        })),
      },
      catalog: {
        getFavorites: vi.fn(async () => ({
          aisles: [
            {
              id: 'DAIRY',
              title: 'Zuivel',
              complete: true,
              products: [makeTile({ id: 's_milk', name: 'Halfvolle melk', displayPrice: 139 })],
            },
          ],
        })),
      },
      delivery: {
        getDeliverySummaries: vi.fn(async () => [
          {
            id: 'del_1',
            status: 'COMPLETED',
            creationTime: '2026-12-01T10:00:00Z',
            windowStart: null,
            windowEnd: null,
            orderCount: 1,
            totalPrice: 2000,
            itemCount: 2,
          },
          {
            id: 'del_2',
            status: 'COMPLETED',
            creationTime: '2026-11-24T10:00:00Z',
            windowStart: null,
            windowEnd: null,
            orderCount: 1,
            totalPrice: 2000,
            itemCount: 2,
          },
        ]),
        getDelivery: vi.fn(async (id: string) => ({
          id,
          status: 'COMPLETED',
          creationTime: '2026-12-01T10:00:00Z',
          windowStart: null,
          windowEnd: null,
          orders: [
            {
              id: `ord_${id}`,
              status: 'COMPLETED',
              creationTime: '2026-12-01T10:00:00Z',
              items: [
                makeCartItem({ productId: 's_milk', name: 'Halfvolle melk', displayPrice: 139, quantity: 1 }),
                makeCartItem({
                  productId: 's_bread',
                  name: 'Volkoren brood',
                  displayPrice: 229,
                  quantity: 1,
                }),
              ],
              totalPrice: 368,
              checkoutTotalPrice: 368,
              promotionSavings: 0,
              membershipSavings: 0,
              deposits: [],
              depositTotal: 0,
              fees: [],
              cancellable: false,
              payment: null,
            },
          ],
          returnedContainers: [],
          totalPrice: 368,
          totalCount: 2,
          discount: 0,
          promotionSavings: 0,
          membershipSavings: 0,
          deposits: [],
          depositTotal: 0,
          fees: [],
          cancellable: false,
        })),
      },
    } as unknown as Pick<PicnicClient, 'cart' | 'catalog' | 'delivery'>;

    const result = await readForgottenItems(client);
    expect(result.cartReadiness).toMatchObject({
      itemCount: 2,
      total: '€5.78',
      remainingForMinimum: '€39.22',
      meetsMinimum: false,
      slotPicked: false,
    });
    expect(result.cartReadiness.unavailableItems).toEqual([
      { productId: 's_berries', name: 'Blauwe bessen', reason: 'OUT_OF_STOCK', replacementCount: 1 },
    ]);
    expect(result.missingUsuals).toHaveLength(1);
    expect(result.missingUsuals[0]?.productId).toBe('s_milk');
    expect(result.picnicSuggestions).toEqual([
      {
        productId: 's_milk',
        name: 'Halfvolle melk',
        unitQuantity: '500 gram',
        price: '€1.39',
        imageId: 'img_milk',
        hasPromo: true,
      },
    ]);
  });
});
