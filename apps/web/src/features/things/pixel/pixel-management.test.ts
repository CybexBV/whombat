import { createHash, webcrypto } from 'node:crypto';
import { act, renderHook } from '@testing-library/react';
import { createClient } from '@whombat/client';
import { createFakeAppliance, type FakeConsoleIo } from '@whombat/client/fake';
import { createSecureSession } from '@whombat/client/session';
import { type PixelManagement, ThingActionBody } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { AdbAuthType, AdbCommand, AdbPacket, calculateChecksum } from '@yume-chan/adb';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, expect, it, vi } from 'vitest';
import { askForBrowser } from './ownerActions';
import { ADB_HEADER_BYTES } from './transport/consoleAdbConnection';
import { usePixelSession } from './usePixelSession';

const params = { burrow: 'burrow-hq', thing: 'connection:con_pixel' };
const pairing = 'a'.repeat(64);
const upload = { confirmed: true, name: 'private.txt', data: new Uint8Array([1, 2, 3]) };

// The only Android services needed here are authentication and one pending safety probe.
// Keep the probe open until the session ends, before any file operation can start.
function phone(io: FakeConsoleIo, commands: string[], acknowledge: boolean) {
  function send(command: AdbCommand, arg0: number, arg1: number, payload = new Uint8Array()) {
    io.send(
      AdbPacket.serialize({
        command,
        arg0,
        arg1,
        payload,
        magic: ~command,
        checksum: calculateChecksum(payload),
      }),
    );
  }
  return (bytes: Uint8Array) => {
    const packet = new DataView(bytes.buffer, bytes.byteOffset);
    const command = packet.getUint32(0, true);
    const arg0 = packet.getUint32(4, true);
    if (command === AdbCommand.Connect)
      send(AdbCommand.Auth, AdbAuthType.Token, 0, new Uint8Array(20).fill(42));
    if (command === AdbCommand.Auth && arg0 === AdbAuthType.Signature) {
      send(
        AdbCommand.Connect,
        0x01000001,
        1024 * 1024,
        new TextEncoder().encode(
          'device::ro.product.model=Pixel 9 Pro XL;ro.product.device=komodo;features=shell_v2,cmd',
        ),
      );
    }
    if (command === AdbCommand.Open) {
      commands.push(new TextDecoder().decode(bytes.subarray(ADB_HEADER_BYTES)));
      if (acknowledge) send(AdbCommand.Okay, 1, arg0);
    }
    if (command === AdbCommand.Write) commands.push('WRTE');
    if (command === AdbCommand.Close) send(AdbCommand.Close, 1, arg0);
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it.for(['revoked', 'revoked_before_ack', 'rights_lost', 'pairing_changed', 'expired'] as const)(
  'stops an approved upload on %s and refuses further writes on the old session',
  async (why, { onTestFinished }) => {
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('isSecureContext', true);
    const commands: string[] = [];
    const close = vi.fn();
    const actions: ThingActionBody[] = [];
    const box = createFakeAppliance({
      handle: async (_op, input) => {
        actions.push(ThingActionBody.parse((input as { body: unknown }).body));
        return { status: 202, body: { message: 'Ready', changeId: 'chg_pixel' } };
      },
      console: (ticket, io) => {
        const target = createHash('sha256').update(ticket.token).digest('hex');
        if (
          ticket.burrow !== params.burrow ||
          ticket.sessionId !== `pixel-${target}` ||
          actions[0]?.target !== target
        )
          return { refused: 'console_refused', message: 'Refused' };
        return {
          protocol: 'adb',
          peer: { receive: phone(io, commands, why !== 'revoked_before_ack'), close },
        };
      },
    });
    const session = createSecureSession({ connector: box.connector });
    onTestFinished(() => session.close());
    session.connect();
    await vi.waitFor(() => expect(session.state().status).toBe('open'));
    const client = createClient({ session });
    let pixel: PixelManagement = {
      pairing,
      manage: true,
      idle: true,
      backup: false,
      adb: { enabled: true, state: 'ready', session: 'closed', remaining_s: 0 },
    };
    let readAt = Date.now();
    const read = () => ({ pixel, readAt, current: true });
    const { result, rerender } = renderHook(() =>
      usePixelSession({
        ...params,
        box: box.applianceId,
        fixtures: false,
        read,
        refresh: async () => read(),
        ask: (target, stamp) =>
          askForBrowser((body) => client.request(api.things.action, { params, body }), target, stamp),
        openConsole: (ticket) => session.openConsole(ticket),
      }),
    );
    await act(() => result.current.open());
    expect(result.current.phase).toMatchObject({ kind: 'ready' });
    const phase = result.current.phase;
    if (phase.kind !== 'ready') throw new Error('No session');
    const { maintenance, ended } = phase.session;
    if (why === 'expired') {
      pixel = { ...pixel, adb: { ...pixel.adb, session: 'connected', remaining_s: 45 } };
      await act(async () => rerender());
      expect(phase.session.expiresAt).toBe(readAt + 45_000);
      // A later poll from a renewed lease cannot give this session extra time.
      pixel = { ...pixel, adb: { ...pixel.adb, remaining_s: 480 } };
      await act(async () => rerender());
      expect(phase.session.expiresAt).toBe(readAt + 45_000);
    }
    const start = () =>
      result.current.run('upload', (s, signal) => s.maintenance.uploadFile({ ...upload, signal }));
    let outcome: Promise<unknown>;
    await act(async () => {
      outcome = start().catch((e: unknown) => e);
      await vi.waitFor(() => expect(commands[0]).toContain('window policy'));
    });
    await act(async () => {
      if (why.startsWith('revoked')) box.faults.revoke();
      if (why === 'rights_lost') pixel = { ...pixel, manage: false };
      if (why === 'pairing_changed') pixel = { ...pixel, pairing: 'b'.repeat(64) };
      if (why === 'expired') {
        readAt -= 10_000;
        pixel = { ...pixel, adb: { ...pixel.adb, session: 'connected', remaining_s: 1 } };
      }
      rerender();
    });
    await act(async () => {
      await ended;
    });
    expect(result.current.phase).toMatchObject(
      why.startsWith('revoked') ? { kind: 'ended', why: 'transport_error' } : { kind: 'ended', why },
    );

    await expect(start()).rejects.toThrow();
    await expect(maintenance.uploadFile(upload)).rejects.toMatchObject({ code: 'session_closed' });
    expect(close).toHaveBeenCalled();
    expect(commands).toHaveLength(1);
    expect(actions).toEqual([{ action: 'adb_browser', target: expect.any(String), pixelPairing: pairing }]);
    await act(async () => {
      await vi.waitFor(() => expect(maintenance.busy).toBe(false));
      expect(await outcome).toMatchObject({ name: 'PixelMaintenanceError', code: 'aborted' });
    });
    expect(result.current.task).toBeNull();
  },
);
