import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';
import { SettingsFinanceScreen, SettingsSoftwareScreen } from './OwnerPages';

vi.mock('../ui/headers', () => ({ BackBar: () => null, Screen: () => null }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/keyboard', () => ({ KeyboardAvoidingView: () => null }));
const box = vi.hoisted(() => ({
  software: { on: true, projects: false, projectsAllowed: true, t3: 'ready' },
  save: vi.fn(async () => ({ status: 'ok' })),
  finance: vi.fn(),
  open: vi.fn(async () => {}),
  refresh: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock('../data/BurrowProvider', () => ({ useBurrowBase: () => ({ mode: 'managed', slug: 'example' }) }));
vi.mock('../data/useAgent', () => ({ useAgentWords: () => ({ name: 'Dusty' }) }));
vi.mock('../data/useWebUrl', () => ({ useWebUrl: () => (path: string) => path }));
vi.mock('../managed/openSignInPage', () => ({ openSignInPage: box.open }));
vi.mock('../navigation/hooks', () => ({ useAppNavigation: () => ({ navigate: box.navigate }) }));
vi.mock('./SettingsPages', () => ({
  SettingsPage: ({ children }: { children: ReactNode }) => children,
  usePageWords: () => ({ finance: { title: 'Finance' }, software: { title: 'Software development' } }),
}));
vi.mock('@whombat/client/react', async (load) => ({
  ...(await load<typeof import('@whombat/client/react')>()),
  useMyRole: () => ({ known: true, role: 'owner' }),
  useSoftware: () => ({ data: box.software, refetch: box.refresh }),
  useSetSoftwareOn: () => ({ mutateAsync: box.save }),
  useSetProjects: () => ({ mutateAsync: box.save }),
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
  box.software = { on: true, projects: false, projectsAllowed: true, t3: 'ready' };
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

it('keeps the switches separate and opens the coding choices', async () => {
  const phone = await renderOnPhone(<SettingsSoftwareScreen />);
  try {
    const switches = phone.all('Switch');
    expect(switches.map((s) => s.props.value)).toEqual([true, false]);
    await act(async () => switches[1]?.props.onValueChange(true));
    expect(box.save).toHaveBeenCalledWith({ params: { burrow: 'example' }, body: { projects: true } });
    await act(async () => switches[0]?.props.onValueChange(false));
    expect(box.save).toHaveBeenCalledWith({ params: { burrow: 'example' }, body: { on: false } });
    await phone.buttons()[0]?.press();
    expect(box.open).toHaveBeenCalledWith('/settings?tab=software');
  } finally {
    await phone.unmount();
  }
});

it('offers T3 Code setup before enabling software development', async () => {
  box.software.on = false;
  box.software.t3 = 'not_connected';
  const phone = await renderOnPhone(<SettingsSoftwareScreen />);
  try {
    expect(phone.all('Switch').map((s) => s.props.disabled)).toEqual([true]);
    await phone.buttons()[0]?.press();
    expect(box.navigate).toHaveBeenCalledWith('Connect', { catalogId: 't3code' });
  } finally {
    await phone.unmount();
  }
});
