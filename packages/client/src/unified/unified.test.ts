import type { ConversationSummary, NeedsYouItem } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { buildUnifiedChat, unifiedReplyPlaceholder } from './chat';
import { buildUnifiedInbox } from './inbox';
import { purposeCards, splitNudgeFor, whyMultipleWhombats } from './purpose';
import type { WhombatPoolSnapshot } from './types';

function makeNeedsYou(id: string, over: Partial<NeedsYouItem> = {}): NeedsYouItem {
  return {
    id,
    kind: 'approval',
    severity: 'warn',
    title: `Item ${id}`,
    body: 'Details',
    subject: 'Subject',
    at: '2026-12-05T10:00:00Z',
    ref: { kind: 'approval', id },
    actions: [{ kind: 'approve', label: 'Approve', style: 'primary' }],
    group: 'you',
    ...over,
  } as NeedsYouItem;
}

function makeConversation(id: string, over: Partial<ConversationSummary> = {}): ConversationSummary {
  return {
    id,
    kind: 'channel',
    slug: 'support',
    title: 'support',
    link: { type: 'chat', id },
    unread: 0,
    mentions: 0,
    prNumber: null,
    lastMessageAt: '2026-12-05T10:00:00Z',
    ...over,
  } as ConversationSummary;
}

function makeSnapshot(device: string, over: Partial<WhombatPoolSnapshot> = {}): WhombatPoolSnapshot {
  return {
    device,
    name: device,
    burrowSlug: device,
    purpose: 'home',
    accent: 'green',
    isolationRisk: 'standard',
    host: `${device}.whombat.app`,
    assistantName: 'Dusty',
    status: 'open',
    waitingCount: 0,
    unreadChatCount: 0,
    needsYou: [],
    conversations: [],
    homeChats: [],
    updatedAt: '2026-12-05T10:00:00Z',
    error: null,
    focused: false,
    ...over,
  };
}

describe('buildUnifiedInbox', () => {
  it('merges items across Whombats, orders approvals before heads-ups, marks production caution, and reports offline boxes', () => {
    const home = makeSnapshot('home', {
      name: 'Home',
      purpose: 'home',
      accent: 'green',
      needsYou: [
        makeNeedsYou('n1', {
          kind: 'hint',
          group: 'fyi',
          severity: 'info',
          actions: [],
          at: '2026-12-05T10:30:00Z',
        }),
        makeNeedsYou('n2', { kind: 'approval', group: 'you', severity: 'warn', at: '2026-12-05T10:05:00Z' }),
        makeNeedsYou('n3', { kind: 'hint', group: 'quiet', severity: 'info', actions: [] }),
      ],
    });
    const helpdesk = makeSnapshot('helpdesk', {
      name: 'Helpdesk',
      purpose: 'helpdesk',
      accent: 'amber',
      isolationRisk: 'production',
      needsYou: [
        makeNeedsYou('h1', { kind: 'approval', group: 'you', severity: 'warn', at: '2026-12-05T10:01:00Z' }),
      ],
    });
    const lab = makeSnapshot('lab', {
      name: 'Homelab',
      purpose: 'homelab',
      accent: 'blue',
      status: 'offline',
    });

    const model = buildUnifiedInbox([home, helpdesk, lab]);
    // Quiet item n3 excluded; production approval h1 prioritized ahead of standard approval n2 of same severity, then heads-up n1.
    expect(model.rows.map((r) => r.key)).toEqual(['helpdesk:h1', 'home:n2', 'home:n1']);
    expect(model.rows[0]?.productionCaution).toBe(true);
    expect(model.rows[0]?.whombat.accent).toBe('amber');
    expect(model.rows[1]?.productionCaution).toBe(false);
    expect(model.totalCount).toBe(3);
    expect(model.offlineBoxes).toEqual([{ device: 'lab', name: 'Homelab', status: 'offline' }]);
    expect(model.offlineBannerText).toContain('Homelab');

    // Filter to one Whombat.
    const filtered = buildUnifiedInbox([home, helpdesk, lab], { filterDeviceId: 'home' });
    expect(filtered.rows.map((r) => r.key)).toEqual(['home:n2', 'home:n1']);
    expect(filtered.chips.find((c) => c.device === 'home')?.selected).toBe(true);
  });
});

