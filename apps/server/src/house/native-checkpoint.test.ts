/**
 * Unit tests for the house service's checkpoint export during a drain, with stand-in services (no database, no socket):
 * a box that doesn't run the house service skips it quietly, one that should run it and gets no answer says so.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Services } from '../services';
import { HouseServiceRpcError, NativeHouseEngine } from './native-engine';

const SKIPPED = 'house service checkpoint export skipped (service unavailable or failed)';

function engineWith(wanted: boolean) {
  const warnings: string[] = [];
  const services = {
    log: {
      warn: (_fields: unknown, msg?: string) => {
        warnings.push(msg ?? '');
      },
      info: () => undefined,
      debug: () => undefined,
      error: () => undefined,
    },
    clock: () => new Date('2026-12-04T05:00:00.000Z'),
  } as unknown as Services;
  const askedWanted = vi.fn(async () => wanted);
  const engine = new NativeHouseEngine(services, {
    socketPath: '/nonexistent/house.sock',
    houseServiceWanted: askedWanted,
  });
  // The house service isn't answering: the export would fail the way the socket says so.
  const exportBackup = vi
    .spyOn(engine, 'exportBackup')
    .mockRejectedValue(
      new HouseServiceRpcError('house_service_unavailable', 'The house service is not answering just now.'),
    );
  return { engine, warnings, askedWanted, exportBackup };
}

describe('house service checkpoint export on a drain', () => {
  it('skips quietly when no house needs the house service', async () => {
    const { engine, warnings, askedWanted, exportBackup } = engineWith(false);
    await engine.ensureCheckpointExport('drn_no_native');
    expect(askedWanted).toHaveBeenCalledTimes(1);
    expect(exportBackup).not.toHaveBeenCalled();
    expect(warnings).toEqual([]);
    expect(engine.checkpointExportPending('drn_no_native')).toBe(false);
  });

  it('warns when the house service should run and doesn’t answer', async () => {
    const { engine, warnings, exportBackup } = engineWith(true);
    await engine.ensureCheckpointExport('drn_native');
    expect(exportBackup).toHaveBeenCalledWith('drn_native');
    expect(warnings).toEqual([SKIPPED]);
    expect(engine.checkpointExportPending('drn_native')).toBe(false);
  });
});
