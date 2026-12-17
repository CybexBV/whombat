import { expect, it, vi } from 'vitest';
import { closeProcess, withAdbHandle } from './adbHandle';

it('closes a late Android process once without sending any input, even when both close and exit fail', async () => {
  const controller = new AbortController();
  const process = {
    exited: Promise.resolve(),
    kill: vi.fn(async () => {
      throw new Error('disconnected');
    }),
  };
  let acknowledge!: (value: typeof process) => void;
  const open = () =>
    new Promise<typeof process>((resolve) => {
      acknowledge = resolve;
    });
  const use = vi.fn(async () => {});
  const result = withAdbHandle(controller.signal, open, closeProcess, use);
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  process.exited = Promise.reject(new Error('no exit message'));
  acknowledge(process);
  await Promise.resolve();
  expect(process.kill).toHaveBeenCalledTimes(1);
  expect(use).not.toHaveBeenCalled();
});
