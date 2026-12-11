/**
 * Picnic's connection page (docs/decisions/picnic.md): current shopping cart with real product photos and inline
 * +1/−1/swap controls, personalized weekly offers shelf on the person's usuals, delivery slots tab with one-tap slot
 * picking, and live delivery ETA tracking on delivery day. No Worth a look alerts (empty cart is normal) and calm
 * caches (5 min cart/slots, 30 min personalized offers and background health passes) so Whombat never trips Picnic's
 * rate limits. Checkout and payment stay in the Picnic app.
 */
import type { ThingGalleryItem, ThingLine, ThingPageItem, ThingPageKpi, ThingPageTab } from '@whombat/core';
import type PicnicClient from 'picnic-api';
import type { CatalogConnectionRow } from '../../../connections/types';
import { picnicClientForRow, picnicGeneration } from '../../../picnic/client';
import { formatEuros } from '../../../picnic/format';
import { type MatchedOffer, readPersonalizedOffers } from '../../../picnic/offers';
import type { Services } from '../../../services';
import { picnicProductImage } from '../../image-refs';
import { clip, clock, dateOf, dayMonth, line, plural } from '../../words';
import { loader, localDay, optional, seenOfView, viewOrProblem } from '../business/common';
import { pageButton } from '../buttons';
import { cachedRead, latestRead } from '../read';
import type { KindModule } from '../registry';
import { countLine, inventory, liveRows, shelf, slotPanels } from '../slots';
import type { KindCtx, KindView } from '../types';
import { PICNIC_ACTIONS } from './picnic-actions';

const NAME = 'Picnic';
const PICNIC_URL = 'https://picnic.app/';
/** Page cache: 5 minutes for cart/slots/delivery; 30 minutes for offers & background Home glance (`seen`). */
const PAGE_CACHE_MS = 5 * 60_000;
const OFFERS_CACHE_MS = 30 * 60_000;
const SEEN_CACHE_MS = 30 * 60_000;
const CART_ROWS = 25;
const OFFERS_SHELF_MAX = 8;
const SLOTS_MAX = 16;

export interface PicnicSnapshot {
  readAt: Date;
  cart: PicnicClient.Types.cart.Cart;
  slots?: PicnicClient.Types.cart.DeliverySlots | null;
  nextDelivery: PicnicClient.Types.delivery.DeliverySummary | null;
  tracking?: PicnicClient.Types.delivery.DeliveryPosition | null;
  offers?: MatchedOffer[];
}

export interface PicnicPageContext {
  services: Pick<Services, 'custody'>;
  row: Pick<CatalogConnectionRow, 'id' | 'access' | 'label' | 'catalogId' | 'fields'>;
}

async function readPicnicCore(
  services: Services,
  row: CatalogConnectionRow,
  now: Date,
  options: { includeSlots: boolean; timeZone?: string },
): Promise<PicnicSnapshot> {
  const client = picnicClientForRow(services, row);
  const [cart, slots, deliveries] = await Promise.all([
    client.cart.getCart(),
    options.includeSlots ? optional(client.cart.getDeliverySlots()) : Promise.resolve(null),
    optional(client.delivery.getDeliverySummaries(['CURRENT'])),
  ]);
  const upcoming = (deliveries ?? [])
    .filter((d) => d.status === 'CURRENT')
    .sort((a, b) => (a.windowStart ?? '').localeCompare(b.windowStart ?? ''));
  const nextDelivery = upcoming[0] ?? null;

  // Read live driver ETA only on delivery day (when a current delivery starts today in the person's timezone).
  let tracking: PicnicClient.Types.delivery.DeliveryPosition | null = null;
  if (nextDelivery && options.includeSlots) {
    const start = dateOf(nextDelivery.windowStart);
    const sameDay =
      start && options.timeZone
        ? localDay(start, options.timeZone) === localDay(now, options.timeZone)
        : false;
    if (sameDay) {
      tracking = await optional(client.delivery.getDeliveryPosition(nextDelivery.id));
    }
  }

  return {
    readAt: now,
    cart,
    slots,
    nextDelivery,
    tracking,
  };
}

async function readPicnicOffersCached(
  services: Services,
  row: CatalogConnectionRow,
): Promise<MatchedOffer[]> {
  try {
    return await cachedRead(
      services,
      `picnic-offers:${row.id}`,
      row,
      loader(NAME, async () => {
        const client = picnicClientForRow(services, row);
        const res = await readPersonalizedOffers(client, {
          limit: OFFERS_SHELF_MAX,
          historyOrders: 5,
          maxGroups: 4,
        });
        return res.matchedOffers;
      }),
      OFFERS_CACHE_MS,
    );
  } catch {
    return [];
  }
}

const keyOf = (services: Services, row: CatalogConnectionRow) =>
  `picnic:${row.id}:${picnicGeneration(row.id, services)}`;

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

