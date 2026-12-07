/**
 * Compact, privacy-conscious formatting of Picnic API models for Whombat's assistant tools. Strips account addresses,
 * payment profiles and raw UI layout trees so model context stays small and focused on shopping.
 */
import type PicnicClient from 'picnic-api';

type Cart = PicnicClient.Types.cart.Cart;
type CartLineItem = PicnicClient.Types.cart.CartLineItem;
type CartReplacements = PicnicClient.Types.cart.CartReplacements;
type DeliverySlots = PicnicClient.Types.cart.DeliverySlots;
type Product = PicnicClient.Types.catalog.Product;
type ProductTile = PicnicClient.Types.catalog.ProductTile;
type SearchResults = PicnicClient.Types.catalog.SearchResults;
type CheaperAlternatives = PicnicClient.Types.catalog.CheaperAlternatives;
type Favorites = PicnicClient.Types.catalog.Favorites;
type Promotions = PicnicClient.Types.catalog.Promotions;
type PromotionGroupProducts = PicnicClient.Types.catalog.PromotionGroupProducts;
type Delivery = PicnicClient.Types.delivery.Delivery;
type DeliverySummary = PicnicClient.Types.delivery.DeliverySummary;
type DeliveryPosition = PicnicClient.Types.delivery.DeliveryPosition;
type Recipe = PicnicClient.Types.recipe.Recipe;
type RecipeSummary = PicnicClient.Types.recipe.RecipeSummary;

/** Formats cents as euro string (`299` → `€2.99`, `-50` → `−€0.50`). */
export function formatEuros(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(Math.round(cents));
  const text = `€${(abs / 100).toFixed(2)}`;
  return neg ? `−${text}` : text;
}

/** Extracts a Picnic recipe id from a bare id or a shared `picnic.app` / `app.picnic://` recipe link. */
export function extractRecipeId(input: string): string {
  const trimmed = input.trim();
  const param = /[?&;]selling_group_id=([0-9a-f]{24,32})\b/i.exec(trimmed);
  if (param?.[1]) return param[1];
  const hex = /\b([0-9a-f]{24}|[0-9a-f]{32})\b/i.exec(trimmed);
  return hex?.[1] ?? trimmed;
}

/** Infers a sensible bundle quantity from Picnic promo labels (e.g. “1+1 gratis” → 2, “2+1” → 3, “2 voor €4,99” → 2). */
export function inferPromoCount(labels: readonly (string | null | undefined)[]): number {
  for (const raw of labels) {
    if (!raw) continue;
    const text = raw.toLowerCase();
    const plus = /\b([1-5])\s*\+\s*([1-3])\b/.exec(text);
    if (plus) {
      const total = Number(plus[1]) + Number(plus[2]);
      if (total >= 2 && total <= 8) return total;
    }
    if (
      /\b2e\s+(?:halve|gratis|voor|met|\d+\s*%|-?\s*\d+%)/i.test(text) ||
      /\b2\.\s+zum\s+halben\b/i.test(text) ||
      /\b2[eè]me\b/i.test(text)
    ) {
      return 2;
    }
    const bundle = /\b([2-6])\s+(?:voor|für|pour|for)\s*€?\s*\d/i.exec(text);
    if (bundle) {
      const n = Number(bundle[1]);
      if (n >= 2 && n <= 6) return n;
    }
  }
  return 1;
}

/** Estimates the effective per-unit price in cents when buying `suggestedCount` of a promoted tile. */
export function effectivePromoUnitCents(tile: ProductTile, suggestedCount: number): number {
  if (tile.priceRanges?.length) {
    let best = tile.displayPrice;
    for (const tier of tile.priceRanges) {
      const from =
        (tier as { from_quantity?: number; fromQuantity?: number }).from_quantity ??
        (tier as { fromQuantity?: number }).fromQuantity;
      const unitPrice = (tier as { price?: number }).price;
      if (
        typeof from === 'number' &&
        typeof unitPrice === 'number' &&
        from <= suggestedCount &&
        unitPrice > 0 &&
        unitPrice < best
      ) {
        best = unitPrice;
      }
    }
    if (best < tile.displayPrice) return best;
  }
  const labels = tile.labels.map((l) => l.text).filter((x): x is string => Boolean(x));
  for (const raw of labels) {
    const text = raw.toLowerCase();
    const plus = /\b([1-5])\s*\+\s*([1-3])\b/.exec(text);
    if (plus) {
      const paid = Number(plus[1]);
      const free = Number(plus[2]);
      if (paid > 0 && free > 0) return Math.round((tile.displayPrice * paid) / (paid + free));
    }
    if (/\b2e\s+halve\b|\b2\.\s+zum\s+halben\b/i.test(text)) {
      return Math.round(tile.displayPrice * 0.75);
    }
    const bundlePrice = /\b([2-6])\s+(?:voor|für|pour|for)\s*€?\s*(\d+)(?:[.,](\d{1,2}))?/i.exec(text);
    if (bundlePrice) {
      const qty = Number(bundlePrice[1]);
      const euros = Number(bundlePrice[2]);
      const cents = bundlePrice[3] ? Number(bundlePrice[3].padEnd(2, '0')) : 0;
      const totalCents = euros * 100 + cents;
      if (qty > 0 && totalCents > 0) return Math.round(totalCents / qty);
    }
  }
  return tile.displayPrice;
}

