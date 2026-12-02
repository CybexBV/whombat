import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectionChangedError } from '../connections/call-target';
import type { Services } from '../services';
import { withModbus } from './session';
import type { FakeGx } from './testing/fake-gx';
import { startWorld } from './testing/world';

/** Whether the stored connection still goes where the work was checked: a test repoints it by setting this. */
const binding = vi.hoisted(() => ({ moved: false, port: 0 }));

vi.mock('../connections/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../connections/http')>()),
  connectionDialAddress: async () => {
    if (binding.moved) throw new ConnectionChangedError('con_victron');
    return '127.0.0.1';
  },
  keepSendingTo: async () => {
    if (binding.moved) throw new ConnectionChangedError('con_victron');
  },
}));

let gx: FakeGx;
const services = {} as Services;
const row = () => ({ id: 'con_victron', baseUrl: `http://127.0.0.1:${gx.port}`, fields: {} }) as never;
const writes = () => gx.requests.filter((r) => r.fc === 6 || r.fc === 16);

beforeEach(async () => {
  gx = await startWorld();
  binding.moved = false;
});

afterEach(async () => {
  await gx.close();
});

describe('a Modbus session bound to where its connection went', () => {
  it('sends nothing when the connection was repointed while it waited its turn', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = () => {};
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const first = withModbus(services, row(), { effect: 'test.read', writes: false }, async (link) => {
      await link.read(100, 800, 6);
      started();
      await held;
    });
    await running;
    const queued = withModbus(services, row(), { effect: 'test.write', writes: true }, (link) =>
      link.write(100, 2715, [1]),
    );
    // Repointed while the write waits behind the first session.
    binding.moved = true;
    release();
    await first;
    await expect(queued).rejects.toBeInstanceOf(ConnectionChangedError);
    expect(writes()).toEqual([]);
  });

  it('checks again just before each write', async () => {
    await expect(
      withModbus(services, row(), { effect: 'test.write', writes: true }, async (link) => {
        await link.read(100, 2715, 1);
        binding.moved = true;
        return link.write(100, 2715, [1]);
      }),
    ).rejects.toBeInstanceOf(ConnectionChangedError);
    expect(writes()).toEqual([]);
  });
});
