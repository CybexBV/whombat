import { afterEach, describe, expect, it, vi } from 'vitest';
import { hostOf, openExternal, safeExternalHref } from './url';

describe('safeExternalHref', () => {
  it('keeps web addresses', () => {
    expect(safeExternalHref('https://example.com/env/thread')).toBe('https://example.com/env/thread');
    expect(safeExternalHref(' http://10.100.0.5:3773/a ')).toBe('http://10.100.0.5:3773/a');
  });

  it('refuses scripts, data and other schemes', () => {
    for (const bad of [
      'javascript:alert(1)',
      ' JavaScript:alert(1)',
      'data:text/html,<p>x</p>',
      'vbscript:msgbox',
      'file:///etc/passwd',
      '/relative/path',
      'not a url',
      '',
      null,
      undefined,
    ])
      expect(safeExternalHref(bad)).toBeNull();
  });
});

describe('openExternal', () => {
  afterEach(() => vi.restoreAllMocks());

  it('opens only web addresses, without an opener', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    openExternal('javascript:alert(1)');
    expect(open).not.toHaveBeenCalled();
    openExternal('https://example.com/x');
    expect(open).toHaveBeenCalledWith('https://example.com/x', '_blank', 'noopener,noreferrer');
  });
});

describe('hostOf', () => {
  it('reads the host, or keeps the text', () => {
    expect(hostOf('https://example.com:8080/a.png')).toBe('example.com:8080');
    expect(hostOf('nope')).toBe('nope');
  });
});