export function compactTile(t: ProductTile, extra?: { boughtBefore?: boolean; section?: string | null }) {
  const promo = t.labels.map((l) => l.text).filter((x): x is string => Boolean(x));
  return {
    productId: t.id,
    name:
      t.brand && !t.name.toLowerCase().startsWith(t.brand.toLowerCase()) ? `${t.brand} ${t.name}` : t.name,
    unitQuantity: t.unitQuantity,
    price: formatEuros(t.displayPrice),
    priceCents: t.displayPrice,
    ...(t.originalPrice !== null ? { originalPrice: formatEuros(t.originalPrice) } : {}),
    ...(t.unitPrice ? { unitPrice: t.unitPrice } : {}),
    ...(t.imageId ? { imageId: t.imageId } : {}),
    ...(promo.length ? { promo } : {}),
    ...(t.isUnavailable ? { available: false } : {}),
    ...(extra?.boughtBefore ? { boughtBefore: true } : {}),
    ...(extra?.section ? { section: extra.section } : {}),
  };
}

export function compactSearch(results: SearchResults, limit: number) {
  const seen = new Set<string>();
  const products: ReturnType<typeof compactTile>[] = [];
  for (const section of results.products?.sections ?? []) {
    const boughtBefore = section.type === 'RFY';
    for (const tile of section.products) {
      if (seen.has(tile.id)) continue;
      seen.add(tile.id);
      products.push(compactTile(tile, { boughtBefore, section: section.title }));
      if (products.length >= limit) break;
    }
    if (products.length >= limit) break;
  }
  const recipes = results.recipes.slice(0, limit).map((r) => ({
    recipeId: r.id,
    name: r.name,
    ...(r.subtitle ? { subtitle: r.subtitle } : {}),
    ...(r.cookingTimeMinutes !== null ? { cookingTimeMinutes: r.cookingTimeMinutes } : {}),
    ...(r.tags.length ? { tags: r.tags } : {}),
  }));
  return {
    query: results.query,
    ...(results.correctedQuery ? { correctedQuery: results.correctedQuery } : {}),
    ...(products.length ? { products } : {}),
    ...(recipes.length ? { recipes } : {}),
    ...(products.length === 0 && recipes.length === 0 ? { products: [], recipes: [] } : {}),
  };
}

export function compactProduct(product: Product, alternatives?: CheaperAlternatives | null) {
  return {
    productId: product.id,
    name: product.name,
    ...(product.brand ? { brand: product.brand } : {}),
    unitQuantity: product.unitQuantity,
    price: formatEuros(product.displayPrice),
    priceCents: product.displayPrice,
    ...(product.originalPrice !== null ? { originalPrice: formatEuros(product.originalPrice) } : {}),
    ...(product.imageIds[0] ? { imageId: product.imageIds[0] } : {}),
    ...(product.unitPrice ? { unitPrice: product.unitPrice } : {}),
    ...(product.comparisonPrice
      ? {
          comparisonPrice: `${formatEuros(product.comparisonPrice.price)}/${product.comparisonPrice.unit}`,
        }
      : {}),
    ...(product.promotion ? { promotion: product.promotion.label } : {}),
    ...(product.labels.length ? { labels: product.labels.map((l) => l.text) } : {}),
    ...(product.description ? { description: product.description.slice(0, 600) } : {}),
    ...(product.allergenGroups.contains.length || product.allergenGroups.mayContain.length
      ? {
          allergens: {
            contains: product.allergenGroups.contains.map((a) => a.text),
            mayContain: product.allergenGroups.mayContain.map((a) => a.text),
          },
        }
      : {}),
    ...(product.infoSections.length
      ? {
          info: product.infoSections.slice(0, 5).map((s) => ({
            title: s.title,
            content: s.content.slice(0, 800),
          })),
        }
      : {}),
    ...(product.nutritionRows.length
      ? {
          nutrition: product.nutritionRows
            .filter((r) => r.value !== null)
            .slice(0, 15)
            .map((r) => `${r.label}: ${r.value}`),
        }
      : {}),
    ...(alternatives
      ? {
          cheaperAlternatives: alternatives.alternatives.slice(0, 6).map((a) => ({
            productId: a.id,
            name: a.name,
            unitQuantity: a.unitQuantity,
            price: formatEuros(a.displayPrice),
            ...(a.imageId ? { imageId: a.imageId } : {}),
            comparisonPrice: `${formatEuros(a.comparisonPrice.price)}/${a.comparisonPrice.unit}`,
            savingPerUnit: `${formatEuros(a.savingPerUnit)}/${a.comparisonPrice.unit}`,
          })),
        }
      : {}),
  };
}

