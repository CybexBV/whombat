import { memberAccountEmail } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { profileLine } from './profileLine';

describe('the line under your name in Settings → Profile', () => {
  it('shows the owner’s address and never a member’s made-up one', () => {
    expect(profileLine({ email: 'mara@example.com' }, false)).toBe('mara@example.com');
    expect(profileLine({ email: memberAccountEmail('acc_noor') }, false)).toBeNull();
  });

  it('says demo in the demo world', () => {
    expect(profileLine({ email: 'mara@example.com', title: 'Founder' }, true)).toContain('Founder');
  });
});
