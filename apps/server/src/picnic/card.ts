/**
 * Builds interactive Picnic product picker cards (`GuideCard` with `guide: 'picnic'`) for Chat: real Picnic product
 * photos signed via `picnicImageRef`, promo badges, right-side price/qty figures and one-tap Add selected to cart.
 * Pure — holds no HTTP or DB imports so `picnic/adapter.ts` stays lightweight and cycle-free.
 */
import {
  GuideCard,
  type GuidePicnicCartItem,
  PICNIC_CARD_CHOICES,
  PICNIC_CARD_DECLINE,
  type PicnicShowProductsArgs,
} from '@whombat/core';
import type { z } from 'zod';
import type { KeyCustody } from '../keys/custody';
import { picnicImageRef } from '../things/image-refs';
import { formatEuros } from './format';

/** How the route answered a `picnic` product picker card before the commit that locks it. */
export interface SavedPicnicAnswer {
  outcome: 'added' | 'declined';
  label: string;
}

type ShowProductsInput = z.output<typeof PicnicShowProductsArgs>;

function formatOptionRight(price: string | undefined, count: number): string | undefined {
  const cleanPrice = price?.trim();
  if (cleanPrice && count > 1) {
    // Skip appending `· ×2` when the price text already specifies the bundle count (e.g. “2 for €4.99”).
    if (/^\d+\s*(?:for|voor|für|pour|×|x)\b/i.test(cleanPrice)) return cleanPrice.slice(0, 40);
    return `${cleanPrice} · ×${count}`.slice(0, 40);
  }
  if (cleanPrice) return cleanPrice.slice(0, 40);
  if (count > 1) return `×${count}`;
  return undefined;
}

/** Builds a validated interactive Picnic product card ready to post into Chat via `postTurnCard`. */
export function buildPicnicProductCard(args: {
  custody: Pick<KeyCustody, 'mac'>;
  connectionId: string;
  now: Date;
  input: ShowProductsInput;
}): GuideCard {
  const thing = `connection:${args.connectionId}`;
  const refCtx = {
    services: { custody: args.custody },
    row: { id: args.connectionId },
    now: args.now,
  };

  const cartItems: GuidePicnicCartItem[] = [];
  const defaultSelected: string[] = [];
  const options = args.input.items.map((item, idx) => {
    const optionId = `p${idx}`;
    const count = item.count ?? 1;
    cartItems.push({
      optionId,
      productId: item.productId,
      name: item.name,
      count,
    });
    if (item.selected) defaultSelected.push(optionId);

    const ref = picnicImageRef(refCtx, item.imageId, 'medium');
    const right = formatOptionRight(item.price, count);
    const badge = item.badge?.trim();

    return {
      id: optionId,
      title: item.name.slice(0, 80),
      description: (item.note ?? '').slice(0, 200),
      ...(ref ? { image: { thing, ref, alt: item.name.slice(0, 120) } } : {}),
      ...(right ? { right } : {}),
      ...(badge ? { badge: { label: badge.slice(0, 24), tone: 'ok' as const } } : {}),
    };
  });

  return GuideCard.parse({
    kind: 'guide',
    guide: 'picnic',
    node: 'pick',
    title: args.input.title.slice(0, 120),
    body: (args.input.body ?? '').slice(0, 400),
    state: 'open',
    blocks: [
      {
        type: 'choices',
        id: PICNIC_CARD_CHOICES,
        mode: 'multi',
        options,
        ...(defaultSelected.length ? { defaultSelected } : {}),
        submitLabel: (args.input.submitLabel ?? 'Add selected to cart').slice(0, 40),
      },
      {
        type: 'actions',
        actions: [{ id: PICNIC_CARD_DECLINE, label: 'Not now', style: 'quiet' }],
      },
    ],
    picnicCart: {
      connectionId: args.connectionId,
      items: cartItems,
    },
  });
}

/** Formats the concise locked-card summary line after adding ticked products to Picnic. */
export function formatPicnicCartAnswer(args: {
  addedCount: number;
  failedCount: number;
  totalUnits: number;
  cartTotalCents: number;
  discountCents: number;
  minimumOrderCents: number | null;
}): string {
  const addedPart =
    args.failedCount > 0
      ? `Added ${args.addedCount} of ${args.addedCount + args.failedCount} items (${args.failedCount} unavailable)`
      : args.totalUnits === 1
        ? 'Added 1 item'
        : `Added ${args.totalUnits} items`;

  const details: string[] = [];
  if (args.discountCents > 0) details.push(`saved ${formatEuros(args.discountCents)}`);
  if (args.minimumOrderCents !== null) {
    const gap = args.minimumOrderCents - args.cartTotalCents;
    if (gap > 0) {
      details.push(`${formatEuros(gap)} to ${formatEuros(args.minimumOrderCents)} min`);
    } else {
      details.push('ready in Picnic');
    }
  }
  const suffix = details.length ? ` (${details.join(' · ')})` : '';
  return `${addedPart} · Cart ${formatEuros(args.cartTotalCents)}${suffix}`.slice(0, 200);
}
