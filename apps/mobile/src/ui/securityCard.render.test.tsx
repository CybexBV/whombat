/**
 * A known security problem's card on the phone (Whombat security-watch.md): Update sends exactly what it is about, a
 * member only reads it, and once fixed nothing is left to press.
 */
import type { SecurityCard as SecurityCardData } from '@whombat/core';
import { expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';
import { SecurityCard } from './securityCard';

vi.mock('./cardFrame', () => ({ CARD_TARGET: 44 }));
vi.mock('./haptics', () => ({ haptic: vi.fn() }));
vi.mock('../navigation/hooks', () => ({ openHref: vi.fn() }));
vi.mock('../data/BurrowProvider', () => ({ useBurrowBase: () => ({ slug: 'burrow-hq' }) }));

const card = (state: 'open' | 'fixed', canUpdate = true): SecurityCardData => ({
  kind: 'security',
  title: 'A bad web page could take over FlareSolverr',
  summary: null,
  items: [
    {
      findingId: 'sfd_1',
      name: 'chromium',
      state,
      importance: 'extra high',
      severity: 'critical',
      why: 'It opens pages in an old browser.',
      places: [{ name: 'flaresolverr on nas-01', installed: '152.0.7977.82-1', canUpdate }],
      fixed: '156.0.8078.159-1',
      fix: 'Update to 156.0.8078.159-1',
      counts: { critical: 31, high: 262, medium: 0, low: 0, unknown: 0, exploited: 2, more: false },
      advisories: [{ id: 'CVE-2026-1234', url: 'https://www.cve.org/CVERecord?id=CVE-2026-1234' }],
    },
  ],
  plan: null,
});

const draw = (
  data: SecurityCardData,
  owner: boolean,
  onRequest?: (url: string, init?: RequestInit) => void,
) =>
  renderOnPhone(
    <SecurityCard
      card={data}
      messageId="msg_security"
      conversationId="cnv_chat"
      onOpenThread={null}
      owner={owner}
    />,
    {
      ...(onRequest ? { onRequest } : {}),
      reply: (url, answer) =>
        url.endsWith('/security/update')
          ? Response.json({ conversationId: 'cnv_chat', threadRootId: 'msg_security' })
          : answer,
    },
  );

it('updates exactly what it is about, and says what is wrong in numbers', async () => {
  const sent: unknown[] = [];
  const phone = await draw(card('open'), true, (url, init) => {
    if (url.endsWith('/security/update')) sent.push(JSON.parse(String(init?.body)));
  });
  const texts = phone.texts();
  expect(texts).toContain('293 known problems');
  expect(texts).toContain('152.0.7977.82');
  expect(texts).toContain('4 versions behind');
  await phone
    .buttons()
    .find((b) => b.label === 'Update now')
    ?.press();
  await phone.settle();
  expect(sent).toEqual([{ findingIds: ['sfd_1'] }]);
  await phone.unmount();
});

it('draws what Whombat can’t update on a phone, which has no Intl.ListFormat', async () => {
  const real = Intl.ListFormat;
  try {
    (Intl as { ListFormat?: unknown }).ListFormat = undefined;
    const phone = await draw(card('open', false), true);
    expect(phone.buttons().map((b) => b.label)).toContain('How do I update it?');
    await phone.unmount();
  } finally {
    (Intl as { ListFormat?: unknown }).ListFormat = real;
  }
});

it('offers how to do it where Whombat can’t, nothing to a member, and nothing once fixed', async () => {
  const labels = async (data: SecurityCardData, owner: boolean) => {
    const phone = await draw(data, owner);
    const all = phone.buttons().map((b) => b.label);
    await phone.unmount();
    return all;
  };
  const byHand = await labels(card('open', false), true);
  expect(byHand).toContain('How do I update it?');
  expect(byHand).not.toContain('Update now');
  for (const all of [await labels(card('open'), false), await labels(card('fixed'), true)])
    for (const label of ['Update now', 'How do I update it?', 'Ignore']) expect(all).not.toContain(label);
});
