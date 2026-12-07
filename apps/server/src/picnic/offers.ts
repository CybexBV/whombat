/**
 * Fast server-side Picnic personalization helpers shared by assistant tools (`picnic_my_offers`, `picnic_forgotten`)
 * and the Picnic connection page: cross-matches active promotions and cart recommendations against favorites and
 * recent completed deliveries in bounded parallel batches so the assistant answers in one quick call instead of a
 * dozen sequential round-trips.
 */
import type PicnicClient from 'picnic-api';
import { compactTile, effectivePromoUnitCents, formatEuros, inferPromoCount } from './format';

type ProductTile = PicnicClient.Types.catalog.ProductTile;
type PromotionGroup = PicnicClient.Types.catalog.PromotionGroup;
type Promotions = PicnicClient.Types.catalog.Promotions;
type Favorites = PicnicClient.Types.catalog.Favorites;
type Delivery = PicnicClient.Types.delivery.Delivery;
type DeliverySummary = PicnicClient.Types.delivery.DeliverySummary;

const CONCURRENCY = 3;
const MAX_GROUPS_TO_EXPAND = 6;

export interface HistoryProduct {
  productId: string;
  name: string;
  unitQuantity: string;
  imageId: string | null;
  orderCount: number;
  totalQuantity: number;
  lastUnitPriceCents: number | null;
  lowestUnitPriceCents: number | null;
  lastBoughtAt: string | null;
  inFavorites: boolean;
  favoritePromos: string[];
  currentPriceCents: number | null;
}

export interface MatchedOffer {
  productId: string;
  name: string;
  unitQuantity: string;
  price: string;
  priceCents: number;
  effectiveUnitPrice: string;
  effectiveUnitCents: number;
  originalPrice?: string;
  imageId?: string;
  promo: string[];
  suggestedCount: number;
  section: string;
  orderCount: number;
  inFavorites: boolean;
  lastPaid?: string;
  lowestPaid?: string;
  cheaperThanLowestPaid?: boolean;
  notCheaperThanBefore?: boolean;
  score: number;
}

export interface PersonalizedOffersResult {
  matchedOffers: MatchedOffer[];
  otherHighlights?: ReturnType<typeof compactTile>[];
  stats: {
    ordersChecked: number;
    favoritesCount: number;
    promosScanned: number;
    groupsExpanded: number;
    matchedCount: number;
  };
}

export interface ForgottenResult {
  cartReadiness: {
    itemCount: number;
    total: string;
    totalCents: number;
    minimumOrderValue: string | null;
    remainingForMinimum: string | null;
    meetsMinimum: boolean;
    slotPicked: boolean;
    selectedSlot: {
      slotId: string;
      windowStart: string | null;
      windowEnd: string | null;
      explicit: boolean;
    } | null;
    unavailableItems: Array<{
      productId: string;
      name: string;
      reason: string | null;
      replacementCount: number;
    }>;
  };
  missingUsuals: Array<{
    productId: string;
    name: string;
    unitQuantity: string;
    price?: string;
    imageId?: string;
    orderCount: number;
    inFavorites: boolean;
    promo?: string[];
  }>;
  picnicSuggestions: Array<{
    productId: string;
    name?: string;
    unitQuantity?: string;
    price?: string;
    imageId: string;
    hasPromo: boolean;
  }>;
  ordersChecked: number;
}

/** Runs `fn` over `items` with at most `concurrency` promises in flight at once. */
export async function mapBounded<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

function tileDisplayName(tile: ProductTile): string {
  return tile.brand && !tile.name.toLowerCase().startsWith(tile.brand.toLowerCase())
    ? `${tile.brand} ${tile.name}`
    : tile.name;
}

function significantTokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 4 && !STOP_TOKENS.has(t));
}

const STOP_TOKENS = new Set([
  'picnic',
  'gratis',
  'korting',
  'actie',
  'voor',
  'gram',
  'liter',
  'stuks',
  'vers',
  'alle',
  'extra',
  'original',
  'classic',
  'naturel',
  'klein',
  'groot',
]);

