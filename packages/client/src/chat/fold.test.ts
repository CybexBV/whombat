import { describe, expect, it, vi } from 'vitest';
import { isReplyOpen, setReplyOpen, subscribeReplyFold } from './fold';

describe('opened reports', () => {
  it('stay open for the session and tell every place', () => {
    const seen = vi.fn();
    const stop = subscribeReplyFold(seen);
    expect(isReplyOpen('msg_1')).toBe(false);
    setReplyOpen('msg_1', true);
    setReplyOpen('msg_1', true);
    expect(isReplyOpen('msg_1')).toBe(true);
    expect(seen).toHaveBeenCalledTimes(1);
    setReplyOpen('msg_1', false);
    expect(isReplyOpen('msg_1')).toBe(false);
    stop();
    setReplyOpen('msg_1', true);
    expect(seen).toHaveBeenCalledTimes(2);
  });
});
