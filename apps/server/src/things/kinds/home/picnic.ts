/**
 * Picnic's connection page (docs/decisions/picnic.md): current shopping cart, selected delivery slot and next
 * scheduled delivery, read calmly through `WhombatPicnicClient`. No Worth a look alerts (empty cart is normal) and
 * longer caches (5 min on page open, 30 min on background health passes) so Whombat never triggers Picnic's edge rate
 * limits. Checkout and payment stay in the Picnic app.
 */
import type { ThingLine, ThingPageItem, ThingPageKpi } from '@whombat/core';
import type PicnicClient from 'picnic-api';
import type { CatalogConnectionRow } from '../../../connections/types';
import { picnicClientForRow, picnicGeneration } from '../../../picnic/client';
import { formatEuros } from '../../../picnic/format';
import type { Services } from '../../../services';
import { clock, dateOf, dayMonth, line, plural } from '../../words';
import { loader, localDay, optional, seenOfView, viewOrProblem } from '../business/common';
import { cachedRead, latestRead } from '../read';
import type { KindModule } from '../registry';
import { countLine, inventory, liveList, slotPanels } from '../slots';
import type { KindCtx, KindView } from '../types';

const NAME = 'Picnic';
const PICNIC_URL = 'https://picnic.app/';
/** Page cache: 5 minutes; background Home glance (`seen`): 30 minutes to stay well below Picnic rate limits. */
const PAGE_CACHE_MS = 5 * 60_000;
const SEEN_CACHE_MS = 30 * 60_000;
const CART_ROWS = 25;

export interface PicnicSnapshot {
  readAt: Date;
  cart: PicnicClient.Types.cart.Cart;
  nextDelivery: PicnicClient.Types.delivery.DeliverySummary | null;
}

async function readPicnic(services: Services, row: CatalogConnectionRow, now: Date): Promise<PicnicSnapshot> {
  const client = picnicClientForRow(services, row);
  const [cart, deliveries] = await Promise.all([
    client.cart.getCart(),
    optional(client.delivery.getDeliverySummaries(['CURRENT'])),
  ]);
  const upcoming = (deliveries ?? [])
    .filter((d) => d.status === 'CURRENT')
    .sort((a, b) => (a.windowStart ?? '').localeCompare(b.windowStart ?? ''));
  return {
    readAt: now,
    cart,
    nextDelivery: upcoming[0] ?? null,
  };
}

const keyOf = (row: CatalogConnectionRow) => `picnic:${row.id}:${picnicGeneration(row.id)}`;

function windowWords(startIso: string | null, endIso: string | null, now: Date, timeZone: string): string {
  const start = dateOf(startIso);
  if (!start) return 'Scheduled';
  const end = dateOf(endIso);
  const today = localDay(now, timeZone);
  const day = localDay(start, timeZone);
  const prefix = day === today ? 'Today' : dayMonth(start, timeZone);
  const time = end ? `${clock(start, timeZone)}–${clock(end, timeZone)}` : clock(start, timeZone);
  return `${prefix} ${time}`;
}

