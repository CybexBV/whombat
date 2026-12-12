/** Check the installed bundle in a disposable profile, without a provider or the person's data. */
import { mkdtemp, rm } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIGGER_PROTOCOL_VERSION, DiggerReady } from '@whombat/core';
import { attachLineReader, writeDiggerMessage } from './framing.js';
import { bundledDiggerEngineFiles, checkDiggerReadiness } from './readiness.js';
import { DIGGER_VERSION, DiggerServer } from './server.js';
import { DiggerTurnRunner } from './turn-runner.js';

async function handshake(path: string) {
  const socket = connect(path);
  try {
    const line = await new Promise<string>((resolve, reject) => {
      socket.once('error', reject);
      socket.setTimeout(10_000, () => reject(new Error('Digger handshake timed out')));
      attachLineReader(socket, {
        onLine: resolve,
        onClose: () => reject(new Error('Digger closed before answering')),
        onOversized: () => reject(new Error('Digger readiness reply too large')),
      });
      writeDiggerMessage(socket, { type: 'hello', v: DIGGER_PROTOCOL_VERSION });
    });
    const ready = DiggerReady.parse(JSON.parse(line));
    if (ready.version !== DIGGER_VERSION) throw new Error('Digger answered with another version');
  } finally {
    socket.destroy();
  }
}

export async function checkInstalledDigger(): Promise<void> {
  // Older hosts give the check a private /tmp and /var/tmp. On some images only the latter
  // is writable by the unit's dynamic user. Keep the throwaway profile inside that namespace.
  const profileDir = await mkdtemp(join(tmpdir(), 'dg-')).catch((err: NodeJS.ErrnoException) => {
    if (tmpdir() !== '/tmp' || (err.code !== 'EACCES' && err.code !== 'EROFS')) throw err;
    return mkdtemp('/var/tmp/dg-');
  });
  try {
    const result = await checkDiggerReadiness({
      profileDir,
      engineFiles: bundledDiggerEngineFiles(fileURLToPath(import.meta.url)),
      requireClaude: false,
    });
    if (!result.ready) throw new Error(result.reason ?? 'Digger is unavailable');
    const socketPath = join(profileDir, 'engine.sock');
    const runner = new DiggerTurnRunner({ profileDir, allowScriptedFake: false, claudeSpare: false });
    const server = new DiggerServer({ socketPath, runner });
    try {
      await server.listen();
      await handshake(socketPath);
    } finally {
      await server.close();
    }
  } finally {
    await rm(profileDir, { recursive: true, force: true });
  }
}
