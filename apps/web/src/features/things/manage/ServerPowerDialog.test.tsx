import { act, render, screen, waitFor } from '@testing-library/react';
import { infrastructureText } from '@whombat/client';
import { createFakeSession } from '@whombat/client/fake';
import type { InfrastructureView } from '@whombat/core/domain';
import { INFRASTRUCTURE_MINOR } from '@whombat/protocol/session';
import { expect, it, vi } from 'vitest';
import { Providers } from '../../../app/providers';
import { createAppServices } from '../../../app/services';
import { ServerPowerDialog } from './ServerPowerDialog';

it('checks only while the question is open and never repeats old activity as current', async () => {
  const at = '2026-03-17T22:30:00Z';
  const view: InfrastructureView = {
    at,
    nodes: [
      {
        id: 'server:nas',
        kind: 'server',
        name: 'Storage',
        status: 'up',
        activities: [{ kind: 'backup', count: 2, at }],
      },
    ],
    edges: [],
    partial: false,
    problems: [],
    changeWindow: { start: '01:00', end: '02:30' },
    timeZone: 'Europe/Amsterdam',
  };
  const sent: string[] = [];
  const { session } = createFakeSession({
    account: { id: 'acc_mara', name: 'Mara' },
    handle: async (op) => {
      sent.push(op);
      return sent.length !== 2 ? { status: 200, body: view } : { status: 503, body: {} };
    },
  });
  const services = createAppServices({ session, realtime: null });
  const question = (open: boolean) => (
    <Providers services={services}>
      <ServerPowerDialog
        burrow="burrow-hq"
        serverId="nas"
        name="Storage"
        action={open ? 'host_reboot' : null}
        onClose={() => {}}
      />
    </Providers>
  );
  const ui = render(question(false));
  try {
    act(() => session.connect());
    await waitFor(() => expect(session.state().status).toBe('open'));
    expect(sent).toEqual([]);
    ui.rerender(question(true));
    expect(screen.getByRole('button', { name: 'Restart' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Cancel' }).hasAttribute('disabled')).toBe(false);
    expect(await screen.findByText(/2 backups/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Restart' }).hasAttribute('disabled')).toBe(false);
    expect(screen.getByText(infrastructureText().observed(at, view.timeZone))).toBeTruthy();
    expect(screen.getByText(/01:00–02:30/)).toBeTruthy();
    ui.rerender(question(false));
    await act(async () => services.queryClient.invalidateQueries());
    expect(sent).toEqual(['things.infrastructure']);
    ui.rerender(question(true));
    expect(screen.queryByText(/2 backups/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Restart' }).hasAttribute('disabled')).toBe(true);
    expect(await screen.findByText(infrastructureText().stale)).toBeTruthy();
    expect(sent).toEqual(['things.infrastructure', 'things.infrastructure']);
    expect(screen.getByRole('button', { name: 'Restart' }).hasAttribute('disabled')).toBe(false);
    ui.rerender(question(false));
    ui.rerender(question(true));
    expect(screen.getByRole('button', { name: 'Restart' }).hasAttribute('disabled')).toBe(true);
    expect(await screen.findByText(/2 backups/)).toBeTruthy();
  } finally {
    ui.unmount();
    session.close();
  }
});

it.each(['timeout', 'older'] as const)('shows a fallback before enabling restart (%s)', async (mode) => {
  const handle = vi.fn(async () => new Promise<{ status: number; body: unknown }>(() => {}));
  const { session } = createFakeSession({
    account: { id: 'acc_mara', name: 'Mara' },
    protocolMinor: mode === 'older' ? INFRASTRUCTURE_MINOR - 1 : INFRASTRUCTURE_MINOR,
    handle,
  });
  const services = createAppServices({ session, realtime: null });
  session.connect();
  await waitFor(() => expect(session.state().status).toBe('open'));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const ui = render(
    <Providers services={services}>
      <ServerPowerDialog
        burrow="burrow-hq"
        serverId="nas"
        name="Storage"
        action="host_reboot"
        onClose={() => {}}
      />
    </Providers>,
  );
  try {
    const restart = screen.getByRole('button', { name: 'Restart' });
    if (mode === 'timeout') {
      expect(restart.hasAttribute('disabled')).toBe(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(8000);
      });
      expect(screen.getByText(infrastructureText().failed)).toBeTruthy();
      expect(handle).toHaveBeenCalledOnce();
    } else {
      expect(screen.getByText(infrastructureText().older)).toBeTruthy();
      expect(handle).not.toHaveBeenCalled();
    }
    expect(restart.hasAttribute('disabled')).toBe(false);
  } finally {
    ui.unmount();
    session.close();
    vi.useRealTimers();
  }
});
