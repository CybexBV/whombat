import { describe, expect, it } from 'vitest';
import { MaintenanceGate } from './maintenance';

describe('a command at the drain gate', () => {
  it('goes through at once when nothing drains, and when only a write barrier is held', async () => {
    const gate = new MaintenanceGate();
    expect(await gate.opened()).toBe(true);
    gate.drain('backup', new Date(), { requestId: 'backup-1', scope: 'writes', leaseMs: 60_000 });
    expect(await gate.opened()).toBe(true);
    gate.resume('backup-1');
  });

  it('waits for a short drain to end', async () => {
    const gate = new MaintenanceGate();
    gate.drain('update', new Date(), { requestId: 'drain-1', leaseMs: 60_000 });
    const waiting = gate.opened();
    gate.resume('drain-1');
    expect(await waiting).toBe(true);
  });

  it('is turned away when the drain outlasts settleMs', async () => {
    const gate = new MaintenanceGate();
    gate.settleMs = 10;
    gate.drain('update', new Date(), { requestId: 'drain-1', leaseMs: 60_000 });
    expect(await gate.opened()).toBe(false);
    gate.resume('drain-1');
  });
});

describe('the write barrier', () => {
  const now = new Date();
  const settled = async (p: Promise<void>): Promise<boolean> => {
    let done = false;
    void p.then(() => {
      done = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    return done;
  };

  it('lets a backup’s scope `all` hold writes only once its running work has drained', async () => {
    const gate = new MaintenanceGate();
    gate.drain('backup', now, { requestId: 'copy-1', scope: 'all', leaseMs: 60_000 });
    expect(gate.writesHeld).toBe(false);
    gate.holdWritesOnceDrained();
    expect(gate.writesHeld).toBe(true);
    const write = gate.writeBarrier();
    expect(await settled(write)).toBe(false);
    // The renewal while the files are copied keeps writes held.
    gate.drain('backup', now, { requestId: 'copy-1', scope: 'all', leaseMs: 60_000 });
    expect(gate.writesHeld).toBe(true);
    gate.resume('copy-1');
    expect(await settled(write)).toBe(true);
    expect(gate.writesHeld).toBe(false);
  });

  it('never holds writes for an update’s drain', () => {
    const gate = new MaintenanceGate();
    gate.drain('update', now, { requestId: 'update-1', scope: 'all', leaseMs: 60_000 });
    gate.holdWritesOnceDrained();
    expect(gate.writesHeld).toBe(false);
    gate.resume('update-1');
  });

  it('lets waiting writes go when the hold stops holding them, without waiting for the resume', async () => {
    const gate = new MaintenanceGate();
    gate.drain('backup', now, { requestId: 'b-1', scope: 'writes', leaseMs: 60_000 });
    const write = gate.writeBarrier();
    expect(await settled(write)).toBe(false);
    gate.drain('backup', now, { requestId: 'b-1', scope: 'all', leaseMs: 60_000 });
    expect(await settled(write)).toBe(true);
    gate.resume('b-1');
  });
});
