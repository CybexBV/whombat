import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { HomeTeaching, TeachingPanel } from '@whombat/client/home-box-app';
import { describe, expect, it, vi } from 'vitest';
import { TeachingStage } from './HomeTeaching';

function stage(panel: TeachingPanel, busy = false) {
  const teaching: HomeTeaching = {
    teach: 'Teach Home',
    settings: { label: 'Learning devices', run: vi.fn() },
    close: { label: 'Back', run: vi.fn() },
    hint: '',
    ask: vi.fn(),
    current: null,
    busy,
    panel,
  };
  return (
    <TeachingStage teaching={teaching} rooms={[{ id: 'room-study', name: 'Study' }]}>
      Found
    </TeachingStage>
  );
}

describe('The teaching screens', () => {
  it('keeps secrets only in the open form and clears them on submit or changing steps', async () => {
    const user = userEvent.setup();
    const run = vi.fn();
    const signin: TeachingPanel = {
      key: 'subscription',
      kind: 'signin',
      title: 'Sign in',
      link: { url: 'https://example.com/claude', label: 'Open Claude' },
      fields: [{ key: 'code', label: 'Code', secret: true }],
      primary: { label: 'Sign in', run },
    };
    const view = render(stage(signin));
    const dialog = within(screen.getByRole('dialog'));
    const link = dialog.getByRole('link');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noreferrer');
    const code = dialog.getByLabelText('Code') as HTMLInputElement;
    expect(code.type).toBe('password');
    await user.type(code, 'sample-code{Enter}');
    expect(run).toHaveBeenCalledWith({ code: 'sample-code' });
    expect(code.value).toBe('');
    await user.type(code, 'unsent');
    view.rerender(stage({ ...signin, kind: 'setup', key: 'device' }));
    expect((screen.getByLabelText('Code') as HTMLInputElement).value).toBe('');
  });

  it('shows the progress and readings, submits an edited name and the chosen room id, and prevents double submission', async () => {
    const user = userEvent.setup();
    const run = vi.fn();
    const panel: TeachingPanel = {
      key: 'ready',
      kind: 'ready',
      title: 'Key Light',
      steps: { label: '4/4', current: 3, items: ['Looking', 'Reading', 'Checking', 'Ready'] },
      groups: [{ title: 'Values', rows: [{ label: 'Brightness', value: '40 %' }] }],
      fields: [{ key: 'name', label: 'Name', secret: false, initial: 'Key Light' }],
      room: { label: 'Room', none: 'No room' },
      primary: { label: 'Start reading', run },
    };
    const view = render(stage(panel));
    expect(screen.queryByText('Found')).toBeNull();
    expect(screen.getByRole('listitem', { current: 'step' }).textContent).toContain('Ready');
    expect(screen.getByText('40 %')).toBeTruthy();
    await user.type(screen.getByLabelText('Name'), ' 2');
    await user.selectOptions(screen.getByLabelText('Room'), 'room-study');
    await user.click(screen.getByRole('button', { name: 'Start reading' }));
    expect(run).toHaveBeenCalledWith({ name: 'Key Light 2', room: 'room-study' });
    view.rerender(stage(panel, true));
    expect(screen.getAllByRole('button').every((button) => button.hasAttribute('disabled'))).toBe(true);
  });

  it('offers only the cancellation the Home box made available, and shows the reason for a failed attempt', async () => {
    const user = userEvent.setup();
    const run = vi.fn();
    const running: TeachingPanel = { key: 'progress', kind: 'running', title: 'Teaching' };
    const view = render(stage(running));
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    view.rerender(stage({ ...running, secondary: [{ label: 'Cancel', run }] }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(run).toHaveBeenCalledOnce();
    view.rerender(
      stage({
        kind: 'failed',
        key: 'failure',
        title: 'Stopped',
        error: 'Offline',
        primary: { label: 'Retry', run },
      }),
    );
    expect(screen.getByRole('alert').textContent).toContain('Offline');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(run).toHaveBeenCalledWith({});
  });
});
