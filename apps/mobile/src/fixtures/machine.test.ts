/**
 * The machine in the demo world (hardware-support-android.md AP-3262): every state answers `host.network`,
 * `host.hardware` and Bluetooth in the contract's shape, Wi-Fi only runs on the injected clock, and starting over tells
 * NETWORK and HARDWARE. Joining, forgetting and pairing are the client's fakes, tested with them.
 */
import { BluetoothState, HostHardware, HostNetwork } from '@whombat/client';
import { describe, expect, it } from 'vitest';
import { createDemoMachine, MACHINE_DEMO_STATES, type MachineDemoState } from './machine';

const NOW = Date.parse('2026-10-20T09:22:00Z');

function world(state: MachineDemoState = 'z13') {
  let now = NOW;
  const machine = createDemoMachine({
    state,
    now: () => now,
    scanMs: 0,
    applyMs: 1_000,
    confirmMs: 2_000,
    pairMs: 1_000,
    typeMs: 500,
    connectMs: 1_000,
  });
  return {
    machine,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('Wi-Fi only on the demo machine', () => {
  it('switches the cable off and the servers find the new address over time', async () => {
    const { machine, advance } = world('z13');
    const change = await machine.network.setCable('wifi');
    expect(change).toMatchObject({ use: 'wifi', phase: 'applying' });
    advance(3_000);
    const out = await machine.network.state();
    expect(out.network?.wifiOnly).toBe(true);
    expect(out.network?.cableChange?.phase).toBe('committed');
    expect(out.move).toMatchObject({ total: 6 });
    advance(60_000);
    expect((await machine.network.state()).move?.found).toBe(6);
    await expect(machine.network.setCable('wifi')).rejects.toMatchObject({ details: { code: 'unchanged' } });
  });
});

describe('the demo machine’s states', () => {
  it.each(MACHINE_DEMO_STATES)('%s answers in the contract’s shapes', async (state) => {
    const { machine } = world(state);
    const network = await machine.network.state();
    expect(HostNetwork.safeParse(network.network).success).toBe(true);
    const hardware = await machine.hardware();
    expect(HostHardware.safeParse(hardware.hardware).success).toBe(true);
    expect(BluetoothState.safeParse((await machine.bluetooth.state()).bluetooth).success).toBe(true);
  });
});

describe('Wi-Fi in the demo world', () => {
  it('starts over as another machine and says so', async () => {
    const { machine } = world();
    let told = 0;
    const off = machine.onChange(() => {
      told += 1;
    });
    machine.reset('vm');
    off();
    expect(told).toBe(1);
    expect(machine.state()).toBe('vm');
    expect((await machine.network.state()).network?.wifiMissing).toBe('no_adapter');
    expect((await machine.hardware()).hardware?.machine.virtual).toBe(true);
  });
});
