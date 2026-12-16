import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';
import { SettingsFinanceScreen } from './OwnerPages';

vi.mock('../ui/headers', () => ({ BackBar: () => null, Screen: () => null }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/keyboard', () => ({ KeyboardAvoidingView: () => null }));
const box = vi.hoisted(() => ({
  finance: vi.fn(),
  open: vi.fn(async () => {}),
  refresh: vi.fn(),
}));
vi.mock('../data/BurrowProvider', () => ({ useBurrowBase: () => ({ mode: 'managed', slug: 'example' }) }));
vi.mock('../data/useAgent', () => ({ useAgentWords: () => ({ name: 'Dusty' }) }));
vi.mock('../data/useWebUrl', () => ({ useWebUrl: () => (path: string) => path }));
vi.mock('../managed/openSignInPage', () => ({ openSignInPage: box.open }));
vi.mock('./SettingsPages', () => ({
  SettingsPage: ({ children }: { children: ReactNode }) => children,
  usePageWords: () => ({ finance: { title: 'Finance' } }),
}));
vi.mock('@whombat/client/finance/status', () => ({
  useFinanceStatus: () => ({
    available: true,
    data: { enabled: false, diskEncrypted: false },
    refetch: box.refresh,
  }),
}));
vi.mock('@whombat/client/finance/react', () => ({ useFinanceChange: () => ({ mutate: box.finance }) }));

beforeEach(() => {
  vi.clearAllMocks();
});

it('shows the disk warning, saves Finance and refreshes after opening the business forms', async () => {
  const phone = await renderOnPhone(<SettingsFinanceScreen />);
  try {
    expect(phone.texts().join(' ')).toContain('encrypted');
    await act(async () => phone.all('Switch')[0]?.props.onValueChange(true));
    expect(box.finance).toHaveBeenCalledWith({ body: { enabled: true } }, expect.anything());
    await phone.buttons()[0]?.press();
    expect(box.open).toHaveBeenCalledWith('/settings?tab=finance');
    expect(box.refresh).toHaveBeenCalledOnce();
  } finally {
    await phone.unmount();
  }
});
