import { describe, expect, it } from 'vitest';
import { createPermissionPause } from './permissionPause';

describe('asking for the microphone', () => {
  it('doesn’t count the pause while the question is open as leaving the app', async () => {
    const pause = createPermissionPause();
    expect(pause.interrupts()).toBe(true);
    let answer: (granted: boolean) => void = () => {};
    const asked = pause.ask(() => new Promise<boolean>((resolve) => (answer = resolve)));
    expect(pause.interrupts()).toBe(false);
    answer(true);
    await expect(asked).resolves.toBe(true);
    expect(pause.interrupts()).toBe(true);
  });

  it('counts leaving the app again after a question that failed', async () => {
    const pause = createPermissionPause();
    await expect(pause.ask(() => Promise.reject(new Error('no activity')))).rejects.toThrow();
    expect(pause.interrupts()).toBe(true);
  });
});
