import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type CommandScope, type EffectEnd, runInCommandScope } from '../commit/scope';
import { ConnectionChangedError } from '../connections/call-target';
import * as http from '../connections/http';
import type { Services } from '../services';
import { VictronError, withModbus, writeAndCheck } from './session';
import type { FakeGx } from './testing/fake-gx';
import { startWorld } from './testing/world';

/** Whether the stored connection still goes where the work was checked: a test repoints it by setting this. */
let moved = false;

beforeAll(() => {
  const check = async () => {
    if (moved) throw new ConnectionChangedError('con_victron');
  };
  const dial = vi.spyOn(http, 'connectionDialAddress').mockImplementation(async () => {
    await check();
    return '127.0.0.1';
  });
  const keep = vi.spyOn(http, 'keepSendingTo').mockImplementation(check);
  return () => {
    keep.mockRestore();
    dial.mockRestore();
  };
});

let gx: FakeGx;
const services = {} as Services;
const row = () => ({ id: 'con_victron', baseUrl: `http://127.0.0.1:${gx.port}`, fields: {} }) as never;
const writes = () => gx.requests.filter((r) => r.fc === 6 || r.fc === 16);

beforeEach(async () => {
  gx = await startWorld();
  moved = false;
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
    moved = true;
    release();
    await first;
    await expect(queued).rejects.toBeInstanceOf(ConnectionChangedError);
    expect(writes()).toEqual([]);
  });

  it('checks again just before each write', async () => {
    await expect(
      withModbus(services, row(), { effect: 'test.write', writes: true }, async (link) => {
        await link.read(100, 2715, 1);
        moved = true;
        return link.write(100, 2715, [1]);
      }),
    ).rejects.toBeInstanceOf(ConnectionChangedError);
    expect(writes()).toEqual([]);
  });

  it('tells its command it changed nothing when it failed before any write', async () => {
    const ends: EffectEnd[] = [];
    const scope = {
      active: true,
      accepted: false,
      beforeCommit: async () => {},
      afterCommit: () => {},
      beforeEffect: async () => {},
      afterEffect: (_label: string, end: EffectEnd) => {
        ends.push(end);
      },
    } satisfies CommandScope;
    const session = (work: Parameters<typeof withModbus>[3]) =>
      runInCommandScope(scope, () =>
        withModbus(services, row(), { effect: 'test.write', writes: true }, work),
      );
    // A check refused it before anything was sent: the receipt says it was refused, not that it may have acted.
    await expect(
      session(async (link) => {
        await link.read(100, 2715, 1);
        throw new VictronError('refused', 'The inverter/charger switched to AC input 2 just now.');
      }),
    ).rejects.toThrow(/AC input 2/);
    // Once a write went out, a failure after it may have acted.
    await expect(
      session(async (link) => {
        await link.write(100, 2715, [1]);
        throw new VictronError('refused', 'Another GX answers at this address just now.');
      }),
    ).rejects.toThrow(/Another GX/);
    // The GX answering the write as read-only refused it too.
    gx.knobs.readOnly = true;
    await expect(session((link) => writeAndCheck(link, 100, 2715, [1]))).rejects.toMatchObject({
      reason: 'readonly',
    });
    expect(ends).toEqual(['refused', 'acted', 'refused']);
  });
});
