/**
 * Sign out asks first, says when unsent messages would go with it, and is busy while it runs. In Whombat Home it says
 * the homes stay on the phone.
 */
import type { AppProduct } from '@whombat/protocol/session';
import { Alert, type AlertButton } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { watchUnsent } from '../data/leaveUnsent';
import { mobileTranslator } from '../i18n/translate';
import { renderOnPhone } from '../test/render';
import { Button } from '../ui/primitives';
import { useSignOut } from './useSignOut';

const { t } = mobileTranslator('en');

function SignOutButton({ signOut, product }: { signOut: () => void; product?: AppProduct }) {
  const s = useSignOut(signOut, 'en', product);
  return <Button label="Sign out" busy={s.busy} onPress={s.ask} />;
}

/** The buttons of the last question asked. */
function lastAsked(alert: ReturnType<typeof vi.spyOn>) {
  const call = alert.mock.calls.at(-1) as [string, string, AlertButton[]];
  return { title: call[0], body: call[1], buttons: call[2] };
}

describe('Sign out', () => {
  let unwatch: (() => void) | null = null;
  afterEach(() => {
    unwatch?.();
    unwatch = null;
    vi.restoreAllMocks();
  });

  it('asks first, and signs out only on yes, busy while it runs', async () => {
    const alert = vi.spyOn(Alert, 'alert');
    const signOut = vi.fn();
    const screen = await renderOnPhone(<SignOutButton signOut={signOut} />);
    await screen
      .buttons()
      .find((b) => b.label === 'Sign out')
      ?.press();
    expect(signOut).not.toHaveBeenCalled();
    const asked = lastAsked(alert);
    expect(asked.title).toBe(t('settings.signOut.title'));
    expect(asked.buttons.map((b) => b.style)).toEqual(['cancel', 'destructive']);
    await screen.settle();
    asked.buttons[1]?.onPress?.();
    await screen.settle();
    expect(signOut).toHaveBeenCalledTimes(1);
    const button = screen.buttons().find((b) => b.label === 'Sign out');
    expect(button?.disabled).toBe(true);
    // Busy: a second tap asks nothing.
    alert.mockClear();
    await button?.press();
    expect(alert).not.toHaveBeenCalled();
  });

  it('says that messages not sent yet go with it', async () => {
    const alert = vi.spyOn(Alert, 'alert');
    unwatch = watchUnsent({ count: () => 2, locale: () => 'en' });
    const signOut = vi.fn();
    const screen = await renderOnPhone(<SignOutButton signOut={signOut} />);
    await screen
      .buttons()
      .find((b) => b.label === 'Sign out')
      ?.press();
    const asked = lastAsked(alert);
    expect(asked.title).toBe(t('settings.signOut.unsentTitle'));
    expect(asked.body).toContain('2');
    expect(signOut).not.toHaveBeenCalled();
    asked.buttons[0]?.onPress?.();
    expect(signOut).not.toHaveBeenCalled();
    asked.buttons[1]?.onPress?.();
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it('says in Whombat Home that the homes stay on this phone', async () => {
    const alert = vi.spyOn(Alert, 'alert');
    const signOut = vi.fn();
    const ask = async (product: AppProduct) => {
      const screen = await renderOnPhone(<SignOutButton signOut={signOut} product={product} />);
      await screen
        .buttons()
        .find((b) => b.label === 'Sign out')
        ?.press();
      return lastAsked(alert);
    };
    const home = await ask('home');
    expect(home.title).toBe(t('settings.signOut.title'));
    expect(home.body).toBe(t('homeEntry.signOutBody'));
    expect((await ask('whombat')).body).toBe(t('settings.signOut.body'));
    expect(signOut).not.toHaveBeenCalled();
  });
});
