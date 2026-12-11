/**
 * Interactive buttons on the Picnic connection page (`things.action`): add/remove cart items, swap an unavailable cart
 * item for Picnic's top available replacement, and pick a delivery slot. Every button runs as an everyday control (no
 * burrow log clutter), bumps Picnic's cache generation and never touches checkout or payment.
 */
import PicnicClient from 'picnic-api';
import { badRequest } from '../../../lib/errors';
import { bumpPicnicGeneration, picnicClientForRow } from '../../../picnic/client';
import type { KindAction, KindActionCtx, KindActionInput } from '../registry';

function parseProductId(input: KindActionInput): string {
  const id = typeof input.target === 'string' ? input.target.trim() : '';
  if (!id || id.length > 80) throw badRequest('Missing Picnic product id.');
  return id;
}

function parseSlotId(input: KindActionInput): string {
  const id = typeof input.target === 'string' ? input.target.trim() : '';
  if (!id || id.length > 120) throw badRequest('Missing Picnic delivery slot id.');
  return id;
}

function parseQuantity(input: KindActionInput): number {
  if (input.value === undefined) return 1;
  if (
    typeof input.value !== 'number' ||
    !Number.isInteger(input.value) ||
    input.value < 1 ||
    input.value > 50
  ) {
    throw badRequest('Quantity must be a whole number from 1 to 50.');
  }
  return input.value;
}

function mapPicnicError(err: unknown): never {
  if (PicnicClient.isProductNotFoundError(err)) {
    throw badRequest('That product isn’t available at your Picnic address.');
  }
  if (PicnicClient.isPicnicApiError(err)) {
    if (err.status === 401) {
      throw badRequest('Picnic signed Whombat out. Sign in again on this page.');
    }
    if (err.status === 429 || (err.status === 403 && !err.code)) {
      throw badRequest('Picnic temporarily slowed down requests. Wait a moment and try again.');
    }
    throw badRequest(`Picnic answered ${err.status}${err.code ? ` (${err.code})` : ''}.`);
  }
  throw err;
}

async function runAction<T>(ctx: KindActionCtx, work: () => Promise<T>): Promise<T> {
  try {
    const res = await work();
    bumpPicnicGeneration(ctx.row.id, ctx.services);
    return res;
  } catch (err) {
    mapPicnicError(err);
  }
}

export const PICNIC_ACTIONS: Readonly<Record<string, KindAction>> = {
  cart_add: async (ctx, input) => {
    const productId = parseProductId(input);
    const qty = parseQuantity(input);
    const client = picnicClientForRow(ctx.services, ctx.row);
    const cart = await runAction(ctx, () => client.cart.addProductToCart(productId, qty));
    const item = cart.items.find((i) => i.productId === productId);
    const label = item?.name ? `${item.name} (×${item.quantity})` : 'the item';
    return {
      title: `Added ${label} to Picnic cart`,
      message: `Added to your Picnic cart.`,
      everyday: true,
    };
  },

  cart_remove: async (ctx, input) => {
    const productId = parseProductId(input);
    const qty = parseQuantity(input);
    const client = picnicClientForRow(ctx.services, ctx.row);
    await runAction(ctx, () => client.cart.removeProductFromCart(productId, qty));
    return {
      title: 'Updated Picnic cart',
      message: 'Updated your Picnic cart.',
      everyday: true,
    };
  },

  cart_swap: async (ctx, input) => {
    const productId = parseProductId(input);
    const client = picnicClientForRow(ctx.services, ctx.row);
    const cart = await client.cart.getCart();
    const existing = cart.items.find((i) => i.productId === productId);
    if (!existing) throw badRequest('That item is no longer in your Picnic cart.');

    const replRes = await client.cart.getReplacements(productId).catch(() => null);
    const bestTile = replRes?.replacements.find((r) => !r.isUnavailable) ?? null;
    const replacementId = bestTile?.id ?? existing.replacements[0]?.id ?? null;
    if (!replacementId) throw badRequest('Picnic has no replacement listed for that item right now.');

    const qty = Math.max(1, existing.quantity);
    await runAction(ctx, async () => {
      await client.cart.removeProductFromCart(productId, qty);
      await client.cart.addProductToCart(replacementId, qty);
    });
    const name = bestTile?.name ?? 'Picnic’s suggested replacement';
    return {
      title: `Swapped ${existing.name} for ${name}`,
      message: `Swapped for ${name}.`,
      everyday: true,
    };
  },

  select_slot: async (ctx, input) => {
    const slotId = parseSlotId(input);
    const client = picnicClientForRow(ctx.services, ctx.row);
    await runAction(ctx, () => client.cart.setDeliverySlot(slotId));
    return {
      title: 'Picked Picnic delivery slot',
      message: 'Picked that delivery slot. Confirm and pay in the Picnic app when ready.',
      everyday: true,
    };
  },
};
