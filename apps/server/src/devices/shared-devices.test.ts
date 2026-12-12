import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MODBUS_EXCEPTIONS, MODBUS_LIMITS } from './modbus';
import { decodeRegisters, encodeRegisters } from './values';

describe('shared @whombat/core/devices portability and server parity', () => {
  it('keeps every module in packages/core/src/devices dependency-free and Node-free for sync-platform', () => {
    const dir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../packages/core/src/devices');
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .sort();
    expect(files).toEqual([
      'framework.ts',
      'homewizard.ts',
      'index.ts',
      'modbus.ts',
      'shelly.ts',
      'victron.ts',
    ]);

    for (const file of files) {
      const raw = readFileSync(resolve(dir, file), 'utf8');
      const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(code, `${file}: no require()`).not.toMatch(/\brequire\s*\(/);
      expect(code, `${file}: no Buffer`).not.toMatch(/\bBuffer\b/);
      expect(code, `${file}: no process`).not.toMatch(/\bprocess\b/);
      expect(code, `${file}: no node: imports`).not.toMatch(/node:/);

      const importSpecifiers = [
        ...code.matchAll(/^\s*(?:import|export)\s[\s\S]*?from\s+['"]([^'"]+)['"]/gm),
      ].map((m) => m[1]);
      if (file === 'victron.ts') {
        expect(importSpecifiers, 'victron.ts stays zero-import standalone').toEqual([]);
      } else {
        for (const spec of importSpecifiers) {
          expect(spec, `${file}: only sibling relative .js imports allowed`).toMatch(/^\.\/[a-z-]+\.js$/);
        }
      }
    }
  });

  it('preserves server Modbus limits, exception descriptions, and codec roundtrips via shared core', () => {
    expect(MODBUS_LIMITS).toEqual({
      readBits: 2000,
      readRegisters: 125,
      writeBits: 1968,
      writeRegisters: 123,
      address: 0xffff,
    });
    expect(MODBUS_EXCEPTIONS[2]).toBe('that address doesn’t exist on it');
    expect(decodeRegisters(encodeRegisters(-12.5, 's16', { scale: 0.1 }), 's16', { scale: 0.1 })).toBe(-12.5);
  });
});