function etaWords(
  tracking: PicnicClient.Types.delivery.DeliveryPosition | null | undefined,
  timeZone: string,
): string | null {
  if (!tracking?.inProgress) return null;
  const start = dateOf(tracking.etaWindowStart);
  const end = dateOf(tracking.etaWindowEnd);
  if (start && end) return `${clock(start, timeZone)}–${clock(end, timeZone)}`;
  if (tracking.eta) return clock(new Date(tracking.eta), timeZone);
  return null;
}

export function picnicView(
  snapshot: PicnicSnapshot,
  now: Date,
  timeZone: string,
  pageCtx?: PicnicPageContext,
): KindView {
  const { cart, nextDelivery, tracking, slots } = snapshot;
  const offers = snapshot.offers ?? [];
  const open = { label: 'Open Picnic', url: PICNIC_URL };
  const btnCtx = pageCtx ? { row: pageCtx.row as CatalogConnectionRow } : null;
  const imgCtx = pageCtx ? { services: pageCtx.services, row: pageCtx.row, now } : null;

  const cartItems: ThingGalleryItem[] = cart.items.slice(0, CART_ROWS).map((item) => {
    const promo = item.labels[0]?.text ?? null;
    const subParts = [
      formatEuros(item.displayPrice),
      `×${item.quantity}`,
      item.unitQuantity,
      item.isUnavailable ? 'Unavailable' : '',
    ].filter(Boolean);
    const image = imgCtx ? picnicProductImage(imgCtx, item.imageId, item.name, 'medium') : undefined;
    const actions = btnCtx
      ? item.isUnavailable && item.replacements.length > 0
        ? [
            pageButton(btnCtx, {
              action: 'cart_swap',
              target: item.productId,
              label: 'Swap',
              icon: 'retry',
              tone: 'primary',
            }),
            pageButton(btnCtx, {
              action: 'cart_remove',
              target: item.productId,
              value: item.quantity,
              label: 'Remove',
              icon: 'close',
            }),
          ]
        : [
            pageButton(btnCtx, {
              action: 'cart_add',
              target: item.productId,
              value: 1,
              label: '+1',
              icon: 'up',
            }),
            pageButton(btnCtx, {
              action: 'cart_remove',
              target: item.productId,
              value: 1,
              label: item.quantity === 1 ? 'Remove' : '−1',
              icon: item.quantity === 1 ? 'close' : 'down',
            }),
          ]
      : undefined;

    return {
      id: item.productId,
      title: clip(item.name, 120),
      sub: clip(subParts.join(' · '), 120),
      ...(image ? { image } : {}),
      ...(item.isUnavailable
        ? { badge: { text: 'Unavailable', tone: 'warn' as const } }
        : promo
          ? { badge: { text: clip(promo, 30), tone: 'ok' as const } }
          : {}),
      ...(actions?.length ? { actions } : {}),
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
  const liveEta = etaWords(tracking, timeZone);

  const cartNoteBits =
    cart.totalCount === 0
      ? ['Empty']
      : [
          plural(cart.totalCount, 'item'),
          cart.discount > 0 ? `saved ${formatEuros(cart.discount)}` : '',
          minGap > 0 ? `${formatEuros(minGap)} to min` : '',
        ].filter(Boolean);

  const counts: ThingPageItem[] = [
    countLine({
      id: 'cart',
      icon: 'money',
      title: 'Shopping cart',
      value: formatEuros(cart.totalPrice),
      note: cartNoteBits.join(' · '),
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
      value: liveEta
        ? liveEta
        : nextDelivery
          ? windowWords(nextDelivery.windowStart, nextDelivery.windowEnd, now, timeZone)
          : 'None',
      ...(nextDelivery
        ? {
            note: liveEta
              ? `On the way · ${plural(nextDelivery.itemCount, 'item')}`
              : `${plural(nextDelivery.itemCount, 'item')} · ${formatEuros(nextDelivery.totalPrice)}`,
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

  const offerShelfItems: ThingGalleryItem[] = offers.slice(0, OFFERS_SHELF_MAX).map((offer) => {
    const image = imgCtx ? picnicProductImage(imgCtx, offer.imageId, offer.name, 'medium') : undefined;
    const badgeLabel = offer.promo[0];
    const subParts = [offer.price, offer.unitQuantity].filter(Boolean);
    const actions = btnCtx
      ? [
          pageButton(btnCtx, {
            action: 'cart_add',
            target: offer.productId,
            value: offer.suggestedCount,
            label: offer.suggestedCount > 1 ? `Add ×${offer.suggestedCount}` : 'Add',
            tone: 'primary',
          }),
        ]
      : undefined;
    return {
      id: offer.productId,
      title: clip(offer.name, 120),
      sub: clip(subParts.join(' · '), 120),
      ...(image ? { image } : {}),
      ...(badgeLabel ? { badge: { text: clip(badgeLabel, 30), tone: 'ok' as const } } : {}),
      ...(actions?.length ? { actions } : {}),
    };
  });

  const tabs: ThingPageTab[] = [];
  const openSlots = (slots?.slots ?? []).filter((s) => s.isAvailable || s.isSelected).slice(0, SLOTS_MAX);
  if (openSlots.length > 0) {
    const slotRows: ThingPageItem[] = openSlots.map((s) => {
      const bits = [
        s.isGreenChoice ? 'Green choice' : '',
        s.minimumOrderValue !== null ? `Min ${formatEuros(s.minimumOrderValue)}` : '',
        s.isSelected ? 'Selected' : '',
      ].filter(Boolean);
      const actions =
        btnCtx && !s.isSelected && s.isAvailable
          ? [
              pageButton(btnCtx, {
                action: 'select_slot',
                target: s.slotId,
                label: 'Pick slot',
                ...(s.isGreenChoice ? { tone: 'primary' as const } : {}),
              }),
            ]
          : undefined;
      return {
        id: s.slotId,
        title: windowWords(s.windowStart, s.windowEnd, now, timeZone),
        ...(bits.length ? { detail: bits.join(' · ') } : {}),
        ...(s.isSelected ? { right: 'Selected', tone: 'ok' as const } : {}),
        ...(actions?.length ? { actions } : {}),
      };
    });
    tabs.push({
      key: 'slots',
      label: 'Delivery slots',
      panels: [
        {
          kind: 'list',
          id: 'delivery-slots',
          title: 'Available delivery slots',
          meta: slot?.windowStart ? `Current: ${slotText}` : 'Pick a slot for your cart',
          items: slotRows,
          empty: 'No open delivery slots right now.',
        },
      ],
    });
  }

  const facts: ThingLine[] = [
    line(
      cart.totalCount > 0
        ? `**${cart.totalCount}** in cart · ${formatEuros(cart.totalPrice)}`
        : 'Cart is empty',
    ),
  ];
  if (liveEta) {
    facts.push(line(`Driver on the way · **${liveEta}**`));
  } else if (nextDelivery) {
    facts.push(
      line(
        `Next delivery **${windowWords(nextDelivery.windowStart, nextDelivery.windowEnd, now, timeZone)}**`,
      ),
    );
  }
  facts.push(line('Beta · confirm and pay in the Picnic app'));

  const badge = liveEta
    ? `On the way · ${liveEta}`
    : nextDelivery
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
      live: liveRows({
        id: 'cart',
        title: 'Shopping cart',
        meta,
        shape: 'square',
        link: { kind: 'url', label: 'Open Picnic', url: PICNIC_URL },
        items: cartItems,
        empty: 'Your Picnic cart is empty.',
      }),
      inventory: inventory({ id: 'summary', title: 'Cart and delivery', items: counts }),
      ...(offerShelfItems.length
        ? {
            shelf: shelf({
              id: 'offers',
              title: 'Offers on your usuals',
              meta: plural(offerShelfItems.length, 'matched offer'),
              shape: 'square',
              items: offerShelfItems,
              empty: 'No matched offers right now.',
            }),
          }
        : {}),
    }),
    tabs,
    facts,
    status: { status: 'ok', badge },
    open,
    actions: [],
    readAt: snapshot.readAt,
    suggestions: [
      'Show this week’s offers on my usuals',
      'Did I forget any regular groceries?',
      'Pick a delivery slot',
    ],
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
  const [read, offers] = await Promise.all([
    latestRead(
      ctx.services,
      keyOf(ctx.services, ctx.row),
      ctx.row,
      loader(NAME, () =>
        readPicnicCore(ctx.services, ctx.row, ctx.now, { includeSlots: true, timeZone: ctx.timeZone }),
      ),
      { ttlMs: PAGE_CACHE_MS },
    ),
    readPicnicOffersCached(ctx.services, ctx.row),
  ]);
  return viewOrProblem(read, NAME, open, (snapshot) =>
    picnicView({ ...snapshot, offers }, ctx.now, ctx.timeZone, { services: ctx.services, row: ctx.row }),
  );
}

export const PICNIC_KIND: KindModule = {
  page: picnicPage,
  checks: [],
  actions: PICNIC_ACTIONS,
  prefetch: (services, row, now, timeZone) =>
    latestRead(
      services,
      keyOf(services, row),
      row,
      loader(NAME, () => readPicnicCore(services, row, now, { includeSlots: true, timeZone })),
      { ttlMs: PAGE_CACHE_MS },
    ),
  seen: async (services, row, now, timeZone) => {
    const snapshot = await cachedRead(
      services,
      `picnic-seen:${row.id}:${picnicGeneration(row.id, services)}`,
      row,
      loader(NAME, () => readPicnicCore(services, row, now, { includeSlots: false })),
      SEEN_CACHE_MS,
    );
    return seenOfView(picnicCardView(snapshot, now, timeZone), ['cart', 'delivery']);
  },
};
