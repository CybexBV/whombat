import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LinkGatewayControlFailure, linkGatewayControl } from './control';
import { type FakeLinkGateway, startFakeLinkGateway } from './testing';

const CODE = '3f9a0c47b2e81d65a4c39e07d1f2b856';
const OTHER = '0123456789abcdef0123456789abcdef';

let fake: FakeLinkGateway;

beforeAll(async () => {
  fake = await startFakeLinkGateway(join(mkdtempSync(join(tmpdir(), 'lgw-')), 'c.sock'));
});
afterAll(() => fake.close());
beforeEach(() => {
  fake.lease = null;
  fake.silent = null;
  fake.raw = {};
  fake.calls.length = 0;
});

async function failure(work: Promise<unknown>): Promise<LinkGatewayControlFailure> {
  const err = await work.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(LinkGatewayControlFailure);
  return err as LinkGatewayControlFailure;
}

describe('the control socket client', () => {
  it('sends the op with its secret and reads the reply with the contract', async () => {
    const provisioned = await linkGatewayControl(fake.socketPath, 'provision', CODE, { ttl_s: 600 });
    expect(provisioned.phone.state).toBe('ready');
    const status = await linkGatewayControl(fake.socketPath, 'status', CODE, {});
    expect(status.phone.report?.device.model).toBe('Pixel 9 Pro XL');
    expect(fake.calls.map((c) => [c.op, c.body, c.secret])).toEqual([
      ['provision', { ttl_s: 600 }, CODE],
      ['status', {}, CODE],
    ]);
  });

  it('refuses a body outside the contract before sending it', async () => {
    const err = await failure(
      linkGatewayControl(fake.socketPath, 'action', CODE, {
        action: { action: 'charge_limit', care: true, limit_percent: 83 },
      }),
    );
    expect(err.code).toBe('bad_request');
    expect(fake.calls).toEqual([]);
    expect((await failure(linkGatewayControl(fake.socketPath, 'status', 'NOT A CODE', {}))).code).toBe(
      'bad_request',
    );
  });

  it('passes the service’s refusal on as its code, never with the secret', async () => {
    const err = await failure(linkGatewayControl(fake.socketPath, 'renew', OTHER, { ttl_s: 600 }));
    expect([err.code, err.status, err.mayHaveActed]).toEqual(['no_lease', 409, false]);
    expect(`${err.message} ${err.stack}`).not.toContain(OTHER);
    fake.raw.status = { status: 429, body: JSON.stringify({ error: 'slow_down', retry_after_s: 30 }) };
    const slow = await failure(linkGatewayControl(fake.socketPath, 'status', CODE, {}));
    expect([slow.code, slow.retryAfterS]).toEqual(['slow_down', 30]);
  });

  it('treats a reply outside the contract as unreadable, and a change as possibly made', async () => {
    fake.raw.action = { status: 200, body: JSON.stringify({ result: { outcome: 'exploded' } }) };
    const err = await failure(
      linkGatewayControl(fake.socketPath, 'action', CODE, { action: { action: 'gateway_restart' } }),
    );
    expect([err.code, err.mayHaveActed]).toEqual(['bad_reply', true]);
    fake.raw.status = { status: 500, body: 'oops' };
    expect((await failure(linkGatewayControl(fake.socketPath, 'status', CODE, {}))).code).toBe('bad_reply');
  });

  it('treats a lost phone reply after dispatch as an unknown outcome', async () => {
    fake.raw.action = { status: 503, body: JSON.stringify({ error: 'phone_unreachable' }) };
    const err = await failure(
      linkGatewayControl(fake.socketPath, 'action', CODE, { action: { action: 'phone_reboot' } }),
    );
    expect([err.code, err.mayHaveActed]).toEqual(['phone_unreachable', true]);
    expect(fake.calls).toHaveLength(1);
  });

  it('tells a missing socket from one that doesn’t answer in time', async () => {
    expect((await failure(linkGatewayControl(null, 'status', CODE, {}))).code).toBe('no_socket');
    expect((await failure(linkGatewayControl(`${fake.socketPath}.gone`, 'status', CODE, {}))).code).toBe(
      'no_socket',
    );
    fake.silent = 'action';
    const err = await failure(
      linkGatewayControl(
        fake.socketPath,
        'action',
        CODE,
        { action: { action: 'update_check' } },
        { deadlineMs: 50 },
      ),
    );
    expect([err.code, err.mayHaveActed]).toEqual(['timeout', true]);
  });
});
