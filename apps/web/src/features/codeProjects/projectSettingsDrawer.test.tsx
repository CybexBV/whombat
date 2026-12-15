import { QueryClient } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CodeProjectRef, ProjectSoftwareOverrides } from '@whombat/core';
import type { CodeProjectSettingsResponse, SaveCodeProjectSettingsBody } from '@whombat/core/contracts';
import { burrow } from '@whombat/fixtures';
import { describe, expect, it, vi } from 'vitest';
import { Providers } from '../../app/providers';
import { createAppServices } from '../../app/services';
import { ProjectSettingsDrawer } from './ProjectSettingsDrawer';

/** The fixture world's Whombat project: own Frontend, Bug fix, council and finish line; Settings has Design and Bug fix. */
const WHOMBAT = {
  id: 'cdp_whombat',
  t3ProjectId: 'prj_whombat',
  name: 'Whombat',
  repo: 'example/whombat',
  beta: true,
  url: null,
  alsoIn: [],
} as unknown as CodeProjectRef;

/** The drawer over the fixture world; `answer` changes what the Whombat says the settings are. */
function open(project: CodeProjectRef = WHOMBAT, answer: Partial<CodeProjectSettingsResponse> = {}) {
  const services = createAppServices({
    fixtures: { codeProjects: true },
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } }),
  });
  const saved: SaveCodeProjectSettingsBody[] = [];
  const call = services.client.session.call.bind(services.client.session);
  vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
    if (ep.id === 'codeProjects.saveSettings')
      saved.push((input as { body: SaveCodeProjectSettingsBody }).body);
    const res = await call(ep, input, options);
    if (ep.id !== 'codeProjects.settings' || res.status !== 200) return res;
    return { ...res, body: { ...(res.body as CodeProjectSettingsResponse), ...answer } };
  });
  render(
    <Providers services={services}>
      <ProjectSettingsDrawer burrow={burrow.slug} project={project} open onOpenChange={() => {}} />
    </Providers>,
  );
  const last = () => saved.at(-1)?.overrides as ProjectSoftwareOverrides;
  return { saved, last };
}

async function kind(name: string) {
  await screen.findByRole('dialog');
  await waitFor(() => expect(document.querySelector(`[data-project-settings-kind="${name}"]`)).toBeTruthy());
  return document.querySelector(`[data-project-settings-kind="${name}"]`) as HTMLElement;
}

