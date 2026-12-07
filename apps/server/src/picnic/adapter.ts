/**
 * Typed tools adapter for Picnic (docs/decisions/picnic.md): 8 reads and 5 cart/slot/recipe writes, powered by
 * `picnic-api` routed through Whombat's `signedConnectionFetch` and `connectionFetch`. Never exposes checkout or
 * payment routes.
 */
import {
  PicnicCartAddArgs,
  PicnicCartSetArgs,
  PicnicDeliveriesArgs,
  PicnicFavoritesArgs,
  PicnicProductArgs,
  PicnicPromotionsArgs,
  PicnicRecipeCartArgs,
  PicnicRecipesArgs,
  PicnicSearchArgs,
  PicnicSlotSelectArgs,
  PicnicSlotsArgs,
} from '@whombat/core';
import PicnicClient from 'picnic-api';
import type { z } from 'zod';
import type { Adapter, AdapterContext } from '../connections/adapters/types';
import { type CallOutput, ConnectionArgumentError, renderBody } from '../connections/request';
import { bumpPicnicGeneration, picnicClientForAdapter } from './client';
import {
  compactCart,
  compactDelivery,
  compactDeliverySummaries,
  compactFavorites,
  compactFavoritesAisle,
  compactProduct,
  compactPromotionGroup,
  compactPromotions,
  compactRecipe,
  compactRecipeSummaries,
  compactSearch,
  compactSlots,
  extractRecipeId,
} from './format';

function parseArgs<T>(schema: z.ZodType<T>, raw: Readonly<Record<string, unknown>>): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path?.length ? `${issue.path.join('.')}: ` : '';
    throw new ConnectionArgumentError(`${path}${issue?.message ?? 'Invalid arguments.'}`);
  }
  return parsed.data;
}

function okJson(value: unknown): CallOutput {
  const text = JSON.stringify(value);
  const rendered = renderBody({ headers: { 'content-type': 'application/json' }, body: Buffer.from(text) });
  return {
    content: rendered.text,
    isError: false,
    truncated: rendered.truncated,
    httpStatus: 200,
    bytes: Buffer.byteLength(text, 'utf8'),
  };
}

function failOutput(message: string, httpStatus?: number): CallOutput {
  return {
    content: message,
    isError: true,
    truncated: false,
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    bytes: Buffer.byteLength(message, 'utf8'),
  };
}

async function runPicnic(
  ctx: AdapterContext,
  work: (client: ReturnType<typeof picnicClientForAdapter>) => Promise<unknown>,
  mutated = false,
): Promise<CallOutput> {
  const client = picnicClientForAdapter(ctx);
  try {
    const result = await work(client);
    if (mutated && ctx.call) bumpPicnicGeneration(ctx.call.connectionId);
    return okJson(result);
  } catch (err) {
    if (err instanceof ConnectionArgumentError) throw err;
    if (PicnicClient.isProductNotFoundError(err)) {
      return failOutput('That product wasn’t found or isn’t available at your Picnic address.', 404);
    }
    if (PicnicClient.isUnexpectedPageFormatError(err)) {
      return failOutput(
        'Picnic changed the format of that page (this connector is in Beta). Try another tool or check the Picnic app.',
      );
    }
    if (PicnicClient.isPicnicApiError(err)) {
      if (err.status === 401) {
        return failOutput('Picnic signed Whombat out. Sign in again on the Picnic connection page.', 401);
      }
      if (err.status === 429 || (err.status === 403 && !err.code)) {
        return failOutput(
          'Picnic temporarily slowed down requests. Wait a moment and try again.',
          err.status,
        );
      }
      return failOutput(`Picnic answered ${err.status}${err.code ? ` (${err.code})` : ''}.`, err.status);
    }
    throw err;
  }
}

