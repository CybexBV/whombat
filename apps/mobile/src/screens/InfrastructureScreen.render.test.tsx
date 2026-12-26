/** The phone's map, the links out of it and the evidence behind the owner's recurring problems. */
import { infrastructureText } from '@whombat/client';
import type { InfrastructureView } from '@whombat/core';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps, ReactNode } from 'react';
import { Keyboard } from 'react-native';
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
  const search = async (query: string, label = infrastructureText(locale).search) => {
    const field = phone.all('TextInput').find(({ props }) => props.accessibilityLabel === label);
    expect(field, label).toBeDefined();
    await act(async () => field?.props.onChangeText(query));
  };
  return {
    ...phone,
    navigate,
    popTo,
    setParams,
    reads,
    press,
    search,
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

  it('starts on Overview with only freshness above the tabs and no selected item or directory', async () => {
    const T = infrastructureText('nl');
    const phone = await draw(undefined, { locale: 'nl' });
    const { at, timeZone, nodes } = phone.view;
    const words = phone.texts();
    expect(words.slice(0, 3)).toEqual([T.title, T.checked(at, new Date(at), timeZone), T.overview]);
    expect(words).toContain(T.summary(phone.view, false));
    expect(words).toContain(T.select);
    expect(words.filter((word) => word === T.gapsCount(2))).toHaveLength(1);
    expect(words).not.toContain(T.partial);
    expect(words).not.toContain(T.gapsHint);
    expect(words).not.toContain(T.ask);
    expect(words).not.toContain(T.window(phone.view));
    expect(words.filter((word) => nodes.some((node) => node.name === word))).toEqual([]);
    expect(phone.navigate).not.toHaveBeenCalled();
    const tabs = phone.all('Pressable').filter(({ props }) => props.accessibilityRole === 'tab');
    expect(tabs.map(({ props }) => props.accessibilityLabel)).toEqual(
      expect.arrayContaining([T.overview, T.explore]),
    );
    expect(
      tabs
        .filter(({ props }) => props.accessibilityState.selected)
        .map(({ props }) => props.accessibilityLabel),
    ).toEqual([T.overview]);
    await phone.press(T.explore);
    expect(phone.setParams).toHaveBeenCalledWith({ tab: 'risks' });
    await phone.press(T.recurring);
    expect(phone.setParams).toHaveBeenCalledWith({ tab: 'problems' });
    await phone.unmount();
  });

  it('hides empty tabs and qualifies the overview when a refresh fails', async () => {
    const T = infrastructureText('en');
    const phone = await draw(undefined, {
      change: () => ({ risks: [], problems: [], gaps: [], partial: false }),
    });
    expect(phone.texts()).not.toContain(T.explore);
    expect(phone.texts()).not.toContain(T.recurring);
    expect(phone.texts()).toContain(T.summary(phone.view, false));
    phone.offline();
    await phone.press(T.refresh);
    await phone.settle();
    expect(phone.texts()).toContain(T.summary(phone.view, true));
    expect(phone.texts()).not.toContain(T.summary(phone.view, false));
    await phone.unmount();
  });

  it('honours a direct link to empty recurring problems and can switch back to Overview', async () => {
    const T = infrastructureText('en');
    const phone = await draw({ tab: 'problems' }, { change: () => ({ problems: [] }) });
    expect(phone.texts()).toContain(T.recurring);
    expect(phone.texts()).toContain(T.noProblems);
    await phone.press(T.overview);
    expect(phone.setParams).toHaveBeenCalledWith({ tab: 'map' });
    await phone.unmount();
  });

  it('opens the directory on search or a filter and dismisses the keyboard on selection', async ({
    onTestFinished,
  }) => {
    const T = infrastructureText('nl');
    const phone = await draw(undefined, { locale: 'nl' });
    expect(phone.all('FlatList')[0]?.props.keyboardShouldPersistTaps).toBe('handled');
    await phone.search('jellyfin');
    expect(phone.texts()).toContain('Jellyfin');
    expect(phone.texts()).not.toContain('blackbox');
    expect(phone.navigate).not.toHaveBeenCalled();
    await phone.press(T.clearSearch);
    expect(phone.texts()).toContain(T.select);
    expect(phone.texts()).not.toContain('Jellyfin');
    await phone.press(T.all);
    expect(phone.texts()).toContain('blackbox');
    await phone.press(T.inUse);
    expect(phone.texts()).not.toContain('blackbox');
    expect(phone.texts()).toContain('AgentDVR');
    await phone.search('plex');
    expect(phone.texts()).not.toContain('AgentDVR');
    expect(phone.texts()).not.toContain('plex');
    const dismiss = vi.spyOn(Keyboard, 'dismiss');
    onTestFinished(() => dismiss.mockRestore());
    await phone.press('Plex');
    expect(dismiss).toHaveBeenCalled();
    expect(phone.navigate).toHaveBeenCalledWith('Infrastructure', {
      node: 'connection:con_plex',
    });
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
    await phone.search('jellyfin', T.gaps);
    expect(count()).toBe(1);
    expect(phone.texts()).not.toContain('blackbox');
    expect(phone.texts()).toContain(T.select);
    await phone.press(T.all);
    expect(phone.texts()).toContain('blackbox');
    await phone.press(`Jellyfin, ${T.map}`);
    expect(phone.navigate).toHaveBeenCalledWith('Infrastructure', { node: 'connection:con_jellyfin' });
    await phone.unmount();
  });

  it('warns about the affected VM on Media without including an unrelated backup reading', async () => {
    const T = infrastructureText('en');
    const phone = await draw({ node: 'storage:blackbox/media' });
    expect(phone.texts()).not.toContain(T.partial);
    expect(phone.texts()).not.toContain(T.gapsCount(2));
    expect(phone.texts()).not.toContain(T.summary(phone.view, false));
    await phone.press(T.gapsCount(1));
    expect(phone.texts()).toContain(T.relatedGaps);
    expect(phone.texts()).toContain(T.gapReason({ area: 'activity', reason: 'timeout' }));
    expect(phone.texts()).not.toContain(T.gapReason({ area: 'storage', reason: 'stale' }));
    await phone.press(`k3s-master, ${T.map}`);
    expect(phone.navigate).toHaveBeenCalledWith('Infrastructure', { node: 'server:pve-02/guest/pve%3A120' });
    await phone.press(T.overview);
    expect(phone.popTo).toHaveBeenCalledWith('Infrastructure', { tab: 'map' });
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

  it('falls back to Overview for an Explore link on an older box that has no ranking', async () => {
    const T = infrastructureText('en');
    const phone = await draw(
      { tab: 'risks' },
      {
        change: () => ({ risks: undefined, gaps: undefined, partial: false }),
      },
    );
    expect(phone.texts()).toContain(T.select);
    expect(phone.texts()).toContain(T.overview);
    expect(phone.texts()).not.toContain(T.explore);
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

  it('previews three shared dependencies and searches beyond them even with the list folded', async () => {
    const T = infrastructureText('en');
    const phone = await draw({ tab: 'risks' });
    const rows = () => phone.texts().filter((line) => line === T.showWhy);
    expect(rows()).toHaveLength(3);
    expect(phone.texts()).not.toContain('pve-02');
    expect(phone.texts().filter((line) => line === T.gapsCount(2))).toHaveLength(1);
    expect(phone.texts()).not.toContain(T.gapsCount(1));
    await phone.press(T.showAll);
    expect(rows()).toHaveLength(4);
    expect(phone.texts().indexOf('Media')).toBeLessThan(phone.texts().indexOf('pve-02'));
    await phone.press(T.showLess);
    expect(phone.texts()).not.toContain('pve-02');
    await phone.search('jellyfin');
    expect(rows()).toHaveLength(4);
    expect(phone.texts()).toContain('pve-02');
    expect(phone.texts()).not.toContain(T.showAll);
    await phone.press(T.clearSearch);
    expect(rows()).toHaveLength(3);
    await phone.unmount();
  });

  it('omits Show all when the ranking fits and keeps older partial readings uncertain', async () => {
    const T = infrastructureText('en');
    const phone = await draw(
      { tab: 'risks' },
      { change: (view) => ({ risks: view.risks?.slice(0, 3), partial: true, gaps: undefined }) },
    );
    expect(phone.texts()).not.toContain(T.showAll);
    expect(phone.texts()).toContain(T.partial);
    expect(phone.texts()).not.toContain(T.gapsCount(1));
    await phone.unmount();
  });

  it('keeps the warning if a refresh loses the ranking during a search', async () => {
    const T = infrastructureText();
    let incomplete = false;
    const phone = await draw(
      { tab: 'risks' },
      { change: () => (incomplete ? { risks: [], partial: true } : {}) },
    );
    try {
      await phone.search('plex');
      incomplete = true;
      await phone.press(T.refresh);
      await phone.settle();
      expect(phone.texts()).toContain(T.noRisksPartial);
      expect(phone.texts()).not.toContain(T.noResults);
    } finally {
      await phone.unmount();
    }
  });

  it('shows evidence only on request and links each step back to the map', async () => {
    const T = infrastructureText('nl');
    const phone = await draw({ tab: 'risks' }, { locale: 'nl' });
    const media = phone.view.risks?.find((risk) => risk.nodeId === 'storage:blackbox/media');
    if (!media) throw new Error('Expected Media in the ranking');
    expect(phone.texts()).toContain(T.risksHint);
    expect(phone.texts()).toContain(T.riskUses(media));
    expect(phone.texts()).not.toContain(T.riskSummary(media));
    expect(phone.texts()).toContain('Media');
    await phone.search('plex');
    expect(phone.texts()).not.toContain('pve-02');
    expect(phone.texts()).not.toContain('Plex');
    expect(phone.texts()).not.toContain(T.gapsCount(1));
    await phone.press(`${T.showWhy}, Media`);
    const words = phone.texts();
    expect(words).toContain(T.riskSummary(media));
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
      expect(phone.texts()).toContain(T.explore);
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
    await phone.press(T.overview);
    expect(phone.popTo).toHaveBeenCalledWith('Infrastructure', { tab: 'map' });
    await phone.unmount();
  });
});
