import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { infrastructureText } from '@whombat/client';
import { createFakeSession } from '@whombat/client/fake';
import { hostPowerBody } from '@whombat/client/hosts';
import type { InfrastructureView } from '@whombat/core/domain';
import { INFRASTRUCTURE_MINOR } from '@whombat/protocol/session';
import { expect, it, vi } from 'vitest';
import { Providers } from '../../../app/providers';
import { createAppServices } from '../../../app/services';
import { ServerPowerDialog } from './ServerPowerDialog';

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

it('checks only while the question is open and never repeats old activity as current', async () => {
  const t = infrastructureText();
  const sent: string[] = [];
  const { session } = createFakeSession({
    account: { id: 'acc_mara', name: 'Mara' },
    handle: async (op) => {
      sent.push(op);
      return sent.length % 2 ? { status: 200, body: view } : { status: 503, body: {} };
    },
  });
  const services = createAppServices({ session, realtime: null });
  const question = (open: boolean) => (
    <Providers services={services}>
      <ServerPowerDialog
        burrow="burrow-hq"
        serverId="nas"
        name="Storage"
        thisWhombat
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
    const advice = await screen.findByText(t.advice.backup);
    const warning = screen.getByText(hostPowerBody('host_reboot', true));
    expect(advice.compareDocumentPosition(warning) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(/2 backups/)).toBeNull();
    const show = screen.getByRole('button', { name: t.showDetails });
    expect(show.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(show);
    expect(screen.getByText(/2 backups/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Restart' }).hasAttribute('disabled')).toBe(false);
    expect(screen.getByText(t.observed(at, view.timeZone))).toBeTruthy();
    expect(screen.getByText(/01:00–02:30/)).toBeTruthy();
    expect(screen.getByRole('button', { name: t.hideDetails }).getAttribute('aria-expanded')).toBe('true');
    ui.rerender(question(false));
    await act(async () => services.queryClient.invalidateQueries());
    expect(sent).toEqual(['things.infrastructure']);
    ui.rerender(question(true));
    expect(screen.queryByText(t.advice.backup)).toBeNull();
    expect(screen.queryByText(/2 backups/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Restart' }).hasAttribute('disabled')).toBe(true);
    expect(await screen.findByText(t.stale)).toBeTruthy();
    expect(screen.queryByText(t.advice.backup)).toBeNull();
    expect(screen.queryByRole('button', { name: t.showDetails })).toBeNull();
    expect(sent).toEqual(['things.infrastructure', 'things.infrastructure']);
    expect(screen.getByRole('button', { name: 'Restart' }).hasAttribute('disabled')).toBe(false);
    ui.rerender(question(false));
    ui.rerender(question(true));
    expect(screen.getByRole('button', { name: 'Restart' }).hasAttribute('disabled')).toBe(true);
    expect(await screen.findByText(t.advice.backup)).toBeTruthy();
    expect(screen.queryByText(/2 backups/)).toBeNull();
    await act(async () => services.queryClient.invalidateQueries());
    expect(await screen.findByText(t.stale)).toBeTruthy();
    expect(screen.queryByText(t.advice.backup)).toBeNull();
  } finally {
    ui.unmount();
    session.close();
  }
});

it('withdraws expired advice while the question stays open and leaves the decision to the owner', async () => {
  const t = infrastructureText();
  let release!: () => void;
  const first = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { session } = createFakeSession({
    account: { id: 'acc_mara', name: 'Mara' },
    handle: async () => {
      await first;
      return { status: 200, body: { ...view, at: '2026-03-17T22:30:55Z' } };
    },
  });
  const services = createAppServices({ session, realtime: null });
  session.connect();
  await waitFor(() => expect(session.state().status).toBe('open'));
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const ui = render(
    <Providers services={services}>
      <ServerPowerDialog
        burrow="burrow-hq"
        serverId="nas"
        name="Storage"
        action="host_shutdown"
        onClose={() => {}}
      />
    </Providers>,
  );
  try {
    await act(async () => {
      // Three of the reading's five remaining seconds pass while waiting for the reply.
      await vi.advanceTimersByTimeAsync(3000);
      release();
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(screen.getByText(t.advice.backup)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: t.showDetails }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.queryByText(t.advice.backup)).toBeNull();
    expect(screen.queryByText(/2 backups/)).toBeNull();
    expect(screen.getByText(t.partial)).toBeTruthy();
    // A successful revalidation of the very same map isn't a new observation.
    await act(async () => {
      await services.queryClient.invalidateQueries();
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.queryByText(t.advice.backup)).toBeNull();
    expect(screen.getByRole('button', { name: 'Shut down' }).hasAttribute('disabled')).toBe(false);
  } finally {
    ui.unmount();
    session.close();
    vi.useRealTimers();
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