export const PICNIC_ADAPTER: Adapter = {
  picnic_search: (ctx, raw) => {
    const args = parseArgs(PicnicSearchArgs, raw);
    return runPicnic(ctx, async (client) => {
      const results = await client.catalog.getSearchResults(args.query, {
        ...(args.sorting ? { sorting: args.sorting } : {}),
        ...(args.context === 'MEALS' ? { context: 'MEALS' } : {}),
      });
      return compactSearch(results, args.limit ?? 10);
    });
  },

  picnic_product: (ctx, raw) => {
    const args = parseArgs(PicnicProductArgs, raw);
    return runPicnic(ctx, async (client) => {
      const product = await client.catalog.getProduct(args.productId);
      const alternatives = args.cheaperAlternatives
        ? await client.catalog.getCheaperAlternatives(args.productId).catch(() => null)
        : null;
      return compactProduct(product, alternatives);
    });
  },

  picnic_cart: (ctx) => runPicnic(ctx, async (client) => compactCart(await client.cart.getCart())),

  picnic_slots: (ctx, raw) => {
    const args = parseArgs(PicnicSlotsArgs, raw);
    return runPicnic(ctx, async (client) => compactSlots(await client.cart.getDeliverySlots(), args.date));
  },

  picnic_deliveries: (ctx, raw) => {
    const args = parseArgs(PicnicDeliveriesArgs, raw);
    return runPicnic(ctx, async (client) => {
      if (args.deliveryId) {
        const delivery = await client.delivery.getDelivery(args.deliveryId);
        const position =
          delivery.status === 'CURRENT'
            ? await client.delivery.getDeliveryPosition(args.deliveryId).catch(() => null)
            : null;
        return compactDelivery(delivery, args.includeItems === true, position);
      }
      const status = args.status ?? 'upcoming';
      const filter = status === 'upcoming' ? ['CURRENT'] : status === 'past' ? ['COMPLETED'] : [];
      const summaries = await client.delivery.getDeliverySummaries(filter);
      return { deliveries: compactDeliverySummaries(summaries) };
    });
  },

  picnic_favorites: (ctx, raw) => {
    const args = parseArgs(PicnicFavoritesArgs, raw);
    return runPicnic(ctx, async (client) => {
      const limit = args.limit ?? 30;
      if (args.aisleId) {
        return compactFavoritesAisle(
          args.aisleId,
          await client.catalog.getFavoritesInAisle(args.aisleId),
          limit,
        );
      }
      return compactFavorites(await client.catalog.getFavorites(), limit);
    });
  },

  picnic_promotions: (ctx, raw) => {
    const args = parseArgs(PicnicPromotionsArgs, raw);
    return runPicnic(ctx, async (client) => {
      const limit = args.limit ?? 20;
      if (args.groupId) {
        return compactPromotionGroup(await client.catalog.getPromotionGroup(args.groupId), limit);
      }
      return compactPromotions(await client.catalog.getPromotions(), args.section ?? null, limit);
    });
  },

  picnic_recipes: (ctx, raw) => {
    const args = parseArgs(PicnicRecipesArgs, raw);
    return runPicnic(ctx, async (client) => {
      const action = args.action ?? 'saved';
      if (action === 'get') {
        if (!args.recipeId) throw new ConnectionArgumentError('recipeId: required when action is get.');
        const id = extractRecipeId(args.recipeId);
        const recipe = await client.recipe.getRecipe(id, {
          ...(args.portions !== undefined ? { portions: args.portions } : {}),
        });
        return compactRecipe(recipe);
      }
      if (action === 'own') {
        return { recipes: compactRecipeSummaries(await client.recipe.getUserDefinedRecipes()) };
      }
      return { recipes: compactRecipeSummaries(await client.recipe.getSavedRecipes()) };
    });
  },

  picnic_cart_add: (ctx, raw) => {
    const args = parseArgs(PicnicCartAddArgs, raw);
    return runPicnic(
      ctx,
      async (client) => {
        let cart: PicnicClient.Types.cart.Cart | null = null;
        const failed: Array<{ productId: string; reason: string }> = [];
        for (const item of args.items) {
          try {
            cart = await client.cart.addProductToCart(item.productId, item.count);
          } catch (err) {
            if (PicnicClient.isPicnicApiError(err) && err.status === 401) throw err;
            failed.push({
              productId: item.productId,
              reason: PicnicClient.isPicnicApiError(err)
                ? `${err.status}${err.code ? ` (${err.code})` : ''}`
                : 'Could not add',
            });
          }
        }
        const latest = cart ?? (await client.cart.getCart());
        return {
          cart: compactCart(latest),
          ...(failed.length ? { failed } : {}),
        };
      },
      true,
    );
  },

  picnic_cart_set: (ctx, raw) => {
    const args = parseArgs(PicnicCartSetArgs, raw);
    return runPicnic(
      ctx,
      async (client) => {
        const before = await client.cart.getCart();
        const existing = before.items.find((i) => i.productId === args.productId)?.quantity ?? 0;
        const delta = args.count - existing;
        let updated = before;
        if (delta > 0) {
          updated = await client.cart.addProductToCart(args.productId, delta);
        } else if (delta < 0) {
          updated = await client.cart.removeProductFromCart(args.productId, -delta);
        }
        return { cart: compactCart(updated) };
      },
      true,
    );
  },

  picnic_cart_clear: (ctx) =>
    runPicnic(ctx, async (client) => ({ cart: compactCart(await client.cart.clearCart()) }), true),

  picnic_slot_select: (ctx, raw) => {
    const args = parseArgs(PicnicSlotSelectArgs, raw);
    return runPicnic(
      ctx,
      async (client) => ({ cart: compactCart(await client.cart.setDeliverySlot(args.slotId)) }),
      true,
    );
  },

  picnic_recipe_cart: (ctx, raw) => {
    const args = parseArgs(PicnicRecipeCartArgs, raw);
    return runPicnic(
      ctx,
      async (client) => {
        const id = extractRecipeId(args.recipeId);
        if (args.action === 'remove') {
          await client.recipe.removeRecipeFromCart(id);
        } else {
          await client.recipe.addRecipeToCart(id, {
            ...(args.portions !== undefined ? { portions: args.portions } : {}),
            ...(args.dayOffset !== undefined ? { dayOffset: args.dayOffset } : {}),
          });
        }
        return { cart: compactCart(await client.cart.getCart()) };
      },
      true,
    );
  },
};
