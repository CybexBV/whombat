/**
 * Old address in Network and access on the phone (Whombat own-address.md): turning it off asks first and says how many
 * could then no longer sign in; turning it on again asks nothing.
 */
import { reachText } from '@whombat/client/managed';
import type { ApplianceSession } from '@whombat/client/session';
import type { ReachGetOutput } from '@whombat/protocol/session';
import { Alert, type AlertButton } from 'react-native';
import type { ReactTestInstance } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';
import type { PhoneReach } from './useReach';

// The card's neighbours in `./ui` reach native parts (the buzz, the keyboard, the pictures) a test can't draw.
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/keyboard', () => ({ KeyboardAvoidingView: () => null }));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../avatars/Avatars', () => ({ HumanAvatar: () => null, WhombatAvatar: () => null }));
vi.mock('../avatars/DustyFigure', () => ({ DustyFigure: () => null }));

const { ReachCard } = await import('./ReachCard');

const HOST = 'linden.whombat.app';
const t = reachText('en').old;

function reachWith(closed: boolean, onlyHere: number): PhoneReach {
  const reach = {
    link: { state: 'on', since: '2026-12-19T08:00:00Z' },
    ownAddress: {
      host: HOST,
      url: `https://${HOST}/`,
      state: 'ready',
      reachable: true,
      certificateEndsAt: null,
      watch: { lastCheckAt: null, missed: [], foreign: [] },
      closed,
      onlyHere,
    },
    tailscale: null,
  } as ReachGetOutput;
  return {
    reach,
    busy: null,
    error: null,
    turnOn: vi.fn(),
    turnOff: vi.fn(),
    setOpen: vi.fn(),
    openBusy: false,
    openError: null,
    setClosed: vi.fn(),
    closedBusy: false,
    closedError: null,
    reload: vi.fn(),
  };
}

const oldSwitch = (all: ReactTestInstance[]) => all.find((s) => s.props.accessibilityLabel === t.title);

describe('Old address on the phone', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('asks before it closes, with how many would be shut out', async () => {
    const alert = vi.spyOn(Alert, 'alert');
    const reach = reachWith(false, 3);
    const phone = await renderOnPhone(
      <ReachCard session={{} as ApplianceSession} reach={reach} tailscaleRow={false} />,
    );
    expect(phone.texts()).toContain(t.on(HOST));
    const toggle = oldSwitch(phone.all('Switch'));
    expect(toggle?.props.value).toBe(true);
    toggle?.props.onValueChange(false);
    const [title, body, buttons] = alert.mock.calls.at(-1) as [string, string, AlertButton[]];
    expect(title).toContain(HOST);
    expect(body).toContain(t.onlyHere(3));
    expect(reach.setClosed).not.toHaveBeenCalled();
    buttons.find((b) => b.text === t.close)?.onPress?.();
    expect(reach.setClosed).toHaveBeenCalledWith(true);
  });

  it('opens again without a question', async () => {
    const alert = vi.spyOn(Alert, 'alert');
    const reach = reachWith(true, 0);
    const phone = await renderOnPhone(
      <ReachCard session={{} as ApplianceSession} reach={reach} tailscaleRow={false} />,
    );
    expect(phone.texts()).toContain(t.off(HOST));
    oldSwitch(phone.all('Switch'))?.props.onValueChange(true);
    expect(alert).not.toHaveBeenCalled();
    expect(reach.setClosed).toHaveBeenCalledWith(false);
  });
});
