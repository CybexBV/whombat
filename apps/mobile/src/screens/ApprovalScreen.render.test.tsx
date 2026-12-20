import { SEED_NOW } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps } from 'react';
import { expect, it, vi } from 'vitest';
import { BurrowProvider } from '../data/BurrowProvider';
import { FIXTURE_BURROW } from '../data/config';
import { ManagedContext, type ManagedContextValue } from '../managed/context';
import { renderOnPhone } from '../test/render';
import { ApprovalScreen } from './ApprovalScreen';

vi.mock('../navigation/hooks', () => ({ navigateTo: vi.fn() }));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/whombatIdentity', () => {
  const saved = { icon: 'server', accent: 'teal' };
  return {
    whombatIdentities: {
      get: (peer: string) => (peer === 'peer-lab' ? saved : undefined),
      subscribe: () => () => {},
    },
  };
});

function approval(otherEnrolled: boolean, otherName = 'Work') {
  const lab = { device: 'lab', name: 'Lab', peerId: 'peer-lab', enrolled: true };
  const managed = {
    applianceId: lab.device,
    applianceName: lab.name,
    appliancePeerId: lab.peerId,
    applianceFingerprint: 'ABCDE FGHIJ',
    knownWhombats: () => [{ device: 'work', name: otherName, enrolled: otherEnrolled }, lab],
    visit: { target: lab, phase: 'opened' },
  } as unknown as ManagedContextValue;
  return (
    <ManagedContext.Provider value={managed}>
      <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => SEED_NOW} renderState={() => null}>
        <ApprovalScreen
          route={{ key: 'approval', name: 'Approval', params: { number: 12, back: 'Inbox' } }}
          navigation={{} as ComponentProps<typeof ApprovalScreen>['navigation']}
        />
      </BurrowProvider>
    </ManagedContext.Provider>
  );
}

it('names the sender on a notification visit only when another Whombat is enrolled', async () => {
  const phone = await renderOnPhone(approval(true), { inner: createFixtureFetch() });
  try {
    await phone.settle();
    await vi.waitFor(() => expect(phone.texts()).toContain('Decline'));
    expect(phone.texts()).toContain('Lab');
    expect(phone.texts()).not.toContain('Work');
    const source = (label: string) =>
      phone.all('View').find((v) => v.props.accessible && v.props.accessibilityLabel === label);
    expect(source('Lab')?.findByProps({ testID: 'whombat-mark-server-teal' })).toBeTruthy();
    await phone.rerender(approval(true, 'Lab'));
    expect(source('Lab (ABCDE FGHIJ)')).toBeTruthy();
    await phone.rerender(approval(false));
    expect(source('Lab')).toBeUndefined();
    expect(phone.texts()).not.toContain('Lab');
  } finally {
    await phone.unmount();
  }
});
