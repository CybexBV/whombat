import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { COPY } from '../i18n/managed';
import { SignInScreen } from './screens';

describe('sign in by email', () => {
  it('shows the usual copy, and says the link was sent', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn(async () => {});
    render(<SignInScreen onSend={onSend} />);
    expect(screen.getByText(COPY.signIn.sub)).toBeTruthy();
    // Dusty welcomes, standing under the tip, in place of his head.
    expect(document.querySelector('[data-dusty-figure="welcome"]')).toBeTruthy();
    await user.type(screen.getByLabelText('Email'), 'a@b.example');
    await user.click(screen.getByRole('button', { name: 'Email me a link' }));
    expect(onSend).toHaveBeenCalledWith('a@b.example');
    expect(await screen.findByText(COPY.signIn.sent('a@b.example'))).toBeTruthy();
  });
});
