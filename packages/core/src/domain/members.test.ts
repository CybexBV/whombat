import { describe, expect, it } from 'vitest';
import { Email } from './common.js';
import {
  CHANNEL_NAME_MAX,
  ChannelName,
  channelSlug,
  isMemberAccountEmail,
  memberAccountEmail,
  memberTurnCapped,
  memberWakesAssistant,
} from './members.js';

describe('members', () => {
  it('wakes the assistant for ask and work, and for the owner; caps only ask', () => {
    expect(memberWakesAssistant('talk')).toBe(false);
    expect(memberWakesAssistant('ask')).toBe(true);
    expect(memberWakesAssistant('work')).toBe(true);
    expect(memberWakesAssistant(null)).toBe(true);
    expect(memberTurnCapped('ask')).toBe(true);
    expect(memberTurnCapped('work')).toBe(false);
    expect(memberTurnCapped(null)).toBe(false);
  });

  it('gives a member account an address that is a valid email and is recognised', () => {
    const email = memberAccountEmail('acc_abc123');
    expect(Email.safeParse(email).success).toBe(true);
    expect(isMemberAccountEmail(email)).toBe(true);
    expect(isMemberAccountEmail('john@example.com')).toBe(false);
  });

  it('makes a channel slug from its name', () => {
    expect(channelSlug('Algemeen Overleg')).toBe('algemeen-overleg');
    expect(channelSlug('Café & Co!')).toBe('cafe-co');
    expect(channelSlug('🎉')).toBe('channel');
    expect(channelSlug('x'.repeat(80)).length).toBeLessThanOrEqual(40);
  });

  it('takes a channel name on one line, trimmed, within its length', () => {
    expect(ChannelName.parse('  general ')).toBe('general');
    expect(ChannelName.safeParse('').success).toBe(false);
    expect(ChannelName.safeParse('a\nb').success).toBe(false);
    expect(ChannelName.safeParse('a'.repeat(CHANNEL_NAME_MAX + 1)).success).toBe(false);
  });
});