function compactCartItem(item: CartLineItem) {
  return {
    productId: item.productId,
    name: item.name,
    unitQuantity: item.unitQuantity,
    quantity: item.quantity,
    price: formatEuros(item.displayPrice),
    priceCents: item.displayPrice,
    ...(item.originalPrice !== null ? { originalPrice: formatEuros(item.originalPrice) } : {}),
    ...(item.imageId ? { imageId: item.imageId } : {}),
    ...(item.labels.length ? { labels: item.labels.map((l) => l.text) } : {}),
    ...(item.isUnavailable
      ? {
          available: false,
          ...(item.unavailableReason ? { unavailableReason: item.unavailableReason } : {}),
          ...(item.replacements.length
            ? { replacementIds: item.replacements.slice(0, 4).map((r) => r.id) }
            : {}),
        }
      : {}),
    ...(item.recipeId ? { recipeId: item.recipeId } : {}),
  };
}

export function compactCart(cart: Cart) {
  const belowMin =
    cart.minimumOrderValue !== null && cart.totalPrice < cart.minimumOrderValue
      ? cart.minimumOrderValue - cart.totalPrice
      : 0;
  return {
    itemCount: cart.totalCount,
    total: formatEuros(cart.totalPrice),
    totalCents: cart.totalPrice,
    ...(cart.discount > 0 ? { discount: formatEuros(cart.discount) } : {}),
    ...(cart.depositTotal > 0 ? { deposits: formatEuros(cart.depositTotal) } : {}),
    ...(cart.minimumOrderValue !== null
      ? {
          minimumOrderValue: formatEuros(cart.minimumOrderValue),
          ...(belowMin > 0 ? { remainingForMinimum: formatEuros(belowMin) } : { meetsMinimum: true }),
        }
      : {}),
    selectedSlot: cart.selectedSlot
      ? {
          slotId: cart.selectedSlot.slotId,
          windowStart: cart.selectedSlot.windowStart,
          windowEnd: cart.selectedSlot.windowEnd,
          explicit: cart.selectedSlot.isExplicitSelection,
        }
      : null,
    items: cart.items.map(compactCartItem),
    ...(cart.recipes.length
      ? {
          recipes: cart.recipes.map((r) => ({
            recipeId: r.id,
            title: r.title,
            ...(r.preTitle ? { portions: r.preTitle } : {}),
            ...(r.subtitle ? { subtitle: r.subtitle } : {}),
          })),
        }
      : {}),
  };
}

export function compactSlots(slots: DeliverySlots, dateFilter?: string | null) {
  const filtered = dateFilter ? slots.slots.filter((s) => s.windowStart.startsWith(dateFilter)) : slots.slots;
  return {
    selectedSlot: slots.selectedSlot
      ? {
          slotId: slots.selectedSlot.slotId,
          windowStart: slots.selectedSlot.windowStart,
          windowEnd: slots.selectedSlot.windowEnd,
          explicit: slots.selectedSlot.isExplicitSelection,
        }
      : null,
    slots: filtered.slice(0, 40).map((s) => ({
      slotId: s.slotId,
      windowStart: s.windowStart,
      windowEnd: s.windowEnd,
      cutOffTime: s.cutOffTime,
      available: s.isAvailable,
      selected: s.isSelected,
      ...(s.isGreenChoice ? { greenChoice: true } : {}),
      ...(s.minimumOrderValue !== null ? { minimumOrderValue: formatEuros(s.minimumOrderValue) } : {}),
    })),
  };
}

export function compactDeliverySummaries(summaries: readonly DeliverySummary[]) {
  return summaries.slice(0, 15).map((d) => ({
    deliveryId: d.id,
    status: d.status,
    windowStart: d.windowStart,
    windowEnd: d.windowEnd,
    itemCount: d.itemCount,
    total: formatEuros(d.totalPrice),
    totalCents: d.totalPrice,
  }));
}

