/**
 * Picnic adapter, client routing and formatter tests (docs/decisions/picnic.md): verifies that authenticated calls go
 * through `sendAuthenticated`, public CDN script chunks go through `fetchUnsigned` (and never carry credentials or
 * send auth off-origin), tools format compactly, and errors map to plain words.
 */
import { PICNIC_TOOLS } from '@whombat/core';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AdapterContext } from '../connections/adapters/types';
import type { ConnectionRequest } from '../connections/http';
import { ConnectionArgumentError } from '../connections/request';
import { OutboundError, type OutboundResponse } from '../lib/outbound';
import { PICNIC_ADAPTER } from './adapter';
import { clearPicnicAssetCaches, WhombatPicnicClient } from './client';
import { extractRecipeId, formatEuros } from './format';
import { PICNIC_CALL_WORDS } from './words';

const BASE = 'https://storefront-prod.nl.picnicinternational.com/api/15';

function jsonRes(body: unknown, status = 200, headers: Record<string, string> = {}): OutboundResponse {
  return {
    status,
    headers: { 'content-type': 'application/json', ...headers },
    body: Buffer.from(JSON.stringify(body), 'utf8'),
    truncated: false,
  };
}

function rawCart(items: Array<{ id: string; name: string; qty: number; price: number }> = []) {
  return {
    type: 'ORDER',
    id: 'shopping_cart',
    items: items.map((i) => ({
      type: 'ORDER_LINE',
      id: `line-${i.id}`,
      display_price: i.price * i.qty,
      price: i.price * i.qty,
      items: [
        {
          type: 'ORDER_ARTICLE',
          id: i.id,
          name: i.name,
          unit_quantity: '1 L',
          price: i.price,
          max_count: 50,
          image_ids: ['img-1'],
          decorators: [{ type: 'QUANTITY', quantity: i.qty }],
        },
      ],
      decorators: [],
    })),
    delivery_slots: [
      {
        slot_id: 'slot-1',
        hub_id: 'hub-1',
        fc_id: 'fc-1',
        window_start: '2026-12-08T17:00:00+01:00',
        window_end: '2026-12-08T18:00:00+01:00',
        cut_off_time: '2026-12-07T22:00:00+01:00',
        is_available: true,
        selected: true,
        reserved: false,
        minimum_order_value: 3500,
        icon: 'GREEN_CHOICE',
      },
    ],
    selected_slot: { slot_id: 'slot-1', state: 'EXPLICIT' },
    slot_selector_message: null,
    total_count: items.reduce((s, i) => s + i.qty, 0),
    total_price: items.reduce((s, i) => s + i.price * i.qty, 0),
    checkout_total_price: items.reduce((s, i) => s + i.price * i.qty, 0),
    total_savings: 0,
    total_deposit: 0,
    mts: 1,
    decorator_overrides: {},
    cancellation_time: null,
    creation_time: null,
    status: 'CURRENT',
    deposit_breakdown: [],
  };
}

function makeCtx(handler: (req: ConnectionRequest, unsigned: boolean) => OutboundResponse): {
  ctx: AdapterContext;
  sent: Array<{ req: ConnectionRequest; unsigned: boolean }>;
} {
  const sent: Array<{ req: ConnectionRequest; unsigned: boolean }> = [];
  const ctx: AdapterContext = {
    baseUrl: BASE,
    bases: { default: BASE },
    fields: { country: 'nl' },
    send: async (req) => {
      sent.push({ req, unsigned: false });
      return handler(req, false);
    },
    fetchUnsigned: async (req) => {
      sent.push({ req, unsigned: true });
      return handler(req, true);
    },
  };
  return { ctx, sent };
}

function callTool(name: string, ctx: AdapterContext, raw: Record<string, unknown> = {}) {
  const fn = PICNIC_ADAPTER[name];
  if (!fn) throw new Error(`Missing Picnic tool ${name}`);
  return fn(ctx, raw);
}

