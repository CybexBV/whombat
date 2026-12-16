/**
 * The roadmap, its queue, what is worth a look, what shipped and the project's notes on a project's page, and on All
 * projects the decisions across projects and the briefing since the last visit. Against the fixture world, recording
 * what each press sends; a Whombat from before the roadmap keeps Ideas and shows no briefing.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type CodeProjectWork, ProjectBoard } from '@whombat/core';
import { burrow } from '@whombat/fixtures';
import { describe, expect, it } from 'vitest';
import { Providers } from '../../app/providers';
import { jsonAnswer, type RecordedCall, recordingWorld } from '../../test/recordingWorld';
import { fixtureServices, mockedServices, renderApp } from '../../test/renderApp';
import { usePlaceWords } from './parts';
import { Roadmap } from './Roadmap';

const B = `/burrows/${burrow.slug}`;
const PAGE = '/projects/cdp_whombat';
const MANAGE = `${B}/code-projects/cdp_whombat/manage`;

const lane = (name: string) => document.querySelector(`[data-roadmap] [data-lane="${name}"]`) as HTMLElement;
const ideasIn = (name: string) =>
  [...(lane(name)?.querySelectorAll('[data-idea]') ?? [])].map((e) => e.getAttribute('data-idea'));
const row = (id: string) => document.querySelector(`[data-idea="${id}"]`) as HTMLElement;
const lastManage = (calls: readonly RecordedCall[]) =>
  calls.filter((c) => c.path === MANAGE).at(-1)?.body as Record<string, unknown> | undefined;

/** A roadmap whose queue runs once, overnight, as a chat can set it up. */
function OneOffQueue({ changed = false }: { changed?: boolean }) {
  const board = ProjectBoard.parse({
    revision: changed ? 2 : 1,
    memory: { purpose: '', audience: '', priorities: '', decisions: '', ruledOut: '' },
    queue: {
      enabled: true,
      limit: 1,
      startHour: changed ? 23 : 22,
      endHour: 6,
      stopOnDecision: false,
      expiresAt: '2099-01-01T05:00:00.000Z',
    },
    items: [],
    signals: [],
    history: [],
  });
  const work: CodeProjectWork = { dusty: [], handed: [], own: [], ownMore: 0, chat: [] };
  return (
    <Roadmap
      burrow={burrow.slug}
      codeProjectId="cdp_whombat"
      board={board}
      ideas={[]}
      work={work}
      words={usePlaceWords(burrow.slug)}
      timeZone="Europe/Amsterdam"
      onTalk={() => {}}
      onStarted={() => {}}
    />
  );
}

/** A world answer with one read's body changed. */
function changing(path: string, change: (body: Record<string, unknown>) => Record<string, unknown>) {
  return async (call: RecordedCall, res: Response) =>
    call.method === 'GET' && call.path === path ? jsonAnswer(change(await res.json())) : res;
}