export function picnicView(snapshot: PicnicSnapshot, now: Date, timeZone: string): KindView {
  const { cart, nextDelivery } = snapshot;
  const open = { label: 'Open Picnic', url: PICNIC_URL };
  const items: ThingPageItem[] = cart.items.slice(0, CART_ROWS).map((item) => {
    const bits = [`×${item.quantity}`, item.unitQuantity, item.isUnavailable ? 'Unavailable' : ''].filter(
      Boolean,
    );
    return {
      id: item.productId,
      title: item.name,
      detail: bits.join(' · '),
      right: formatEuros(item.displayPrice),
      ...(item.isUnavailable ? { tone: 'warn' as const } : {}),
    };
  });

  const slot = cart.selectedSlot;
  const slotText = slot?.windowStart
    ? windowWords(slot.windowStart, slot.windowEnd, now, timeZone)
    : 'Not picked yet';
  const minGap =
    cart.minimumOrderValue !== null && cart.totalPrice < cart.minimumOrderValue
      ? cart.minimumOrderValue - cart.totalPrice
      : 0;

  const counts: ThingPageItem[] = [
    countLine({
      id: 'cart',
      icon: 'money',
      title: 'Shopping cart',
      value: formatEuros(cart.totalPrice),
      note:
        cart.totalCount === 0
          ? 'Empty'
          : minGap > 0
            ? `${plural(cart.totalCount, 'item')} · ${formatEuros(minGap)} to minimum`
            : plural(cart.totalCount, 'item'),
      ...(minGap > 0 && cart.totalCount > 0 ? { noteTone: 'warn' as const } : {}),
    }),
    countLine({
      id: 'slot',
      icon: 'clock',
      title: 'Delivery slot',
      value: slot?.windowStart ? slotText : 'None',
      ...(slot?.windowStart
        ? { note: slot.isExplicitSelection ? 'Picked' : 'Suggested' }
        : { note: 'Pick a slot when ready' }),
    }),
    countLine({
      id: 'delivery',
      icon: 'door',
      title: 'Next delivery',
      value: nextDelivery
        ? windowWords(nextDelivery.windowStart, nextDelivery.windowEnd, now, timeZone)
        : 'None',
      ...(nextDelivery
        ? {
            note: `${plural(nextDelivery.itemCount, 'item')} · ${formatEuros(nextDelivery.totalPrice)}`,
            noteTone: 'ok' as const,
          }
        : { note: 'No upcoming delivery' }),
    }),
  ];

  const meta = [
    cart.totalCount > 0 ? `${plural(cart.totalCount, 'item')} · ${formatEuros(cart.totalPrice)}` : 'Empty',
    slot?.windowStart ? slotText : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const facts: ThingLine[] = [
    line(
      cart.totalCount > 0
        ? `**${cart.totalCount}** in cart · ${formatEuros(cart.totalPrice)}`
        : 'Cart is empty',
    ),
  ];
  if (nextDelivery) {
    facts.push(
      line(
        `Next delivery **${windowWords(nextDelivery.windowStart, nextDelivery.windowEnd, now, timeZone)}**`,
      ),
    );
  }
  facts.push(line('Beta · confirm and pay in the Picnic app'));

  const badge = nextDelivery
    ? `Delivery ${windowWords(nextDelivery.windowStart, nextDelivery.windowEnd, now, timeZone)}`
    : cart.totalCount > 0
      ? `${plural(cart.totalCount, 'item')} in cart`
      : 'Cart empty';

  return {
    kpis: [],
    charts: [],
    machine: 'after',
    notices: [],
    ...slotPanels({
      live: liveList({
        id: 'cart',
        title: 'Shopping cart',
        meta,
        link: { kind: 'url', label: 'Open Picnic', url: PICNIC_URL },
        items,
        empty: 'Your Picnic cart is empty.',
      }),
      inventory: inventory({ id: 'summary', title: 'Cart and delivery', items: counts }),
    }),
    tabs: [],
    facts,
    status: { status: 'ok', badge },
    open,
    actions: [],
    readAt: snapshot.readAt,
    suggestions: ['What’s in my cart?', 'Show this week’s offers', 'Pick a delivery slot'],
  };
}

function picnicCardView(snapshot: PicnicSnapshot, now: Date, timeZone: string): KindView {
  const { cart, nextDelivery } = snapshot;
  const kpis: ThingPageKpi[] = [
    {
      key: 'cart',
      label: 'Cart',
      value: cart.totalCount > 0 ? formatEuros(cart.totalPrice) : 'Empty',
      sub: cart.totalCount > 0 ? plural(cart.totalCount, 'item') : '0 items',
    },
    ...(nextDelivery
      ? [
          {
            key: 'delivery',
            label: 'Next delivery',
            value: windowWords(nextDelivery.windowStart, nextDelivery.windowEnd, now, timeZone),
            sub: `${plural(nextDelivery.itemCount, 'item')} · ${formatEuros(nextDelivery.totalPrice)}`,
            color: 'green' as const,
          },
        ]
      : []),
  ];
  return { ...picnicView(snapshot, now, timeZone), kpis };
}

export async function picnicPage(ctx: KindCtx): Promise<KindView> {
  const open = { label: 'Open Picnic', url: PICNIC_URL };
  const read = await latestRead(
    ctx.services,
    keyOf(ctx.row),
    ctx.row,
    loader(NAME, () => readPicnic(ctx.services, ctx.row, ctx.now)),
    { ttlMs: PAGE_CACHE_MS },
  );
  return viewOrProblem(read, NAME, open, (snapshot) => picnicView(snapshot, ctx.now, ctx.timeZone));
}

export const PICNIC_KIND: KindModule = {
  page: picnicPage,
  checks: [],
  prefetch: (services, row, now) =>
    latestRead(
      services,
      keyOf(row),
      row,
      loader(NAME, () => readPicnic(services, row, now)),
      { ttlMs: PAGE_CACHE_MS },
    ),
  seen: async (services, row, now, timeZone) => {
    const snapshot = await cachedRead(
      services,
      `picnic-seen:${row.id}:${picnicGeneration(row.id)}`,
      row,
      loader(NAME, () => readPicnic(services, row, now)),
      SEEN_CACHE_MS,
    );
    return seenOfView(picnicCardView(snapshot, now, timeZone), ['cart', 'delivery']);
  },
};