describe('buildUnifiedChat', () => {
  it('merges conversations across Whombats sorted by latest activity with localized room labels and composer placeholder', () => {
    const home = makeSnapshot('home', {
      name: 'Home',
      purpose: 'home',
      accent: 'green',
      conversations: [
        makeConversation('cnv_home_dm', {
          kind: 'dm',
          title: 'Direct',
          unread: 1,
          lastMessageAt: '2026-12-05T09:00:00Z',
        }),
      ],
    });
    const helpdesk = makeSnapshot('helpdesk', {
      name: 'Helpdesk',
      purpose: 'helpdesk',
      accent: 'amber',
      conversations: [
        makeConversation('cnv_hd_sup', {
          kind: 'channel',
          slug: 'support',
          title: 'support',
          unread: 3,
          lastMessageAt: '2026-12-05T10:15:00Z',
        }),
      ],
    });

    const model = buildUnifiedChat([home, helpdesk], { locale: 'en' });
    expect(model.rows.map((r) => r.key)).toEqual(['helpdesk:cnv_hd_sup', 'home:cnv_home_dm']);
    expect(model.rows[0]?.roomLabel).toBe('#support');
    expect(model.rows[1]?.roomLabel).toBe('Private');
    expect(model.totalUnread).toBe(4);
    const first = model.rows[0];
    expect(first).toBeDefined();
    if (first) {
      expect(unifiedReplyPlaceholder(first, 'en')).toContain('Helpdesk');
      expect(unifiedReplyPlaceholder(first, 'en')).toContain('#support');
    }

    const nl = buildUnifiedChat([home, helpdesk], { locale: 'nl' });
    expect(nl.rows[1]?.roomLabel).toBe('Privé');
  });
});

describe('purpose cards, motivation, and split nudges', () => {
  it('provides all 6 purpose cards and 4 why-multiple reasons in EN and NL', () => {
    expect(purposeCards('en')).toHaveLength(6);
    expect(purposeCards('nl')).toHaveLength(6);
    expect(purposeCards('nl').find((c) => c.purpose === 'finance')?.label).toBe('Financiën');
    expect(whyMultipleWhombats('en').points).toHaveLength(4);
    expect(whyMultipleWhombats('nl').points).toHaveLength(4);
  });

  it('produces a localized split nudge when adding Helpdesk, Finance, Software, or Home onto another purpose', () => {
    const nudge = splitNudgeFor('home', { catalogId: 'freshdesk' }, 'Home', 'en');
    expect(nudge?.recommendedPurpose).toBe('helpdesk');
    expect(nudge?.recommendedAccent).toBe('amber');
    expect(nudge?.body).toContain('Home');
    expect(splitNudgeFor('helpdesk', { catalogId: 'freshdesk' }, 'Helpdesk', 'en')).toBeNull();
    expect(splitNudgeFor('homelab', { feature: 'finance' }, 'Homelab', 'en')?.recommendedPurpose).toBe(
      'finance',
    );
    const homeEn = splitNudgeFor('helpdesk', { catalogId: 'homeassistant' }, 'Helpdesk', 'en');
    expect(homeEn?.recommendedPurpose).toBe('home');
    expect(homeEn?.recommendedAccent).toBe('green');
    expect(homeEn?.body).toContain('Helpdesk');
    const homeNl = splitNudgeFor('helpdesk', { catalogId: 'homeassistant' }, 'Helpdesk', 'nl');
    expect(homeNl?.recommendedPurpose).toBe('home');
    expect(homeNl?.body).toContain('Helpdesk');
  });
});
