/** The phone's map, the links out of it and the evidence behind the owner's recurring problems. */
import { infrastructureText } from '@whombat/client';
import type { InfrastructureView } from '@whombat/core';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps, ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../data/BurrowProvider';
import { FIXTURE_BURROW } from '../data/config';
import { RoleContext } from '../data/role';
import { CHAT_ROOTS } from '../fixtures/chatChannel';
import { renderOnPhone } from '../test/render';
import { InfrastructureScreen } from './InfrastructureScreen';
import { NewChatSheet } from './NewChatSheet';

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/headers', () => ({
  BackBar: ({ right }: { right?: ReactNode }) => right,
  Screen: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../ui/keyboard', () => ({
  KeyboardAvoidingView: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@react-navigation/native', () => ({
  StackActions: { popTo: vi.fn() },
  useNavigationState: () => null,
}));
vi.mock('../navigation/hooks', () => ({ openHref: vi.fn() }));
vi.mock('../all/host', () => ({ useAllOn: () => false }));
vi.mock('../settings/useSettingsFacts', () => ({ useSettingsPagesHere: () => [] }));
vi.mock('../ui/places', () => ({ SHELL_TARGET: 44 }));
vi.mock('./NewChatSheet', () => ({ NewChatSheet: vi.fn(() => null) }));

type Props = ComponentProps<typeof InfrastructureScreen>;

interface DrawOptions {
  member?: boolean;
  locale?: string;
  change?: (view: InfrastructureView) => Partial<InfrastructureView>;
}

async function draw(
  params?: Props['route']['params'],
  { member = false, locale = 'en', change }: DrawOptions = {},
) {
  const navigate = vi.fn();
  const setParams = vi.fn();
  const popTo = vi.fn();
  const navigation = {
    navigate,
    popTo,
    setParams,
    getState: () => undefined,
  } as unknown as Props['navigation'];
  const reads: string[] = [];
  let latest: InfrastructureView | undefined;
  const screen = (
    <InfrastructureScreen route={{ key: 'i', name: 'Infrastructure', params }} navigation={navigation} />
  );
  let unavailable = false;
  const phone = await renderOnPhone(
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
      {member ? (
        <RoleContext.Provider value={{ role: 'member', admin: true, access: null }}>
          {screen}
        </RoleContext.Provider>
      ) : (
        screen
      )}
    </BurrowProvider>,
    {
      inner: createFixtureFetch(),
      open: true,
      locale,
      reply: async (url, response) => {
        if (!url.endsWith('/infrastructure')) return response;
        reads.push(url);
        if (unavailable) return new Response(null, { status: 503 });
        const view: InfrastructureView = await response.json();
        latest = { ...view, ...change?.(view) };
        return Response.json(latest);
      },
    },
  );
  await phone.settle();
  const press = async (label: string) => {
    const target = phone.all('Pressable').find(({ props }) => {
      const name = props.accessibilityLabel;
      return name === label || name?.startsWith(`${label},`);
    });
    expect(target, label).toBeDefined();
    await act(async () => target?.props.onPress({}));
  };
  return {
    ...phone,
    navigate,
    popTo,
    setParams,
    reads,
    press,
    get view() {
      if (!latest) throw new Error('Expected the map to load');
      return latest;
    },
    offline: () => {
      unavailable = true;
    },
  };
}