function buildUsualsMap(
  favorites: Favorites | null,
  deliveries: readonly Delivery[],
): Map<string, HistoryProduct> {
  const map = new Map<string, HistoryProduct>();

  for (const delivery of deliveries) {
    const seenInDelivery = new Set<string>();
    const at = delivery.windowStart ?? delivery.creationTime ?? null;
    for (const order of delivery.orders) {
      for (const item of order.items) {
        const qty = Math.max(1, item.quantity);
        const unitCents = Math.round(item.displayPrice / qty);
        const existing = map.get(item.productId);
        if (!existing) {
          seenInDelivery.add(item.productId);
          map.set(item.productId, {
            productId: item.productId,
            name: item.name,
            unitQuantity: item.unitQuantity,
            imageId: item.imageId,
            orderCount: 1,
            totalQuantity: qty,
            lastUnitPriceCents: unitCents > 0 ? unitCents : null,
            lowestUnitPriceCents: unitCents > 0 ? unitCents : null,
            lastBoughtAt: at,
            inFavorites: false,
            favoritePromos: [],
            currentPriceCents: null,
          });
        } else {
          if (!seenInDelivery.has(item.productId)) {
            seenInDelivery.add(item.productId);
            existing.orderCount += 1;
          }
          existing.totalQuantity += qty;
          if (!existing.imageId && item.imageId) existing.imageId = item.imageId;
          if (unitCents > 0) {
            if (existing.lastUnitPriceCents === null) existing.lastUnitPriceCents = unitCents;
            if (existing.lowestUnitPriceCents === null || unitCents < existing.lowestUnitPriceCents) {
              existing.lowestUnitPriceCents = unitCents;
            }
          }
        }
      }
    }
  }

  for (const aisle of favorites?.aisles ?? []) {
    for (const tile of aisle.products) {
      const promos = tile.labels.map((l) => l.text).filter((x): x is string => Boolean(x));
      const existing = map.get(tile.id);
      if (!existing) {
        map.set(tile.id, {
          productId: tile.id,
          name: tileDisplayName(tile),
          unitQuantity: tile.unitQuantity,
          imageId: tile.imageId,
          orderCount: 0,
          totalQuantity: 0,
          lastUnitPriceCents: null,
          lowestUnitPriceCents: null,
          lastBoughtAt: null,
          inFavorites: true,
          favoritePromos: promos,
          currentPriceCents: tile.displayPrice,
        });
      } else {
        existing.inFavorites = true;
        if (!existing.imageId && tile.imageId) existing.imageId = tile.imageId;
        existing.currentPriceCents = tile.displayPrice;
        if (promos.length) existing.favoritePromos = promos;
      }
    }
  }

  return map;
}

