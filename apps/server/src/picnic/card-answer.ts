/**
 * Executes a person's submission on an interactive Picnic product card (`guide: 'picnic'`): validates access (`manage`),
 * adds each ticked item with its configured count to the person's Picnic cart, bumps the Picnic page cache generation
 * and returns the locked summary line.
 */
import { type GuideActBody, type GuideCard, PICNIC_CARD_CHOICES, PICNIC_CARD_DECLINE } from '@whombat/core';
import PicnicClient from 'picnic-api';
import type { z } from 'zod';
import { visibleConnection } from '../connections/store';
import { badRequest, forbidden } from '../lib/errors';
import type { Services } from '../services';
import { formatPicnicCartAnswer, type SavedPicnicAnswer } from './card';
import { bumpPicnicGeneration, picnicClientForRow } from './client';

/**
 * Answers a `picnic` product picker card before the commit locks it. Returns `undefined` for non-Picnic cards.
 */
export async function answerPicnicCartCard(
  services: Services,
  burrowId: string,
  card: GuideCard,
  body: z.output<typeof GuideActBody>,
): Promise<SavedPicnicAnswer | undefined> {
  if (card.guide !== 'picnic' || !card.picnicCart) return undefined;
  if (body.actionId === PICNIC_CARD_DECLINE) {
    return { outcome: 'declined', label: 'Skipped.' };
  }
  if (body.actionId !== PICNIC_CARD_CHOICES) return undefined;

  const chosenIds = new Set(body.optionIds ?? []);
  const selected = card.picnicCart.items.filter((item) => chosenIds.has(item.optionId));
  if (selected.length === 0) throw badRequest('Pick at least one item to add.');

  const row = await visibleConnection(services.db, { burrowId }, card.picnicCart.connectionId);
  if (row.catalogId !== 'picnic' || row.status !== 'active') {
    throw badRequest('That Picnic connection isn’t available right now.');
  }
  if (row.access !== 'manage') {
    throw forbidden(
      'Picnic is set to Look only. Switch it to Manage on the Picnic connection page to add items.',
    );
  }

  const client = picnicClientForRow(services, row);
  let latestCart: PicnicClient.Types.cart.Cart | null = null;
  let addedCount = 0;
  let totalUnits = 0;
  let failedCount = 0;

  for (const item of selected) {
    try {
      latestCart = await client.cart.addProductToCart(item.productId, item.count);
      addedCount += 1;
      totalUnits += item.count;
    } catch (err) {
      if (PicnicClient.isPicnicApiError(err)) {
        if (err.status === 401) {
          throw badRequest('Picnic signed Whombat out. Sign in again on the Picnic connection page.');
        }
        if (err.status === 429 || (err.status === 403 && !err.code)) {
          throw badRequest('Picnic temporarily slowed down requests. Wait a moment and try again.');
        }
      }
      failedCount += 1;
    }
  }

  if (addedCount === 0 || !latestCart) {
    throw badRequest('Couldn’t add those items to Picnic right now. Try again in a moment.');
  }

  bumpPicnicGeneration(row.id, services);

  return {
    outcome: 'added',
    label: formatPicnicCartAnswer({
      addedCount,
      failedCount,
      totalUnits,
      cartTotalCents: latestCart.totalPrice,
      discountCents: latestCart.discount,
      minimumOrderCents: latestCart.minimumOrderValue,
    }),
  };
}
