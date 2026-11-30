/**
 * What a member sees on the cards only the owner answers (members-channels.md): the card as it stands, with nothing
 * that opens the owner's pages or acts for them.
 */
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import type {
  Approval,
  DeviceSkillCard as DeviceSkillCardData,
  LookPlanCard as LookPlanCardData,
  TaskCard as TaskCardData,
} from '@whombat/core';
import { deployApproval, run as fixtureRun, PRINCIPALS, SEED_NOW, SEED_TIME_ZONE } from '@whombat/fixtures';
import { describe, expect, it } from 'vitest';
import { Providers } from '../../app/providers';
import { fixtureServices } from '../../test/renderApp';
import { ApprovalCard } from './ApprovalCard';
import { planAllMarkers, runLineDone } from './cardStates';
import { DeviceSkillCard, initialChoices } from './DeviceSkillCard';
import { LookPlanCardContainer } from './LookPlanCard';
import { PlanCard } from './PlanCard';
import { principalLookup } from './parts';
import { RunCard } from './RunCard';
import { RunLine } from './RunLine';
import { RunLiveCard } from './RunLiveCard';
import { TaskCard } from './TaskCard';

const principals = principalLookup(PRINCIPALS);

describe('a member’s command card', () => {
  const command = (text: string): Approval => ({
    ...deployApproval(),
    keyId: 'deploy.production',
    action: {
      type: 'run_command',
      params: { command: text, category: 'deploy_production', target: 'web-1', reason: null },
    },
  });

  it('leaves out the command block the owner sees', () => {
    const names = () => ({ name: 'Hazel', shortName: 'Hazel' });
    const props = { names, now: SEED_NOW, timeZone: SEED_TIME_ZONE };
    const { container, rerender } = render(<ApprovalCard approval={command('make deploy')} {...props} />);
    expect(container.querySelector('pre')?.textContent).toContain('make deploy');
    // The server sends a member “…” in the command's place.
    rerender(
      <ApprovalCard
        approval={command('…')}
        {...props}
        waitingFor={{ asked: 'Hazel asked Mara', line: 'Waiting for Mara' }}
      />,
    );
    expect(container.querySelector('pre')).toBeNull();
    expect(screen.getByText('Waiting for Mara')).toBeTruthy();
  });
});

describe('a member’s plan card', () => {
  it('shows the steps without Open plan, its canvas, its work or Go ahead', () => {
    render(<PlanCard plan={planAllMarkers} principals={principals} planHref={null} canvas={false} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(planAllMarkers.steps.length);
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /go ahead/i })).toBeNull();
  });
});

const skill: DeviceSkillCardData = {
  kind: 'device_skill',
  proposalId: 'dvp_test' as DeviceSkillCardData['proposalId'],
  name: 'Heat pump',
  readings: [{ key: 'room', label: 'Room', value: '21.0', unit: '°C' }],
  moreReadings: 0,
  actions: [
    {
      key: 'boost',
      label: 'Hot water boost',
      description: 'On or off',
      proposed: { tier: 'ask' },
      valueType: 'boolean',
    },
  ],
  testedAt: '2026-11-30T10:00:00.000Z',
  status: 'proposed',
};

describe('a member’s device skill card', () => {
  const card = (member: boolean) => (
    <DeviceSkillCard
      card={skill}
      choices={initialChoices(skill)}
      onChoice={() => {}}
      member={member}
      onSwitchOn={() => {}}
      onDecline={() => {}}
    />
  );

  it('shows what it reads and may change, but only the owner switches it on', () => {
    const { container, rerender } = render(card(false));
    expect(container.querySelector('[data-device-switch-on]')).not.toBeNull();
    rerender(card(true));
    expect(screen.getAllByText('Hot water boost').length).toBeGreaterThan(0);
    expect(container.querySelector('[data-device-switch-on]')).toBeNull();
    const radios = screen.getAllByRole('radio');
    expect(radios.length).toBeGreaterThan(0);
    for (const radio of radios) expect(radio.matches(':disabled')).toBe(true);
  });
});

describe('a member’s run cards', () => {
  const pr = { ...fixtureRun, prNumber: 3 };

  it('show the run without Watch run, Branch room or the pull request’s link', () => {
    const { rerender } = render(<RunCard run={pr} branchHref="/rooms/pr-3" />);
    expect(screen.queryAllByRole('link').length).toBeGreaterThan(0);
    rerender(<RunCard run={pr} branchHref="/rooms/pr-3" member />);
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    rerender(<RunLiveCard run={{ ...pr, status: 'live' }} prHref="/rooms/pr-3" member />);
    expect(screen.getByText('PR #3')).toBeTruthy();
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    rerender(
      <RunLine
        run={runLineDone}
        chips={{ prNumber: 3, diff: null, files: null }}
        prHref="/rooms/pr-3"
        member
      />,
    );
    expect(screen.getByText('PR #3')).toBeTruthy();
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });
});

describe('a member’s server task card', () => {
  const task: TaskCardData = {
    kind: 'task',
    followedTaskId: 'ftk_member01' as TaskCardData['followedTaskId'],
    serverId: 'home-assistant',
    server: 'Home Assistant',
    title: 'Installing 23 updates on Home Assistant',
    state: 'ok',
    startedAt: '2026-10-21T10:00:00.000Z',
    endedAt: '2026-10-21T10:04:12.000Z',
    result: null,
  };

  it('names the server without a link to its page', () => {
    render(
      <Providers services={fixtureServices()}>
        <TaskCard burrow="burrow-hq" card={task} member />
      </Providers>,
    );
    expect(screen.getByText('Home Assistant')).toBeTruthy();
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });
});

describe('a member’s look plan card', () => {
  const at = '2026-11-30T10:00:00.000Z';
  const card: LookPlanCardData = {
    kind: 'look_plan',
    researchId: 'lrs_member01',
    plan: {
      name: 'pve-01',
      state: 'waiting',
      steps: ['Restart nginx'],
      title: 'nginx stopped',
      summary: null,
      research: { key: 'server:pve-01', state: 'found', plan: ['Restart nginx'], at },
      at,
    },
  };

  function renderPlan(member: boolean) {
    const router = createRouter({
      routeTree: createRootRoute({
        component: () => <LookPlanCardContainer burrow="burrow-hq" card={card} size="md" member={member} />,
      }),
      history: createMemoryHistory({ initialEntries: ['/channels'] }),
    });
    return render(
      <Providers services={fixtureServices()}>
        <RouterProvider router={router} />
      </Providers>,
    );
  }

  it('shows the steps, and only the owner gives it Go ahead', async () => {
    const owner = renderPlan(false);
    expect(await screen.findByRole('button', { name: /go ahead/i })).toBeTruthy();
    owner.unmount();
    renderPlan(true);
    expect(await screen.findByText('Restart nginx')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /go ahead/i })).toBeNull();
  });
});
