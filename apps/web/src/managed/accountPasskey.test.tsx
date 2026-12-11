/**
 * Your passkey on the account page (docs/decisions/multi-box.md): the page opens one of the person's Whombats for it,
 * and says plainly when it can't, or when this browser has no box to set it up on.
 */
import { cleanup, render, screen } from '@testing-library/react';
import type { ApplianceRegistry, ControlApi, KnownAppliance } from '@whombat/client/managed';
import { accountPageWords } from '@whombat/client/managed';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountPasskeySection } from './AccountPasskey';
import type { ManagedEnvironment } from './connect';
import type { EndpointKey } from './keys';

afterEach(cleanup);

const A = accountPageWords('en').passkey;
const key = { peerId: '12D3KooWBrowser' } as unknown as EndpointKey;
const known: KnownAppliance = {
  device: 'dev_burrow',
  orgId: '',
  name: 'Burrow HQ',
  peerId: `12D3KooW${'B'.repeat(44)}`,
  pinSource: 'claim',
  enrolled: true,
  kitPending: false,
};
const registry = (list: KnownAppliance[]) =>
  ({ list: () => list, lastUsed: () => null, get: () => undefined }) as unknown as ApplianceRegistry;

describe('your passkey on the account page', () => {
  it('says to open a box first when this browser has none', () => {
    const env = { control: {} as ControlApi, connector: vi.fn() } as unknown as ManagedEnvironment;
    render(<AccountPasskeySection env={env} keyPair={key} registry={registry([])} navigate={() => {}} />);
    expect(screen.getByText(A.nothingHere)).toBeTruthy();
    expect(env.connector).not.toHaveBeenCalled();
  });

  it('reaches the Whombat used last for it, naming it', () => {
    const connector = vi.fn(() => ({ connect: () => new Promise(() => {}) }));
    const env = { control: {} as ControlApi, connector } as unknown as ManagedEnvironment;
    render(
      <AccountPasskeySection env={env} keyPair={key} registry={registry([known])} navigate={() => {}} />,
    );
    expect(screen.getByText(A.reaching('Burrow HQ'))).toBeTruthy();
    expect(connector).toHaveBeenCalledWith(expect.objectContaining({ device: 'dev_burrow', channel: 'app' }));
  });
});
