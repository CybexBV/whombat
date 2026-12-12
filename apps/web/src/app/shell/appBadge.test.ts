import { expect, it, vi } from 'vitest';
import { createAppBadge } from './appBadge';

it('counts each home once across mounted menus and keeps its pushes when Chat closes', () => {
  const publish = vi.fn();
  const badge = createAppBadge(publish);
  const chat = Symbol();
  const menu = Symbol();
  const small = Symbol();
  badge.set(chat, 'messages', { count: 3, any: true });
  badge.set(menu, 'homes', { count: 2, any: true });
  badge.set(small, 'homes', { count: 2, any: true });
  expect(publish).toHaveBeenLastCalledWith({ count: 5, any: true });
  badge.remove(chat);
  badge.remove(small);
  expect(publish).toHaveBeenLastCalledWith({ count: 2, any: true });
  badge.set(chat, 'messages', { count: 0, any: true });
  badge.remove(menu);
  expect(publish).toHaveBeenLastCalledWith({ count: 0, any: true });
  badge.remove(chat);
  expect(publish).toHaveBeenLastCalledWith({ count: 0, any: false });
});
