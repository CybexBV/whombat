/**
 * What a member sees on the cards only the owner answers (members-channels.md): the card as it stands, with nothing
 * that opens the owner's pages or acts for them.
 */
import { render, screen } from '@testing-library/react';
import type { DeviceSkillCard as DeviceSkillCardData, TaskCard as TaskCardData } from '@whombat/core';
import { run as fixtureRun, PRINCIPALS } from '@whombat/fixtures';
import { describe, expect, it } from 'vitest';
import { Providers } from '../../app/providers';
import { fixtureServices } from '../../test/renderApp';
import { planAllMarkers, runLineDone } from './cardStates';
import { DeviceSkillCard, initialChoices } from './DeviceSkillCard';
import { PlanCard } from './PlanCard';
import { principalLookup } from './parts';
import { RunCard } from './RunCard';
import { RunLine } from './RunLine';
import { RunLiveCard } from './RunLiveCard';
import { TaskCard } from './TaskCard';

const principals = principalLookup(PRINCIPALS);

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
