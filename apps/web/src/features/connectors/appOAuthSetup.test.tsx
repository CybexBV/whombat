/**
 * The Dropbox app's setup steps in Dutch: the words around Dropbox's own setting and button names are the page's
 * language, the names stay as Dropbox's console shows them.
 */

import { render, screen } from '@testing-library/react';
import type { AppMethod } from '@whombat/client/connections';
import { type CatalogAppStatus, catalogEntry } from '@whombat/core/domain';
import { afterEach, describe, expect, it } from 'vitest';
import { Providers } from '../../app/providers';
import { fixtureServices } from '../../test/renderApp';
import { AppOAuthSetup } from './AppOAuthSetup';

const entry = catalogEntry('dropbox');
const method = entry?.signIn.find((m): m is AppMethod => m.kind === 'app_oauth');
const app: CatalogAppStatus = {
  configured: false,
  source: null,
  clientIdHint: null,
  secretSet: false,
  redirectUri: 'https://whombat.example/api/v1/connections/dropbox/callback',
  updatedAt: null,
};

function renderSetup() {
  if (!entry || !method) throw new Error('the catalog has no Dropbox app');
  return render(
    <Providers services={fixtureServices()}>
      <AppOAuthSetup entry={entry} method={method} app={app} />
    </Providers>,
  );
}

afterEach(() => {
  window.history.replaceState(null, '', '/');
  localStorage.clear();
  sessionStorage.clear();
});

describe('the Dropbox app setup', () => {
  it('reads in Dutch around the console’s own names', async () => {
    window.history.replaceState(null, '', '/?lang=nl');
    renderSetup();
    expect(await screen.findByText('Maak de app')).toBeTruthy();
    const allow = screen.getByText('Allow public clients (Implicit Grant & PKCE)');
    expect(allow.tagName).toBe('STRONG');
    expect(allow.parentElement?.textContent).toMatch(/^Laat .* op Allow staan\.$/);
    expect(screen.getByText('Enable additional users').parentElement?.textContent).toMatch(/^Klik onder/);
    expect(screen.getByText('Submit').parentElement?.textContent).toMatch(/^Vink op het tabblad Permissions/);
  });

  it('keeps its English', async () => {
    renderSetup();
    expect(await screen.findByText('Create the app')).toBeTruthy();
    expect(screen.getByText('Allow public clients (Implicit Grant & PKCE)').parentElement?.textContent).toBe(
      'Leave Allow public clients (Implicit Grant & PKCE) on Allow.',
    );
    expect(screen.getByText('Submit').parentElement?.textContent).toBe(
      'On the app’s Permissions tab, tick these and click Submit before anyone signs in:',
    );
  });
});