export function compactDelivery(
  delivery: Delivery,
  includeItems: boolean,
  position?: DeliveryPosition | null,
) {
  return {
    deliveryId: delivery.id,
    status: delivery.status,
    windowStart: delivery.windowStart,
    windowEnd: delivery.windowEnd,
    itemCount: delivery.totalCount,
    total: formatEuros(delivery.totalPrice),
    totalCents: delivery.totalPrice,
    cancellable: delivery.cancellable,
    ...(position
      ? {
          tracking: {
            inProgress: position.inProgress,
            ...(position.eta ? { eta: new Date(position.eta).toISOString() } : {}),
            ...(position.etaWindowStart ? { etaWindowStart: position.etaWindowStart } : {}),
            ...(position.etaWindowEnd ? { etaWindowEnd: position.etaWindowEnd } : {}),
          },
        }
      : {}),
    ...(includeItems
      ? {
          items: delivery.orders.flatMap((o) => o.items.map(compactCartItem)),
        }
      : {}),
  };
}

export function compactFavorites(favs: Favorites, limit: number) {
  let remaining = limit;
  const aisles: Array<{
    aisleId: string;
    title: string;
    complete: boolean;
    products: ReturnType<typeof compactTile>[];
  }> = [];
  for (const aisle of favs.aisles) {
    if (remaining <= 0) break;
    if (!aisle.products.length) continue;
    const take = aisle.products.slice(0, remaining);
    remaining -= take.length;
    aisles.push({
      aisleId: aisle.id,
      title: aisle.title,
      complete: aisle.complete && take.length === aisle.products.length,
      products: take.map((p) => compactTile(p)),
    });
  }
  return { aisles };
}

export function compactFavoritesAisle(aisleId: string, products: ProductTile[], limit: number) {
  return {
    aisleId,
    products: products.slice(0, limit).map((p) => compactTile(p)),
  };
}

export function compactPromotions(promos: Promotions, sectionFilter: string | null, limit: number) {
  const needle = sectionFilter?.toLowerCase() ?? null;
  const matched = needle
    ? promos.sections.filter((s) => s.title.toLowerCase().includes(needle))
    : promos.sections;
  let remaining = limit;
  const sections: Array<{
    title: string;
    products: ReturnType<typeof compactTile>[];
    groups: Array<{ groupId: string; name: string; label: string | null; example: string | null }>;
  }> = [];
  for (const s of matched) {
    if (remaining <= 0) break;
    const prods = s.products.slice(0, remaining).map((p) => compactTile(p));
    remaining -= prods.length;
    const groups = s.groups.slice(0, Math.max(0, remaining)).map((g) => ({
      groupId: g.id,
      name: g.name,
      label: g.label,
      example: g.example,
    }));
    remaining -= groups.length;
    if (prods.length || groups.length) sections.push({ title: s.title, products: prods, groups });
  }
  return { sections };
}

export function compactPromotionGroup(group: PromotionGroupProducts, limit: number) {
  return {
    groupId: group.id,
    name: group.name,
    products: group.products.slice(0, limit).map((p) => compactTile(p)),
  };
}

export function compactRecipeSummaries(recipes: readonly RecipeSummary[]) {
  return recipes.slice(0, 30).map((r) => ({
    recipeId: r.id,
    name: r.name,
    ...(r.subtitle ? { subtitle: r.subtitle } : {}),
    ...(r.cookingTimeMinutes !== null ? { cookingTimeMinutes: r.cookingTimeMinutes } : {}),
    ...(r.tags.length ? { tags: r.tags } : {}),
  }));
}

export function compactReplacements(res: CartReplacements, limit = 8) {
  return {
    productId: res.productId,
    ...(res.reason ? { reason: res.reason } : {}),
    replacements: res.replacements.slice(0, limit).map((tile) => compactTile(tile)),
  };
}

export function compactRecipe(recipe: Recipe) {
  return {
    recipeId: recipe.id,
    name: recipe.name,
    portions: recipe.portions,
    defaultPortions: recipe.defaultPortions,
    isSaved: recipe.isSaved,
    ...(recipe.cookingTimeMinutes !== null ? { cookingTimeMinutes: recipe.cookingTimeMinutes } : {}),
    ...(recipe.description ? { description: recipe.description.slice(0, 400) } : {}),
    ...(recipe.allergens.contains.length || recipe.allergens.mayContain.length
      ? { allergens: recipe.allergens }
      : {}),
    ingredients: recipe.ingredients.map((i) => ({
      productId: i.sellingUnitId,
      name: i.name,
      quantity: i.quantity,
      ...(i.unitQuantity ? { unitQuantity: i.unitQuantity } : {}),
      ...(i.neededText ? { needed: i.neededText } : {}),
      ...(i.price !== null ? { price: formatEuros(i.price) } : {}),
      selectedByDefault: i.checked,
      ...(i.isAvailable ? {} : { available: false, reason: i.unavailableReason }),
    })),
    ...(recipe.steps.length ? { steps: recipe.steps } : {}),
  };
}
