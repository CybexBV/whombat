import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import type { ControlSession } from '@whombat/client/managed';
import { describe, expect, it, vi } from 'vitest';
import { HOME_AGENT_SETUP_REST } from '../features/homeBoxApp/HomeBoxClaimFlow';
import type { ManagedEnvironment } from './connect';
import { accountRoute } from './UnifiedEntry';

describe('adding a Home box in the account', () => {
  it.each(['/add', '/link'])('keeps the optional step after claiming a home through %s', (path) => {
    const navigate = vi.fn();
    const flow = accountRoute({
      env: { control: {} } as ManagedEnvironment,
      cloud: {} as ControlSession,
      path,
      search: '?app=home',
      navigate,
      signOut: vi.fn(),
    });
    if (!flow) throw new Error('Missing Link flow');
    const { onOpenHome } = flow.props as { onOpenHome(box: string, rest?: string): void };
    const box = FAKE_HOME_BOX.key;
    onOpenHome(box, HOME_AGENT_SETUP_REST);
    expect(navigate).toHaveBeenLastCalledWith(`/homebox/${box}/assistant?setup=true`);
    onOpenHome(box);
    expect(navigate).toHaveBeenLastCalledWith(`/homebox/${box}`);
  });
});