describe('a project’s roadmap', () => {
  it('lines ideas up in their lanes, approves one for the queue and withdraws it when it leaves Next', async () => {
    const { fetch, calls } = recordingWorld({ codeProjects: true });
    const user = userEvent.setup();
    renderApp(PAGE, mockedServices(fetch));

    await screen.findByRole('region', { name: 'Roadmap' });
    expect(screen.queryByText(/^Ideas ·/)).toBeNull();
    // Now counts what is at work; At work, right above it, lists each.
    expect(lane('now').querySelector('h3')?.textContent).toBe('Now · 5');
    expect(lane('now').textContent).not.toContain('Projects screen with Neo');
    expect(ideasIn('next')).toEqual(['prj_cp-weekly']);
    expect(ideasIn('later')).toEqual(['prj_cp-models']);
    // What was put aside stays folded.
    expect(ideasIn('aside')).toEqual([]);
    expect(lane('aside').textContent).toContain('One idea put aside.');

    await user.click(within(row('prj_cp-weekly')).getByRole('button', { name: 'Approve and queue' }));
    await waitFor(() =>
      expect(lastManage(calls)).toMatchObject({
        action: 'enqueue',
        revision: 7,
        projectId: 'prj_cp-weekly',
        planId: 'pln_cp-weekly',
        stepId: 'stp_cp-weekly-1',
      }),
    );
    // The world refuses an approval for a plan it no longer has: this one went through with the idea's own date.
    expect(await within(row('prj_cp-weekly')).findByRole('button', { name: 'Cancel approval' })).toBeTruthy();
    expect(row('prj_cp-weekly').hasAttribute('data-queued')).toBe(true);

    await user.click(within(row('prj_cp-weekly')).getByRole('button', { name: /^More for/ }));
    expect(row('prj_cp-weekly').textContent).toContain('withdraws your approval');
    await user.click(within(row('prj_cp-weekly')).getByRole('button', { name: 'Move to Later' }));
    await waitFor(() =>
      expect(lastManage(calls)).toMatchObject({ action: 'move', revision: 8, lane: 'later', index: 1 }),
    );
    expect(await screen.findByText(/approval is withdrawn/)).toBeTruthy();
    await waitFor(() => expect(ideasIn('later')).toEqual(['prj_cp-models', 'prj_cp-weekly']));
    expect(row('prj_cp-weekly').hasAttribute('data-queued')).toBe(false);

    // Up within its lane: its place there once it left, so before the one above it.
    await user.click(within(row('prj_cp-weekly')).getByRole('button', { name: /^More for/ }));
    await user.click(within(row('prj_cp-weekly')).getByRole('button', { name: 'Move up' }));
    await waitFor(() => expect(lastManage(calls)).toMatchObject({ action: 'move', lane: 'later', index: 0 }));
    await waitFor(() => expect(ideasIn('later')).toEqual(['prj_cp-weekly', 'prj_cp-models']));
  });

  it('sets the queue in whole hours', async () => {
    const { fetch, calls } = recordingWorld({ codeProjects: true });
    const user = userEvent.setup();
    renderApp(PAGE, mockedServices(fetch));

    const roadmap = within(await screen.findByRole('region', { name: 'Roadmap' }));
    const line = document.querySelector('[data-queue]') as HTMLElement;
    expect(line.textContent).toContain('from 22:00 until 06:00 the next morning');
    await user.click(roadmap.getByRole('button', { name: 'Change' }));
    const form = within(document.querySelector('[data-queue-form]') as HTMLElement);
    expect(form.queryByText(/one-off/)).toBeNull();
    await user.click(form.getByRole('radio', { name: '2' }));
    await user.selectOptions(form.getByRole('combobox', { name: 'From' }), '9');
    await user.selectOptions(form.getByRole('combobox', { name: 'Until' }), '17');
    expect(form.getByText(/up to 2 projects at a time, between 09:00 and 17:00/)).toBeTruthy();
    await user.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(lastManage(calls)).toEqual({
        revision: 7,
        action: 'queue',
        queue: { enabled: true, limit: 2, startHour: 9, endHour: 17, stopOnDecision: true },
      }),
    );
  });

  it('says when a one-off queue ends, and that saving here replaces it with a daily one', async () => {
    const user = userEvent.setup();
    render(
      <Providers services={fixtureServices({ codeProjects: true })}>
        <OneOffQueue />
      </Providers>,
    );
    const line = document.querySelector('[data-queue]') as HTMLElement;
    expect(line.textContent).toContain('one-off');
    await user.click(screen.getByRole('button', { name: 'Change' }));
    expect(screen.getByText(/replaces the one-off queue/)).toBeTruthy();
  });

  it('protects a new schedule that arrives while the form is open', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ codeProjects: true });
    const form = (changed: boolean) => (
      <Providers services={services}>
        <OneOffQueue changed={changed} />
      </Providers>
    );
    const { rerender } = render(form(false));
    await user.click(screen.getByRole('button', { name: 'Change' }));
    rerender(form(true));
    expect(screen.getByRole('alert').textContent).toContain('schedule changed');
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Change' }));
    expect((screen.getByRole('combobox', { name: 'From' }) as HTMLSelectElement).value).toBe('23');
  });

  it('keeps the person’s notes when someone else saved meanwhile, and shows theirs where both changed', async () => {
    const { fetch, calls } = recordingWorld({ codeProjects: true });
    const user = userEvent.setup();
    renderApp(PAGE, mockedServices(fetch));

    const notes = within(await screen.findByRole('region', { name: /keeps in mind$/ }));
    await user.click(notes.getByRole('button', { name: 'Edit' }));
    const purpose = notes.getByRole('textbox', { name: 'What it’s for' });
    await user.clear(purpose);
    await user.type(purpose, 'Mine.');

    // Someone else saves the purpose and the audience while the form is open.
    const memory = (await (await fetch(`/api/v1${B}/code-projects/cdp_whombat`)).json()).board.memory;
    await fetch(`/api/v1${MANAGE}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        revision: 7,
        action: 'memory',
        memory: { ...memory, purpose: 'Theirs.', audience: 'Theirs too.' },
      }),
    });

    // The first save is refused and keeps the form; the next one merges onto what is saved now.
    await user.click(notes.getByRole('button', { name: 'Save' }));
    expect(await notes.findByText(/Your words are kept/)).toBeTruthy();
    expect((purpose as HTMLTextAreaElement).value).toBe('Mine.');
    await waitFor(async () => {
      await user.click(notes.getByRole('button', { name: 'Save' }));
      expect(notes.getByText('Theirs.')).toBeTruthy();
    });
    expect((purpose as HTMLTextAreaElement).value).toBe('Mine.');
    expect((notes.getByRole('textbox', { name: 'Who it’s for' }) as HTMLTextAreaElement).value).toBe(
      'Theirs too.',
    );

    await user.click(notes.getByRole('button', { name: 'Keep mine' }));
    await user.click(notes.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(lastManage(calls)).toMatchObject({
        revision: 8,
        action: 'memory',
        memory: { purpose: 'Mine.', audience: 'Theirs too.' },
      }),
    );
    expect(await notes.findByText('Mine.')).toBeTruthy();
  });

  it('talks over what is worth a look and reports a problem with what shipped in the project chat', async () => {
    const { fetch } = recordingWorld({ codeProjects: true });
    const user = userEvent.setup();
    renderApp(PAGE, mockedServices(fetch));

    const signals = within(await screen.findByRole('region', { name: 'Worth a look · 2' }));
    const overlap = document.querySelector('[data-signal="overlap"]') as HTMLElement;
    expect(overlap.textContent).toContain('may overlap');
    await user.click(within(overlap).getByRole('button', { name: 'Talk about it' }));
    const box = (await screen.findByPlaceholderText('Ask, an idea, a job or /')) as HTMLTextAreaElement;
    await waitFor(() => expect(box.value).toContain('“make chat open faster”'));
    expect(signals.getByText(/seems stuck/)).toBeTruthy();

    const shipped = within(screen.getByRole('region', { name: 'Shipped' }));
    expect(shipped.getByRole('link', { name: 'Try “Project display redesign”' }).getAttribute('href')).toBe(
      'https://app.example.com/projects',
    );
    expect(shipped.queryByRole('link', { name: 'Try “Software page back to the old design”' })).toBeNull();
    await user.click(
      shipped.getByRole('button', { name: 'Report a problem with “Project display redesign”' }),
    );
    await waitFor(() => expect(box.value).toContain('“Project display redesign”'));
  });

  it('keeps Ideas on a Whombat without the roadmap', async () => {
    const { fetch } = recordingWorld(
      { codeProjects: true },
      changing(`${B}/code-projects/cdp_whombat`, ({ board: _, ...page }) => page),
    );
    renderApp(PAGE, mockedServices(fetch));
    expect(await screen.findByText('Ideas · 3')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Roadmap' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Shipped' })).toBeNull();
  });
});

describe('All projects', () => {
  it('says what changed since the last visit and where to start, marking the visit once', async () => {
    const { fetch, calls } = recordingWorld({ codeProjects: true });
    renderApp('/projects', mockedServices(fetch));

    const brief = within(await screen.findByRole('region', { name: /^Since your last visit/ }));
    const start = document.querySelector('[data-briefing-start]') as HTMLElement;
    expect(start.getAttribute('data-briefing-start')).toBe('decide');
    expect(start.textContent).toContain('Whombat');
    expect(brief.getByRole('link', { name: 'Whombat' }).getAttribute('href')).toBe('/projects/cdp_whombat');
    const whombat = document.querySelector('[data-briefing-project="cdp_whombat"]') as HTMLElement;
    expect(whombat.textContent).toContain('1 failed');
    // A project where nothing changed isn't listed.
    expect(document.querySelector('[data-briefing-project="cdp_desk"]')).toBeNull();
    expect(calls.filter((c) => c.path === `${B}/code-projects/visit`)).toHaveLength(1);
  });

  it('lists the decisions across projects and reads a project only once its row opens', async () => {
    const { fetch } = recordingWorld({ codeProjects: true });
    const user = userEvent.setup();
    renderApp('/projects', mockedServices(fetch));
    const desk = `${B}/code-projects/cdp_desk`;
    const readsOf = (path: string) =>
      fetch.mock.calls.filter(([input]) => new URL(String(input), 'http://x').pathname === `/api/v1${path}`)
        .length;

    const decisions = within(await screen.findByRole('region', { name: 'Decisions for you · 4' }));
    expect(readsOf(desk)).toBe(0);
    await user.click(decisions.getByRole('button', { name: 'Show what waits for you in Acme Desk' }));
    const card = await screen.findByText(/Load the ticket list in pages of 50/);
    expect(readsOf(desk)).toBeGreaterThan(0);
    const ask = within(card.closest('[data-ask]') as HTMLElement);
    // A plan stays the person's, in T3 Code: a link there and no approve button here.
    expect(ask.getByRole('link', { name: 'Open in T3 Code to approve' })).toBeTruthy();
    expect(ask.queryByRole('button', { name: /approve/i })).toBeNull();
    expect(ask.getByText(/can’t go on until you approve it in T3 Code/)).toBeTruthy();

    // The assistant's own question comes as Inbox shows it, with what it holds up.
    await user.click(decisions.getByRole('button', { name: 'Show what waits for you in Fusebox' }));
    expect(await screen.findByText(/work here waits for your answer/)).toBeTruthy();
    expect(screen.getByText('Which payment page first?')).toBeTruthy();
  });

  it('shows no briefing on a Whombat that can’t say', async () => {
    const { fetch, calls } = recordingWorld(
      { codeProjects: true },
      changing(`${B}/code-projects`, ({ briefingAvailable: _, ...list }) => list),
    );
    renderApp('/projects', mockedServices(fetch));
    await screen.findByRole('region', { name: /^Decisions for you/ });
    expect(screen.queryByRole('region', { name: /^Since your last visit/ })).toBeNull();
    expect(calls.some((c) => c.path === `${B}/code-projects/visit`)).toBe(false);
  });
});
