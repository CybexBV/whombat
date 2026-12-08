import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Deployment } from '@whombat/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { liveT } from '../../i18n/live';
import { fixtureServices, renderApp } from '../../test/renderApp';

describe('Deploys (WE-17, AP-850)', () => {
  it('shows what runs where: the live version, a newer failed attempt and the previous one', async () => {
    renderApp('/deploys');
    expect(await screen.findByRole('heading', { name: 'Deploys', level: 1 })).toBeTruthy();
    const production = await screen.findByRole('region', { name: 'production' });
    const api = within(production).getByText('api').closest('[data-deploy-service]') as HTMLElement;
    expect(within(api).getByText('7be20f · main')).toBeTruthy();
    expect(within(api).getByText('FAILED')).toBeTruthy();
    expect(within(api).getByText(/The migration step timed out/)).toBeTruthy();
    expect(within(api).getByText('Previous 2a6e0c · main')).toBeTruthy();
    expect(within(api).getByRole('link', { name: /^Open/ }).getAttribute('href')).toBe(
      'https://api.lumio.example',
    );
    const web = within(production).getByText('web').closest('[data-deploy-service]') as HTMLElement;
    expect(within(web).getByText('DEPLOYED')).toBeTruthy();
    expect(await screen.findByRole('region', { name: 'staging' })).toBeTruthy();
  });

  it('lists the history newest first, by environment', async () => {
    const user = userEvent.setup();
    renderApp('/deploys');
    const history = await screen.findByRole('region', { name: 'HISTORY' });
    await waitFor(() => expect(history.querySelectorAll('[data-deployment]')).toHaveLength(5));
    expect(within(history).getByText('Deploy of api to production failed · 9b1e4c')).toBeTruthy();
    await user.click(within(history).getByRole('button', { name: 'staging' }));
    await waitFor(() => expect(history.querySelectorAll('[data-deployment]')).toHaveLength(1));
    expect(within(history).getByText('Deployed api to staging · 7be20f')).toBeTruthy();
  });

  describe('Load more', () => {
    afterEach(() => vi.restoreAllMocks());

    /** The fixture's history with a cursor for more; the later pages answer as the test says. */
    function withMorePages() {
      const services = fixtureServices();
      const client = services.client;
      const real = client.request.bind(client);
      const later: { fail: boolean; answer: ((deployments: Deployment[]) => void) | null } = {
        fail: false,
        answer: null,
      };
      let seen: Deployment | null = null;
      vi.spyOn(client, 'request').mockImplementation((async (
        ep: { id: string },
        input?: { query?: { before?: string } },
      ) => {
        if (ep.id !== 'deployments.list') return real(ep as never, input as never);
        if (!input?.query?.before) {
          const r = (await real(ep as never, input as never)) as {
            status: string;
            data: { deployments: Deployment[]; before: string | null };
          };
          if (r.status !== 'ok') return r;
          seen ??= r.data.deployments[0] ?? null;
          return { ...r, data: { ...r.data, before: 'cursor_older' } };
        }
        if (later.fail) throw new Error('offline');
        return new Promise((resolve) => {
          later.answer = (deployments) =>
            resolve({ status: 'ok', httpStatus: 200, data: { deployments, before: null } });
        });
      }) as never);
      return { services, later, older: () => ({ ...(seen as Deployment), id: 'dep_older_page' }) };
    }

    it('says so when the next page can’t be loaded', async () => {
      const user = userEvent.setup();
      const { services, later } = withMorePages();
      later.fail = true;
      renderApp('/deploys', services);
      const history = await screen.findByRole('region', { name: 'HISTORY' });
      await user.click(await within(history).findByRole('button', { name: liveT('deploys.loadMore') }));
      expect((await screen.findByRole('status')).textContent).toBe(liveT('deploys.loadMoreFailed'));
    });

    it('a page asked for before another environment was chosen isn’t added to it', async () => {
      const user = userEvent.setup();
      const { services, later, older } = withMorePages();
      renderApp('/deploys', services);
      const history = await screen.findByRole('region', { name: 'HISTORY' });
      await waitFor(() => expect(history.querySelectorAll('[data-deployment]')).toHaveLength(5));
      await user.click(within(history).getByRole('button', { name: liveT('deploys.loadMore') }));
      await waitFor(() => expect(later.answer).not.toBeNull());
      await user.click(within(history).getByRole('button', { name: 'staging' }));
      await waitFor(() => expect(history.querySelectorAll('[data-deployment]')).toHaveLength(1));
      later.answer?.([older()]);
      await waitFor(() =>
        expect(within(history).getByRole('button', { name: liveT('deploys.loadMore') })).toBeTruthy(),
      );
      expect(history.querySelector('[data-deployment="dep_older_page"]')).toBeNull();
      expect(history.querySelectorAll('[data-deployment]')).toHaveLength(1);
    });
  });

  it('opens from its old address and the Work links the servers send (AP-851)', async () => {
    const app = renderApp('/work/deploys');
    await waitFor(() => expect(app.location()).toBe('/deploys'));
    expect(await screen.findByRole('heading', { name: 'Deploys', level: 1 })).toBeTruthy();
    const old = renderApp('/burrow-hq/work/deploys');
    await waitFor(() => expect(old.location()).toBe('/deploys'));
  });
});
