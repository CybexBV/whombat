import { act } from 'react-test-renderer';
import { beforeEach, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';
import { NotificationEmail } from './NotificationEmail';

vi.mock('../ui/headers', () => ({}));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/keyboard', () => ({}));
const box = vi.hoisted(() => ({
  owner: true,
  email: true,
  session: {},
  reach: vi.fn(async () => ({ link: { state: 'on', mail: { offline: true, notifications: false } } })),
  save: vi.fn(async () => ({ link: { state: 'on', mail: { offline: true, notifications: true } } })),
}));
vi.mock('../data/role', () => ({ useIsOwner: () => box.owner }));
vi.mock('../data/BurrowProvider', () => ({
  useBurrow: () => ({ slug: 'example', bootstrap: { capabilities: { emailNotifications: box.email } } }),
}));
vi.mock('../data/useAgent', () => ({ useAgentWords: () => ({ name: 'Dusty' }) }));
vi.mock('../managed/context', () => ({
  useManaged: () => ({ session: box.session, applianceId: 'example' }),
}));
vi.mock('@whombat/client/managed', async (load) => ({
  ...(await load<typeof import('@whombat/client/managed')>()),
  readReach: box.reach,
}));
vi.mock('@whombat/client/session', async (load) => ({
  ...(await load<typeof import('@whombat/client/session')>()),
  sessionOps: { linkMailSet: box.save },
}));
beforeEach(() => {
  vi.clearAllMocks();
  box.owner = true;
  box.email = true;
});

it('offers Link before email is available and sends just the changed choice', async () => {
  box.email = false;
  const phone = await renderOnPhone(<NotificationEmail value="off" busy={false} onChange={vi.fn()} />);
  try {
    await phone.settle();
    expect(phone.all('Pressable').some((p) => p.props.accessibilityRole === 'radio')).toBe(false);
    expect(phone.all('Switch').map((s) => s.props.value)).toEqual([true, false]);
    await act(async () => phone.all('Switch')[1]?.props.onValueChange(true));
    await phone.settle();
    expect(box.save).toHaveBeenCalledWith(box.session, { notifications: true });
    expect(phone.all('Switch').map((s) => s.props.value)).toEqual([true, true]);
    await phone.buttons()[0]?.press();
    expect(phone.texts().join(' ')).toContain('3 things');
  } finally {
    await phone.unmount();
  }
});

it('keeps the personal email schedule separate from owner-only Link choices', async () => {
  box.owner = false;
  const change = vi.fn();
  const phone = await renderOnPhone(<NotificationEmail value="hourly" busy={false} onChange={change} />, {
    locale: 'nl',
  });
  try {
    expect(box.reach).not.toHaveBeenCalled();
    expect(phone.texts().join(' ')).toContain('Dusty');
    const options = phone.all('Pressable').filter((p) => p.props.accessibilityRole === 'radio');
    expect(options).toHaveLength(3);
    await act(async () => options[2]?.props.onPress());
    expect(change).toHaveBeenCalledWith('daily');
  } finally {
    await phone.unmount();
  }
});