function pickRelevantGroups(
  promos: Promotions,
  usuals: ReadonlyMap<string, HistoryProduct>,
  maxGroups: number,
): Array<{ group: PromotionGroup; sectionTitle: string }> {
  const usualTokens = new Set<string>();
  for (const entry of usuals.values()) {
    for (const token of significantTokens(entry.name)) usualTokens.add(token);
  }
  const scored: Array<{ group: PromotionGroup; sectionTitle: string; score: number }> = [];
  const seen = new Set<string>();
  for (const section of promos.sections) {
    for (const group of section.groups) {
      if (seen.has(group.id)) continue;
      seen.add(group.id);
      const text = `${group.name} ${group.example ?? ''}`;
      let hits = 0;
      for (const token of significantTokens(text)) {
        if (usualTokens.has(token)) hits += 1;
      }
      if (hits > 0) scored.push({ group, sectionTitle: section.title, score: hits });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, maxGroups).map(({ group, sectionTitle }) => ({ group, sectionTitle }));
}

async function fetchRecentCompletedDeliveries(
  client: Pick<PicnicClient, 'delivery'>,
  summaries: readonly DeliverySummary[],
  maxOrders: number,
): Promise<Delivery[]> {
  const recent = summaries.slice(0, maxOrders);
  const loaded = await mapBounded(recent, CONCURRENCY, (s) =>
    client.delivery.getDelivery(s.id).catch(() => null),
  );
  return loaded.filter((d): d is Delivery => d !== null);
}

/**
 * Matches this week's Picnic promotions against the person's favorites and recent completed deliveries in one fast
 * server-side pass. Rethrows auth/rate-limit errors from `getPromotions`; degrades gracefully if favorites or
 * individual historical orders are unavailable.
 */
export async function readPersonalizedOffers(
  client: Pick<PicnicClient, 'catalog' | 'delivery'>,
  options: {
    limit?: number;
    historyOrders?: number;
    includeOtherHighlights?: boolean;
    maxGroups?: number;
  } = {},
): Promise<PersonalizedOffersResult> {
  const limit = options.limit ?? 12;
  const historyOrders = options.historyOrders ?? 6;
  const maxGroups = options.maxGroups ?? MAX_GROUPS_TO_EXPAND;

  const [promos, favorites, summaries] = await Promise.all([
    client.catalog.getPromotions(),
    client.catalog.getFavorites().catch(() => null),
    client.delivery.getDeliverySummaries(['COMPLETED']).catch(() => [] as DeliverySummary[]),
  ]);

  const deliveries = await fetchRecentCompletedDeliveries(client, summaries, historyOrders);
  const usuals = buildUsualsMap(favorites, deliveries);

  // Collect direct promo tiles across all sections, keeping first occurrence per productId.
  const candidates = new Map<string, { tile: ProductTile; section: string; extraLabels: string[] }>();
  for (const section of promos.sections) {
    for (const tile of section.products) {
      if (tile.isUnavailable || candidates.has(tile.id)) continue;
      candidates.set(tile.id, { tile, section: section.title, extraLabels: [] });
    }
  }

  // Expand promo groups whose brand/name overlaps with the person's favorites/order history.
  const groupsToExpand = pickRelevantGroups(promos, usuals, maxGroups);
  const expandedGroups = await mapBounded(groupsToExpand, CONCURRENCY, async ({ group, sectionTitle }) => {
    const res = await client.catalog.getPromotionGroup(group.id).catch(() => null);
    return res ? { res, group, sectionTitle } : null;
  });

  let groupsExpanded = 0;
  for (const item of expandedGroups) {
    if (!item) continue;
    groupsExpanded += 1;
    const groupLabel = item.group.label ? [item.group.label] : [];
    for (const tile of item.res.products) {
      if (tile.isUnavailable || candidates.has(tile.id)) continue;
      candidates.set(tile.id, {
        tile,
        section: item.group.name || item.sectionTitle,
        extraLabels: groupLabel,
      });
    }
  }

  const matched: MatchedOffer[] = [];
  const unmatchedTiles: Array<{ tile: ProductTile; section: string }> = [];

  for (const { tile, section, extraLabels } of candidates.values()) {
    const history = usuals.get(tile.id);
    if (!history) {
      unmatchedTiles.push({ tile, section });
      continue;
    }
    const tileLabels = tile.labels.map((l) => l.text).filter((x): x is string => Boolean(x));
    const promo = [...new Set([...tileLabels, ...extraLabels])];
    const suggestedCount = inferPromoCount(promo);
    const effectiveCents = effectivePromoUnitCents(tile, suggestedCount);
    const lowest = history.lowestUnitPriceCents;
    const last = history.lastUnitPriceCents;
    const baseline = tile.originalPrice ?? last ?? tile.displayPrice;
    const discountPct =
      baseline > 0 ? Math.max(0, Math.round(((baseline - effectiveCents) / baseline) * 100)) : 0;
    const cheaperThanLowest = lowest !== null && effectiveCents < lowest;
    const notCheaper = lowest !== null && effectiveCents >= lowest;
    const score =
      (cheaperThanLowest ? 25 : 0) +
      (notCheaper ? -10 : 0) +
      history.orderCount * 5 +
      (history.inFavorites ? 8 : 0) +
      Math.min(50, discountPct) * 0.4;

    matched.push({
      productId: tile.id,
      name: tileDisplayName(tile),
      unitQuantity: tile.unitQuantity,
      price: formatEuros(tile.displayPrice),
      priceCents: tile.displayPrice,
      effectiveUnitPrice: formatEuros(effectiveCents),
      effectiveUnitCents: effectiveCents,
      ...(tile.originalPrice !== null ? { originalPrice: formatEuros(tile.originalPrice) } : {}),
      ...(tile.imageId ? { imageId: tile.imageId } : {}),
      promo,
      suggestedCount,
      section,
      orderCount: history.orderCount,
      inFavorites: history.inFavorites,
      ...(last !== null ? { lastPaid: formatEuros(last) } : {}),
      ...(lowest !== null ? { lowestPaid: formatEuros(lowest) } : {}),
      ...(cheaperThanLowest ? { cheaperThanLowestPaid: true } : {}),
      ...(notCheaper ? { notCheaperThanBefore: true } : {}),
      score,
    });
  }

  matched.sort((a, b) => b.score - a.score || b.orderCount - a.orderCount || a.priceCents - b.priceCents);

  const favoritesCount = (favorites?.aisles ?? []).reduce((n, a) => n + a.products.length, 0);
  return {
    matchedOffers: matched.slice(0, limit),
    ...(options.includeOtherHighlights
      ? {
          otherHighlights: unmatchedTiles
            .slice(0, Math.min(8, limit))
            .map(({ tile, section }) => compactTile(tile, { section })),
        }
      : {}),
    stats: {
      ordersChecked: deliveries.length,
      favoritesCount,
      promosScanned: candidates.size,
      groupsExpanded,
      matchedCount: matched.length,
    },
  };
}

/**
 * Checks the current Picnic cart against Picnic's "Niets vergeten?" recommendations and the person's frequent staples,
 * plus cart readiness (minimum order gap, unpicked slot, unavailable items).
 */
export async function readForgottenItems(
  client: Pick<PicnicClient, 'cart' | 'catalog' | 'delivery'>,
  options: { limit?: number; historyOrders?: number } = {},
): Promise<ForgottenResult> {
  const limit = options.limit ?? 10;
  const historyOrders = options.historyOrders ?? 6;

  const [cart, footer, favorites, summaries] = await Promise.all([
    client.cart.getCart(),
    client.cart.getCartFooter().catch(() => null),
    client.catalog.getFavorites().catch(() => null),
    client.delivery.getDeliverySummaries(['COMPLETED']).catch(() => [] as DeliverySummary[]),
  ]);

  const deliveries = await fetchRecentCompletedDeliveries(client, summaries, historyOrders);
  const usuals = buildUsualsMap(favorites, deliveries);
  const inCart = new Set(cart.items.map((i) => i.productId));

  const missingUsuals = [...usuals.values()]
    .filter((u) => !inCart.has(u.productId) && (u.orderCount >= 2 || (u.orderCount >= 1 && u.inFavorites)))
    .sort(
      (a, b) =>
        b.orderCount - a.orderCount ||
        Number(b.inFavorites) - Number(a.inFavorites) ||
        b.totalQuantity - a.totalQuantity,
    )
    .slice(0, limit)
    .map((u) => ({
      productId: u.productId,
      name: u.name,
      unitQuantity: u.unitQuantity,
      ...(u.currentPriceCents !== null
        ? { price: formatEuros(u.currentPriceCents) }
        : u.lastUnitPriceCents !== null
          ? { price: formatEuros(u.lastUnitPriceCents) }
          : {}),
      ...(u.imageId ? { imageId: u.imageId } : {}),
      orderCount: u.orderCount,
      inFavorites: u.inFavorites,
      ...(u.favoritePromos.length ? { promo: u.favoritePromos } : {}),
    }));

  const picnicSuggestions = (footer?.recommendations?.tiles ?? [])
    .filter((t) => !inCart.has(t.productId))
    .slice(0, limit)
    .map((t) => {
      const known = usuals.get(t.productId);
      const priceCents = known?.currentPriceCents ?? known?.lastUnitPriceCents ?? null;
      return {
        productId: t.productId,
        ...(known ? { name: known.name, unitQuantity: known.unitQuantity } : {}),
        ...(priceCents !== null ? { price: formatEuros(priceCents) } : {}),
        imageId: t.imageId,
        hasPromo: t.hasPromo,
      };
    });

  const belowMin =
    cart.minimumOrderValue !== null && cart.totalPrice < cart.minimumOrderValue
      ? cart.minimumOrderValue - cart.totalPrice
      : 0;

  return {
    cartReadiness: {
      itemCount: cart.totalCount,
      total: formatEuros(cart.totalPrice),
      totalCents: cart.totalPrice,
      minimumOrderValue: cart.minimumOrderValue !== null ? formatEuros(cart.minimumOrderValue) : null,
      remainingForMinimum: belowMin > 0 ? formatEuros(belowMin) : null,
      meetsMinimum: belowMin === 0 && cart.totalCount > 0,
      slotPicked: Boolean(cart.selectedSlot?.isExplicitSelection),
      selectedSlot: cart.selectedSlot
        ? {
            slotId: cart.selectedSlot.slotId,
            windowStart: cart.selectedSlot.windowStart,
            windowEnd: cart.selectedSlot.windowEnd,
            explicit: cart.selectedSlot.isExplicitSelection,
          }
        : null,
      unavailableItems: cart.items
        .filter((i) => i.isUnavailable)
        .map((i) => ({
          productId: i.productId,
          name: i.name,
          reason: i.unavailableReason,
          replacementCount: i.replacements.length,
        })),
    },
    missingUsuals,
    picnicSuggestions,
    ordersChecked: deliveries.length,
  };
}
