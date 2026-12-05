import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { COPY } from '../i18n/managed';
import { SignInScreen } from './screens';

// The sign-in gate (control BL-33): outside `open` mode control mails only accounts, invited addresses and code
// holders, so the page says so before anyone types, and never claims a link was sent.
describe('sign in by signup mode (BL-33)', () => {
  const send = async (mode: 'open' | 'invite' | 'waitlist', held = false) => {
    const user = userEvent.setup();
    const onSend = vi.fn(async () => {});
    const view = render(<SignInScreen onSend={onSend} mode={mode} held={held} onWaitlist={() => {}} />);
    const sendTo = async (email: string) => {
      await user.type(screen.getByLabelText('Email'), email);
      await user.click(screen.getByRole('button', { name: 'Email me a link' }));
    };
    return { onSend, sendTo, view };
  };

  it('open: the usual copy, and says the link was sent', async () => {
    const { sendTo } = await send('open');
    expect(screen.getByText(COPY.signIn.sub)).toBeTruthy();
    // Dusty welcomes, standing under the tip, in place of his head.
    expect(document.querySelector('[data-dusty-figure="welcome"]')).toBeTruthy();
    await sendTo('a@b.example');
    expect(await screen.findByText(COPY.signIn.sent('a@b.example'))).toBeTruthy();
  });

  it('invite only: the notice first, and a neutral line after sending', async () => {
    const { onSend, sendTo } = await send('invite');
    expect(screen.getByText(COPY.signIn.inviteOnlySub)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Join the waitlist' })).toBeNull();
    await sendTo('a@b.example');
    expect(onSend).toHaveBeenCalledWith('a@b.example');
    expect(await screen.findByText(COPY.signIn.sentGated('a@b.example'))).toBeTruthy();
  });

  it('waitlist: offers the waitlist; a held code hides the notice', async () => {
    const { view } = await send('waitlist');
    expect(screen.getByRole('button', { name: 'Join the waitlist' })).toBeTruthy();
    expect(screen.getByText(COPY.signIn.waitlistSub)).toBeTruthy();
    view.unmount();
    await send('waitlist', true);
    expect(screen.getByText(COPY.signIn.sub)).toBeTruthy();
    expect(screen.queryByText(COPY.signIn.waitlistSub)).toBeNull();
  });
});