describe('Project settings', () => {
  it('says what is its own, and makes a kind its own from Settings and back', async () => {
    const user = userEvent.setup();
    const { saved, last } = open();
    const owned = await waitFor(() => {
      const line = document.querySelector('[data-project-settings-owned]');
      expect(line?.textContent).toContain('Frontend, Bug fix, the council and the finish line');
      return line as HTMLElement;
    });
    expect(owned.querySelector('b')).toBeTruthy();

    // Design follows Settings: opened, it shows Settings' choice in words.
    const design = await kind('design');
    expect(design.dataset.source).toBe('same');
    await user.click(within(design).getByRole('button', { expanded: false }));
    expect(within(design).getByRole('radio', { name: 'Same as Settings' })).toHaveProperty('checked', true);
    expect(design.textContent).toContain('Claude Opus 5.5');

    // Own starts from what Settings has for it, and keeps the other own kinds.
    await user.click(within(design).getByRole('radio', { name: 'Own for Whombat' }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(last().kinds.design).toMatchObject({
      builder: { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'xhigh' },
      reviewers: [{ provider: 'codex', model: 'gpt-6.2-sol', effort: 'high' }],
      mustAgree: true,
      fallback: null,
    });
    expect(Object.keys(last().kinds).sort()).toEqual(['bugfix', 'design', 'frontend']);
    expect(last().council?.seats).toHaveLength(3);
    expect(last().finishLine).toBe('beta');
    await waitFor(() => expect(design.dataset.source).toBe('own'));
    expect(within(design).getByRole('group', { name: 'Builder' })).toBeTruthy();

    // Same leaves the kind out, so it follows Settings again.
    const frontend = await kind('frontend');
    await user.click(within(frontend).getByRole('button', { expanded: false }));
    await user.click(within(frontend).getByRole('radio', { name: 'Same as Settings' }));
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(Object.keys(last().kinds).sort()).toEqual(['bugfix', 'design']);
    await waitFor(() => expect(frontend.dataset.source).toBe('same'));
  });

  it('lets the council follow Settings and switches own threads at once', async () => {
    const user = userEvent.setup();
    const { saved, last } = open();
    const council = await waitFor(() => {
      const part = document.querySelector('[data-project-settings-council]');
      expect(part).toBeTruthy();
      return part as HTMLElement;
    });
    await user.click(within(council).getByRole('radio', { name: 'Same as Settings' }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(last().council).toBeNull();
    // Settings' council in words: T3 Code's own, with who it sits now, at most four rounds.
    await waitFor(() => expect(council.textContent).toContain('at most 4 rounds'));
    expect(council.textContent).toContain('GPT 6.2 Sol and Claude Opus 5.5');

    const own = screen.getByRole('switch', { name: /looks after my own threads/ });
    expect(own.getAttribute('aria-checked')).toBe('false');
    await user.click(own);
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(saved[1]).toEqual({ ownThreads: true });
    await waitFor(() => expect(own.getAttribute('aria-checked')).toBe('true'));
  });

  it('lets the finish line follow Settings again, and makes it its own from Settings’ line', async () => {
    const user = userEvent.setup();
    const { saved, last } = open();
    const finish = await waitFor(() => {
      const part = document.querySelector('[data-project-settings-finish]');
      expect(part).toBeTruthy();
      return part as HTMLElement;
    });
    expect(within(finish).getByRole('radio', { name: 'Own for Whombat' })).toHaveProperty('checked', true);
    expect(within(finish).getByRole('radio', { name: 'Beta' })).toHaveProperty('checked', true);

    await user.click(within(finish).getByRole('radio', { name: 'Same as Settings' }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(last().finishLine).toBeNull();
    expect(Object.keys(last().kinds).sort()).toEqual(['bugfix', 'frontend']);
    // Settings' line for the repository, in words, with no choice of its own.
    await waitFor(() => expect(within(finish).queryByRole('radio', { name: 'Beta' })).toBeNull());
    expect(finish.textContent).toContain('Beta');
    await waitFor(() =>
      expect(document.querySelector('[data-project-settings-owned]')?.textContent).toContain(
        'Frontend, Bug fix and the council',
      ),
    );

    await user.click(within(finish).getByRole('radio', { name: 'Own for Whombat' }));
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(last().finishLine).toBe('beta');
  });

  it('marks a model of its own that T3 Code can’t run now', async () => {
    const user = userEvent.setup();
    open(WHOMBAT, { missing: [{ where: 'builder', kind: 'frontend' }] });
    const frontend = await kind('frontend');
    await user.click(within(frontend).getByRole('button', { expanded: false }));
    const builder = within(frontend).getByRole('combobox', { name: 'Frontend · Builder · Model' });
    const note = builder.getAttribute('aria-describedby');
    expect(note && document.getElementById(note)).toBeTruthy();
    const fallback = within(frontend).getByRole('combobox', { name: 'Frontend · Fallback · Model' });
    expect(fallback.getAttribute('aria-describedby')).toBeNull();
  });

  it('has no finish line without a repository', async () => {
    open({ ...WHOMBAT, repo: null, beta: false });
    await kind('design');
    expect(screen.queryByRole('heading', { name: 'Usual finish line' })).toBeNull();
    expect(document.querySelector('[data-project-settings-owned]')?.textContent).toContain(
      'Frontend, Bug fix and the council',
    );
  });
});
