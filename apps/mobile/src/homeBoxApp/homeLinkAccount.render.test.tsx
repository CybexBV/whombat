import type { LinkAccount } from '@whombat/client/managed';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';
import { useHomeLinkAccount } from './homeLinkAccount';

it('isolates Link homes across account changes and ignores a late change from the previous account', async () => {
  const first = { boxes: [] } as unknown as LinkAccount;
  const second = { boxes: [] } as unknown as LinkAccount;
  const linkAccount = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  const control = { linkAccount };
  type Result = ReturnType<typeof useHomeLinkAccount>;
  const draws: Result[] = [];
  function Read({ id }: { id: string | null }) {
    const link = useHomeLinkAccount(id ? control : null, id);
    draws.push(link);
    return null;
  }
  const screen = await renderOnPhone(<Read id="a" />);
  const old = draws.at(-1);
  expect(old?.list).toBe(first);
  draws.length = 0;
  await screen.rerender(<Read id="b" />);
  expect(draws.some((draw) => draw.list === first)).toBe(false);
  expect(draws.at(-1)?.list).toBe(second);
  await act(async () => old?.set(first));
  expect(draws.at(-1)?.list).toBe(second);
  draws.length = 0;
  await screen.rerender(<Read id={null} />);
  expect(draws.every((draw) => draw.list === 'none')).toBe(true);
});