describe('Infrastructure on the phone', () => {
  it('keeps an admin member out even on a direct link', async () => {
    const phone = await draw({ tab: 'problems' }, { member: true });
    expect(phone.reads).toHaveLength(0);
    expect(phone.texts().join(' ')).toMatch(/owner/i);
    await phone.unmount();
  });

  it('filters the directory by use and name, then opens the chosen node or another tab', async () => {
    const T = infrastructureText('nl');
    const phone = await draw(undefined, { locale: 'nl' });
    expect(phone.texts()).toContain(T.gapsCount(2));
    expect(phone.texts()).toContain('blackbox');
    await phone.press(T.inUse);
    expect(phone.texts()).not.toContain('blackbox');
    expect(phone.texts()).toContain('AgentDVR');
    await act(async () => phone.all('TextInput')[0]?.props.onChangeText('plex'));
    expect(phone.texts()).not.toContain('AgentDVR');
    await phone.press('Plex');
    expect(phone.navigate).toHaveBeenCalledWith('Infrastructure', {
      node: 'connection:con_plex',
    });
    await phone.press(T.risks);
    expect(phone.setParams).toHaveBeenCalledWith({ tab: 'risks' });
    await phone.press(T.recurring);
    expect(phone.setParams).toHaveBeenCalledWith({ tab: 'problems' });
    await phone.unmount();
  });

  it('unfolds the map’s missing readings with sources, last reading and next steps', async () => {
    const T = infrastructureText('nl');
    const phone = await draw(undefined, { locale: 'nl' });
    const gap = phone.view.gaps?.find((g) => g.reason === 'stale');
    if (!gap?.lastAt) throw new Error('Expected a dated reading');
    expect(phone.texts()).not.toContain(T.gapReason(gap));
    await phone.press(T.gapsCount(2));
    expect(phone.texts()).toContain(T.gapsHint);
    expect(phone.texts()).toContain(T.gapReason(gap));
    expect(phone.texts()).toContain(T.observed(gap.lastAt, phone.view.timeZone));
    expect(phone.texts()).toContain(T.gapAction(gap));
    expect(phone.texts()).toContain(T.gapAction({ area: 'activity', reason: 'timeout' }));
    await phone.press(`Backups, ${T.map}`);
    expect(phone.navigate).toHaveBeenCalledWith('Infrastructure', { node: gap.nodeId });
    await phone.unmount();
  });

  it('can find a missing reading beyond the first group without filtering the map', async () => {
    const T = infrastructureText('nl');
    const phone = await draw(undefined, {
      locale: 'nl',
      change: (view) => ({
        gaps: view.nodes.map(({ id }) => ({ nodeId: id, area: 'activity', reason: 'permission' })),
      }),
    });
    await phone.press(T.gapsCount(phone.view.nodes.length));
    const action = T.gapAction({ area: 'activity', reason: 'permission' });
    const count = () => phone.texts().filter((line) => line === action).length;
    const initial = count();
    await phone.press(`${T.showMore}, ${T.gaps}`);
    expect(count()).toBeGreaterThan(initial);
    const field = phone.all('TextInput').find((input) => input.props.accessibilityLabel === T.gaps);
    await act(async () => field?.props.onChangeText('jellyfin'));
    expect(count()).toBe(1);
    expect(phone.texts()).toContain('blackbox');
    await phone.press(`Jellyfin, ${T.map}`);
    expect(phone.navigate).toHaveBeenCalledWith('Infrastructure', { node: 'connection:con_jellyfin' });
    await phone.unmount();
  });

  it('warns about the affected VM on Media without including an unrelated backup reading', async () => {
    const T = infrastructureText('en');
    const phone = await draw({ node: 'storage:blackbox/media' });
    expect(phone.texts()).not.toContain(T.partial);
    await phone.press(T.gapsCount(1));
    expect(phone.texts()).toContain(T.relatedGaps);
    expect(phone.texts()).toContain(T.gapReason({ area: 'activity', reason: 'timeout' }));
    expect(phone.texts()).not.toContain(T.gapReason({ area: 'storage', reason: 'stale' }));
    await phone.press(`k3s-master, ${T.map}`);
    expect(phone.navigate).toHaveBeenCalledWith('Infrastructure', { node: 'server:pve-02/guest/pve%3A120' });
    await phone.unmount();
  });

  it('keeps an older partial reading uncertain without making up a count', async () => {
    const T = infrastructureText('en');
    const phone = await draw(
      { node: 'connection:con_jellyfin' },
      {
        change: () => ({ partial: true, gaps: undefined, risks: undefined }),
      },
    );
    expect(phone.texts()).toContain(T.partial);
    expect(phone.texts()).not.toContain(T.gapsCount(1));
    expect(phone.texts()).not.toContain(T.noActivity);
    await phone.press(T.partial);
    expect(phone.texts()).toContain(T.gapUnknown);
    await phone.unmount();
  });

  it('falls back to the map for a risks link on an older box that has no ranking', async () => {
    const T = infrastructureText('en');
    const phone = await draw(
      { tab: 'risks' },
      {
        change: () => ({ risks: undefined, gaps: undefined, partial: false }),
      },
    );
    expect(phone.texts()).toContain(T.select);
    expect(phone.texts()).not.toContain(T.risks);
    expect(phone.texts()).not.toContain(T.noRisks);
    await phone.unmount();
  });

  it('does not imply an idle machine when reading its activity timed out', async () => {
    const T = infrastructureText('en');
    const phone = await draw({ node: 'server:pve-02/guest/pve%3A120' });
    expect(phone.texts()).toContain(T.gapsCount(1));
    expect(phone.texts()).not.toContain(T.noActivity);
    await phone.unmount();
  });

  it('shows both directions, interrupted streams and the change window, and opens native guest details', async () => {
    const T = infrastructureText('en');
    const phone = await draw({ node: 'server:blackbox/guest/docker%3Aplex' });
    const text = phone.texts().join(' ');
    expect(text).not.toContain(T.partial);
    expect(text).not.toContain(T.gapsCount(1));
    expect(text).not.toContain(T.gapsCount(2));
    expect(text).toContain(T.evidence.mount);
    expect(text).toContain(T.evidence.connection);
    expect(text).toContain(T.activity({ kind: 'streaming', count: 2, at: '' }));
    expect(text).toContain('02:00–04:00');
    await phone.press('Media');
    expect(phone.navigate).toHaveBeenCalledWith('Infrastructure', {
      node: 'storage:blackbox/media',
    });
    await phone.press(T.details);
    expect(phone.navigate).toHaveBeenCalledWith('Guest', expect.objectContaining({ guestId: 'docker:plex' }));
    phone.offline();
    await phone.press(T.refresh);
    await phone.settle();
    expect(phone.texts()).toContain(T.stale);
    expect(phone.texts()).toContain('Plex');
    await phone.unmount();
  });

  it('keeps the rankings when searching for a service and links each step back to the map', async () => {
    const T = infrastructureText('nl');
    const phone = await draw({ tab: 'risks' }, { locale: 'nl' });
    const media = phone.view.risks?.find((risk) => risk.nodeId === 'storage:blackbox/media');
    if (!media) throw new Error('Expected Media in the ranking');
    expect(phone.texts()).toContain(T.risksHint);
    expect(phone.texts()).toContain(T.riskSummary(media));
    expect(phone.texts()).toContain('Media');
    expect(phone.texts().indexOf('Media')).toBeLessThan(phone.texts().indexOf('pve-02'));
    await act(async () => phone.all('TextInput')[0]?.props.onChangeText('plex'));
    expect(phone.texts()).not.toContain('pve-02');
    await phone.press(`${T.gapsCount(1)}, Media`);
    expect(phone.texts()).toContain(T.gapAction({ area: 'activity', reason: 'timeout' }));
    await phone.press(`${T.showWhy}, Media`);
    const words = phone.texts();
    expect(words).toContain(`${T.relation.runs_on} · ${T.evidence.connection}`);
    expect(words).toContain(`${T.relation.stores_on} · ${T.evidence.mount}`);
    expect(words).toContain('Plex');
    expect(words.indexOf('Plex')).toBeLessThan(words.indexOf('Jellyfin'));
    await phone.press(`plex, ${T.kind.container}`);
    expect(phone.navigate).toHaveBeenCalledWith('Infrastructure', {
      node: 'server:blackbox/guest/docker%3Aplex',
    });
    await phone.press('Media');
    expect(phone.navigate).toHaveBeenCalledWith('Infrastructure', { node: media.nodeId });
    await phone.unmount();
  });

  it.each([true, false])(
    'qualifies empty rankings when readings are missing (partial %s)',
    async (partial) => {
      const T = infrastructureText('en');
      const phone = await draw(
        { tab: 'risks' },
        {
          change: (view) => ({ partial, gaps: partial ? view.gaps : [], risks: [] }),
        },
      );
      expect(phone.texts()).toContain(partial ? T.noRisksPartial : T.noRisks);
      await phone.unmount();
    },
  );

  it('shows a possible common cause and lets the owner follow both paths to it', async () => {
    const T = infrastructureText('nl');
    const phone = await draw({ tab: 'problems' }, { locale: 'nl' });
    const clue = phone.view.problems.find((p) => p.name === 'Plex')?.shared?.[0];
    if (!clue?.peers[0]) throw new Error('Expected a shared dependency');
    expect(phone.texts()).toContain(T.sharedHint);
    expect(phone.texts()).toContain(T.clueSummary(clue));
    expect(phone.texts().join(' ')).toContain(T.date(clue.lastAt, phone.view.timeZone));
    await phone.press(T.cluePeer(clue.peers[0]));
    expect(phone.navigate).toHaveBeenCalledWith('Infrastructure', { node: 'connection:con_jellyfin' });
    await phone.press(`${T.showWhy}, Media`);
    expect(phone.texts()).toContain('k3s-master');
    expect(phone.texts()).toContain('plex');
    await phone.press('Media');
    expect(phone.navigate).toHaveBeenCalledWith('Infrastructure', { node: clue.nodeId });
    await phone.unmount();
  });

  it('keeps incident and change evidence readable when the dependency is missing from the map', async () => {
    const T = infrastructureText('en');
    const phone = await draw(
      { tab: 'problems' },
      {
        change: (view) => ({
          nodes: view.nodes.filter((node) => node.name !== 'Media'),
          problems: view.problems.map((p) => ({
            ...p,
            shared: p.shared?.map((clue) => ({
              ...clue,
              incidents: 2,
              peers: [],
              episodes: 0,
              changes: [{ words: 'Backup started', count: 2, lastAt: clue.lastAt }],
            })),
          })),
        }),
      },
    );
    expect(phone.texts()).toContain('Media');
    expect(phone.texts()).toContain(T.clueIncident(2));
    expect(phone.texts()).toContain('Backup started');
    expect(phone.texts()).not.toContain(T.showWhy);
    expect(phone.buttons().some((button) => button.label.startsWith('Media,'))).toBe(false);
    await phone.unmount();
  });

  it('opens the same thread or a new draft and lets the owner unfold the evidence', async () => {
    const T = infrastructureText('en');
    const phone = await draw({ tab: 'problems' });
    expect(phone.texts().join(' ').toLowerCase()).toContain(T.followUp.toLowerCase());
    expect(phone.texts()).not.toContain(T.correlation);
    await phone.press(`${T.showMore}, pve-02`);
    expect(phone.texts()).toContain(T.correlation);
    expect(phone.texts().join(' ').toLowerCase()).toContain(T.fixes.toLowerCase());
    await phone.press(`${T.openThread}, pve-02`);
    expect(phone.navigate).toHaveBeenCalledWith('Thread', { messageId: CHAT_ROOTS.memory, back: T.title });
    await phone.press(`${T.investigate}, Plex`);
    expect(vi.mocked(NewChatSheet).mock.calls.at(-1)?.[0]).toMatchObject({
      visible: true,
      initialText: expect.stringContaining('Plex'),
      subject: { kind: 'connection', id: 'con_plex' },
    });
    await phone.unmount();
  });

  it('lets the owner recover from a link to a removed item without asking about a different one', async () => {
    const T = infrastructureText('en');
    const phone = await draw({ node: 'server:removed' });
    expect(phone.texts()).toContain(T.missing);
    expect(phone.buttons().map((button) => button.label)).not.toContain(T.ask);
    await phone.press(T.map);
    expect(phone.popTo).toHaveBeenCalledWith('Infrastructure', { tab: 'map' });
    await phone.unmount();
  });
});
