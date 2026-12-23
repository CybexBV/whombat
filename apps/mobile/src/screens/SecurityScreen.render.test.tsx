/**
 * Security on the phone: the groups that ask nothing open on a press, and Ignore shows the page the box answers with.
 */
import type { SecurityFinding, SecurityView } from '@whombat/core';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps, ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../data/BurrowProvider';
import { FIXTURE_BURROW } from '../data/config';
import { renderOnPhone } from '../test/render';
import { SecurityScreen } from './SecurityScreen';

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/headers', () => ({
  BackBar: () => null,
  Screen: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../navigation/hooks', () => ({ openHref: vi.fn() }));
vi.mock('../navigation/backWord', () => ({ backWordUnder: () => 'Servers' }));

const finding = (id: string, group: SecurityFinding['group']): SecurityFinding => ({
  id,
  title: id,
  words: `About ${id}`,
  severity: 'critical',
  severityWords: 'Critical',
  exploited: false,
  group,
  checking: false,
  targets: [{ thing: 'server:pve-02', name: 'pve-02', href: '/things/server%3Apve-02', installed: '3.4.1' }],
  advisories: [{ id: 'CVE-2026-1234', url: 'https://www.cve.org/CVERecord?id=CVE-2026-1234' }],
  more: 0,
  foundAt: '2026-12-23T10:00:00.000Z',
  ask: 'Is it serious?',
});

const view = (group: SecurityFinding['group']): SecurityView => ({
  findings: [finding('spiceterm', group), finding('openssh', 'fine')],
  places: [{ name: 'studio', state: 'unsupported', words: 'A Mac' }],
  summary: 'One thing',
  note: 'The note',
  readAt: new Date().toISOString(),
});

describe('Security on the phone', () => {
  it('folds what asks nothing, and Ignore moves a finding to Ignored', async () => {
    const sent: string[] = [];
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    const reply = (url: string, answer: Response) => {
      if (/\/security$/.test(url)) return json(view('now'));
      if (!/\/security\/[^/]+\/ignore$/.test(url)) return answer;
      sent.push(url);
      return json(view('ignored'));
    };
    const navigation = {
      canGoBack: () => true,
      goBack: vi.fn(),
      navigate: vi.fn(),
      getState: () => ({ routes: [], index: 0 }),
    } as unknown as ComponentProps<typeof SecurityScreen>['navigation'];
    const phone = await renderOnPhone(
      <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
        <SecurityScreen route={{ key: 's', name: 'Security', params: undefined }} navigation={navigation} />
      </BurrowProvider>,
      { inner: createFixtureFetch(), reply, open: true },
    );
    for (let i = 0; i < 4; i++) await phone.settle();
    const press = async (label: string) => {
      const button = phone.buttons().find((b) => b.label === label);
      expect(button, label).toBeTruthy();
      await button?.press();
      await phone.settle();
    };
    expect(phone.texts()).toContain('spiceterm');
    expect(phone.texts()).toContain('studio');
    expect(phone.texts()).not.toContain('openssh');
    await press('Doesn’t affect you, 1');
    expect(phone.texts()).toContain('openssh');
    await press('Doesn’t affect you, 1');
    await press('Ignore');
    await phone.settle();
    expect(sent).toHaveLength(1);
    expect(phone.texts()).not.toContain('spiceterm');
    await press('Ignored, 1');
    expect(phone.texts()).toContain('spiceterm');
    expect(phone.buttons().some((b) => b.label === 'Bring it back')).toBe(true);
    await phone.unmount();
  });
});
