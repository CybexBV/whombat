/** Switching away with messages still waiting asks first. */
import { describe, expect, it, vi } from 'vitest';
import { leaveChecked, watchUnsent } from './leaveUnsent';

describe('leaving with unsent messages', () => {
  it('switches at once when nothing waits', () => {
    const off = watchUnsent({ count: () => 0, locale: () => 'en' });
    const go = vi.fn();
    const ask = vi.fn();
    leaveChecked(go, ask);
    expect(go).toHaveBeenCalledTimes(1);
    expect(ask).not.toHaveBeenCalled();
    off();
  });

  it('asks first when messages wait, and switches only on yes', () => {
    const off = watchUnsent({ count: () => 2, locale: () => 'nl' });
    const go = vi.fn();
    const ask = vi.fn();
    leaveChecked(go, ask);
    expect(go).not.toHaveBeenCalled();
    expect(ask).toHaveBeenCalledWith(2, 'nl', go);
    ask.mock.calls[0]?.[2]();
    expect(go).toHaveBeenCalledTimes(1);
    off();
  });

  it('asks nothing once that Whombat’s outbox is gone', () => {
    const off = watchUnsent({ count: () => 1, locale: () => null });
    off();
    const go = vi.fn();
    const ask = vi.fn();
    leaveChecked(go, ask);
    expect(go).toHaveBeenCalledTimes(1);
    expect(ask).not.toHaveBeenCalled();
  });
});
