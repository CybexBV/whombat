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
  return <TeachingStage teaching={teaching}>Settings</TeachingStage>;
}

describe('Repairing and putting back a connector on the web', () => {
  it('asks in a dialog, with the integration name optional and explained', async () => {
    const user = userEvent.setup();
    const run = vi.fn();
    render(
      stage({
        key: 'repair-c-airgradient-one',
        kind: 'repair',
        title: 'Repair AirGradient ONE?',
        notice: 'Readings go to Claude.',
        fields: [
          {
            key: 'reference',
            label: 'Integration',
            secret: false,
            optional: true,
            hint: 'Like shelly',
            maxLength: 63,
          },
        ],
        primary: { label: 'Start repair', run },
      }),
    );
    const dialog = within(screen.getByRole('dialog'));
    const field = dialog.getByLabelText('Integration') as HTMLInputElement;
    expect(field.required).toBe(false);
    expect(field.maxLength).toBe(63);
    expect(dialog.getByText('Like shelly').id).toBe(field.getAttribute('aria-describedby'));
    await user.click(dialog.getByRole('button', { name: 'Start repair' }));
    expect(run).toHaveBeenCalledWith({ reference: '' });
  });

  it('runs an apply only after the owner ticked what it does', async () => {
    const user = userEvent.setup();
    const run = vi.fn();
    render(
      stage({
        key: 'permissions-test',
        kind: 'permissions',
        title: 'What it can send after the repair',
        groups: [
          { title: 'New · starts Off', rows: [{ label: 'LED ring', value: 'Off', tone: 'new' }] },
          { title: 'Keeps its setting', rows: [{ label: 'Display brightness', value: 'Ask me' }] },
        ],
        understand: 'I’ve checked what changes.',
        primary: { label: 'Apply repair', run },
      }),
    );
    expect(screen.queryByText('Settings')).toBeNull();
    expect(screen.getByText('LED ring')).toBeTruthy();
    const apply = screen.getByRole('button', { name: 'Apply repair' });
    expect(apply.hasAttribute('disabled')).toBe(true);
    await user.click(apply);
    expect(run).not.toHaveBeenCalled();
    await user.click(screen.getByRole('checkbox', { name: 'I’ve checked what changes.' }));
    expect(apply.hasAttribute('disabled')).toBe(false);
    await user.click(apply);
    expect(run).toHaveBeenCalledWith({ understood: 'yes' });
  });

  it('opens a connector from its row and puts back a named version', async () => {
    const user = userEvent.setup();
    const open = vi.fn();
    const putBack = vi.fn();
    const view = render(
      stage({
        key: 'settings',
        kind: 'settings',
        title: 'Learning devices',
        groups: [
          {
            title: 'Built for this home',
            rows: [
              {
                label: 'AirGradient ONE',
                value: 'Version 1.1.0',
                note: 'It answers differently than when Home learned it.',
                tone: 'warn',
                open,
              },
            ],
          },
        ],
      }),
    );
    await user.click(screen.getByRole('button', { name: /AirGradient ONE, Version 1\.1\.0, It answers/ }));
    expect(open).toHaveBeenCalledOnce();
    view.rerender(
      stage({
        key: 'connector-c-airgradient-one',
        kind: 'connector',
        title: 'AirGradient ONE',
        groups: [
          { title: 'What Home can send', note: 'It sends nothing.', rows: [] },
          {
            title: 'Earlier versions',
            rows: [
              {
                label: 'Version 1.0.0',
                value: 'Worked well',
                note: '1 Dec – 16 Dec · 5760 readings confirmed',
                action: { label: 'Put back', spoken: 'Put back version 1.0.0', run: putBack },
              },
            ],
          },
        ],
      }),
    );
    expect(screen.getByText('It sends nothing.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Put back version 1.0.0' }));
    expect(putBack).toHaveBeenCalledOnce();
    view.rerender(
      stage(
        {
          key: 'connector-c-airgradient-one',
          kind: 'connector',
          title: 'AirGradient ONE',
          groups: [
            {
              title: 'Earlier versions',
              rows: [
                {
                  label: 'Version 1.0.0',
                  value: 'Worked well',
                  action: { label: 'Put back', spoken: 'Put back version 1.0.0', run: putBack },
                },
              ],
            },
          ],
        },
        true,
      ),
    );
    expect(screen.getByRole('button', { name: 'Put back version 1.0.0' }).hasAttribute('disabled')).toBe(
      true,
    );
  });
});