describe('Picnic adapter and client', () => {
  beforeEach(() => clearPicnicAssetCaches());

  it('implements every declared Picnic catalog tool and has call words for every write tool', () => {
    for (const def of PICNIC_TOOLS) {
      expect(PICNIC_ADAPTER[def.name]).toBeTypeOf('function');
      if (def.access === 'write') {
        expect(PICNIC_CALL_WORDS.ask?.(def.name, { items: [{ productId: 's1', count: 1 }] })).toBeTruthy();
        expect(
          PICNIC_CALL_WORDS.done?.(def.name, {}, { ok: true, isError: false, content: '{}' }),
        ).toBeTruthy();
      }
    }
    expect(Object.keys(PICNIC_ADAPTER).sort()).toEqual(PICNIC_TOOLS.map((t) => t.name).sort());
  });

  it('formats euro cents cleanly and extracts recipe ids from share links', () => {
    expect(formatEuros(299)).toBe('€2.99');
    expect(formatEuros(0)).toBe('€0.00');
    expect(formatEuros(-50)).toBe('−€0.50');
    expect(extractRecipeId('65f1a2b3c4d5e6f7a8b9c0d1')).toBe('65f1a2b3c4d5e6f7a8b9c0d1');
    expect(
      extractRecipeId('https://picnic.app/nl/recepten/pasta?selling_group_id=65f1a2b3c4d5e6f7a8b9c0d1&x=1'),
    ).toBe('65f1a2b3c4d5e6f7a8b9c0d1');
  });

  it('refuses sending credentials off Picnic’s storefront origin and caches public RSC chunks', async () => {
    let chunkHits = 0;
    const client = new WhombatPicnicClient({
      baseUrl: BASE,
      country: 'nl',
      deviceId: '0123456789ABCDEF',
      transport: {
        sendAuthenticated: async () => jsonRes({}),
        fetchUnsigned: async () => {
          chunkHits += 1;
          return {
            status: 200,
            headers: { 'content-type': 'application/javascript' },
            body: Buffer.from('act_fetchSearchResults_abc123', 'utf8'),
            truncated: false,
          };
        },
      },
    });

    await expect(
      client.sendRequestWithHeaders('GET', 'https://evil.example/steal', null, { authenticated: true }),
    ).rejects.toBeInstanceOf(OutboundError);

    const chunkUrl = 'https://cdn.picnic.app/chunks/search.script.bundle';
    const first = await client.sendRequestWithHeaders<null, ArrayBuffer>('GET', chunkUrl, null, {
      authenticated: false,
      binary: true,
    });
    const second = await client.sendRequestWithHeaders<null, ArrayBuffer>('GET', chunkUrl, null, {
      authenticated: false,
      binary: true,
    });
    expect(chunkHits).toBe(1);
    expect(Buffer.from(first.data).toString('utf8')).toBe('act_fetchSearchResults_abc123');
    expect(Buffer.from(second.data).toString('utf8')).toBe('act_fetchSearchResults_abc123');
  });

  it('reads the cart and computes exact deltas in picnic_cart_set', async () => {
    let milkQty = 2;
    const { ctx, sent } = makeCtx((req) => {
      if (req.method === 'GET' && req.url.endsWith('/cart')) {
        return jsonRes(
          rawCart(milkQty > 0 ? [{ id: 's1001', name: 'Halfvolle melk', qty: milkQty, price: 139 }] : []),
        );
      }
      if (req.method === 'POST' && req.url.endsWith('/cart/add_product')) {
        const body = JSON.parse(String(req.body)) as { product_id: string; count: number };
        milkQty += body.count;
        return jsonRes(rawCart([{ id: body.product_id, name: 'Halfvolle melk', qty: milkQty, price: 139 }]));
      }
      if (req.method === 'POST' && req.url.endsWith('/cart/remove_product')) {
        const body = JSON.parse(String(req.body)) as { product_id: string; count: number };
        milkQty = Math.max(0, milkQty - body.count);
        return jsonRes(
          rawCart(
            milkQty > 0 ? [{ id: body.product_id, name: 'Halfvolle melk', qty: milkQty, price: 139 }] : [],
          ),
        );
      }
      return jsonRes({}, 404);
    });

    // Read cart
    const read = await callTool('picnic_cart', ctx);
    expect(read.isError).toBe(false);
    const parsedRead = JSON.parse(read.content) as {
      itemCount: number;
      total: string;
      selectedSlot: { slotId: string };
    };
    expect(parsedRead.itemCount).toBe(2);
    expect(parsedRead.total).toBe('€2.78');
    expect(parsedRead.selectedSlot.slotId).toBe('slot-1');

    // Increase 2 -> 5 sends +3
    const up = await callTool('picnic_cart_set', ctx, { productId: 's1001', count: 5 });
    expect(up.isError).toBe(false);
    expect(JSON.parse(up.content).cart.itemCount).toBe(5);
    const addCall = sent.find((s) => s.req.url.endsWith('/cart/add_product'));
    expect(JSON.parse(String(addCall?.req.body))).toEqual({ product_id: 's1001', count: 3 });

    // Remove to 0 sends -5
    const clearItem = await callTool('picnic_cart_set', ctx, { productId: 's1001', count: 0 });
    expect(clearItem.isError).toBe(false);
    expect(JSON.parse(clearItem.content).cart.itemCount).toBe(0);
    const rmCall = sent.find((s) => s.req.url.endsWith('/cart/remove_product'));
    expect(JSON.parse(String(rmCall?.req.body))).toEqual({ product_id: 's1001', count: 5 });
  });

  it('adds multiple products in picnic_cart_add and selects delivery slots in picnic_slot_select', async () => {
    const added: Array<{ product_id: string; count: number }> = [];
    const { ctx } = makeCtx((req) => {
      if (req.method === 'POST' && req.url.endsWith('/cart/add_product')) {
        const body = JSON.parse(String(req.body)) as { product_id: string; count: number };
        added.push(body);
        return jsonRes(rawCart([{ id: body.product_id, name: 'Item', qty: body.count, price: 100 }]));
      }
      if (req.method === 'POST' && req.url.endsWith('/cart/set_delivery_slot')) {
        return jsonRes(rawCart([]));
      }
      if (req.method === 'POST' && req.url.endsWith('/cart/clear')) {
        return jsonRes(rawCart([]));
      }
      return jsonRes({}, 404);
    });

    const add = await callTool('picnic_cart_add', ctx, {
      items: [
        { productId: 's1', count: 2 },
        { productId: 's2', count: 1 },
      ],
    });
    expect(add.isError).toBe(false);
    expect(added).toEqual([
      { product_id: 's1', count: 2 },
      { product_id: 's2', count: 1 },
    ]);

    const slot = await callTool('picnic_slot_select', ctx, { slotId: 'slot-1' });
    expect(slot.isError).toBe(false);

    const cleared = await callTool('picnic_cart_clear', ctx);
    expect(cleared.isError).toBe(false);
  });

  it('maps 401 and 403 edge blocks to plain error responses and validates arguments', async () => {
    const authFail = makeCtx(() => jsonRes({ error: { code: 'UNAUTHORIZED' } }, 401));
    const res401 = await callTool('picnic_cart', authFail.ctx);
    expect(res401.isError).toBe(true);
    expect(res401.httpStatus).toBe(401);
    expect(res401.content).toContain('Sign in again');

    const throttle = makeCtx(() => ({
      status: 403,
      headers: { 'content-type': 'text/html' },
      body: Buffer.from('<html>Access Denied</html>'),
      truncated: false,
    }));
    const res403 = await callTool('picnic_cart', throttle.ctx);
    expect(res403.isError).toBe(true);
    expect(res403.httpStatus).toBe(403);
    expect(res403.content).toContain('slowed down');

    await expect(callTool('picnic_recipes', authFail.ctx, { action: 'get' })).rejects.toBeInstanceOf(
      ConnectionArgumentError,
    );
  });

  it('produces plain-English call words for write tools', () => {
    expect(PICNIC_CALL_WORDS.ask?.('picnic_cart_add', { items: [{ productId: 's1', count: 2 }] })).toContain(
      '1 item',
    );
    expect(
      PICNIC_CALL_WORDS.ask?.('picnic_cart_add', {
        items: [
          { productId: 's1', count: 1 },
          { productId: 's2', count: 1 },
        ],
      }),
    ).toContain('2 items');
    expect(PICNIC_CALL_WORDS.ask?.('picnic_cart_clear', {})).toContain('empty');
    expect(PICNIC_CALL_WORDS.ask?.('picnic_cart_set', { productId: 's1', count: 0 })).toContain('remove');
    expect(
      PICNIC_CALL_WORDS.done?.(
        'picnic_cart_set',
        { productId: 's1', count: 0 },
        { ok: true, isError: false, content: '{}' },
      ),
    ).toContain('Removed');
  });
});
