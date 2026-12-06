/**
 * What the Settings list and its tab's dot read. Each page's own read, the
 * ones its page makes too, so opening a row finds them in the cache: the assistant from the bootstrap (its name and
 * what it runs on) with the AI sign-ins (once, no polling), the connections, the box's screen (`desk.get`) or its
 * screens of widgets, and a managed Whombat's status (`appliance.status`, read when the list shows and every five
 * minutes for the dot).
 */

import { useQuery } from '@tanstack/react-query';
import type { SettingsPageId } from '@whombat/client';
import { deskScreenLine, deskSectionShown } from '@whombat/client/desk';
import { useDesk, useDeskScreens } from '@whombat/client/desk/react';
import { homeBoxSettingsShown } from '@whombat/client/home-box';
import { updateReady, type WhombatOverview, whombatOverview } from '@whombat/client/managed';
import { placeNewsShown, useChannels, useSessionProtocol } from '@whombat/client/react';
import Constants from 'expo-constants';
import { useMemo } from 'react';
import { useBurrowBase } from '../data/BurrowProvider';
import { connectionsLine } from '../data/connections';
import { useIsOwner } from '../data/role';
import { useAgentWords, useTheAgentHere } from '../data/useAgent';
import { useConnections } from '../data/useConnections';
import { useI18n } from '../i18n';
import { useManaged } from '../managed/context';
import { overviewInput } from '../managed/thisWhombat';
import { applianceStatusQuery } from '../managed/useApplianceStatus';
import { useAppUpdate } from '../managed/useAppUpdate';
import { useDeskApi } from '../managed/useDesk';
import { useAiProviderCards } from './AiSection';
import {
  type ApplianceLine,
  assistantLine,
  demoApplianceLine,
  managedApplianceLine,
  settingsTabDot,
} from './list';
import {
  phonePagesHere,
  type SettingsListRow,
  type SettingsNeed,
  settingsListRows,
  settingsNeeds,
} from './pages';
import { screensOffered, screensRowLine } from './screens/screensList';

const FIVE_MINUTES = 5 * 60_000;

/**
 * A managed Whombat's Overview from its status alone, and the release waiting for the owner's yes; undefined while it
 * loads, null when it can't be read (the list says so, its rows still work), and none in the demo world.
 */
function useWhombatStatus(): { overview: WhombatOverview; ready: string | null } | null | undefined {
  const { rawLocale } = useI18n();
  const managed = useManaged();
  const { timeZone } = useBurrowBase();
  const agent = useAgentWords().name;
  const status = useQuery({ ...applianceStatusQuery(managed), refetchInterval: FIVE_MINUTES });
  return useMemo(() => {
    if (!managed) return null;
    if (!status.data) return status.error ? null : undefined;
    const overview = whombatOverview(
      overviewInput({
        status: status.data,
        endpoints: null,
        passkeys: null,
        app: Constants.expoConfig?.version ?? null,
        timeZone,
        agent,
        locale: rawLocale,
      }),
    );
    return { overview, ready: updateReady(status.data) };
  }, [managed, status.data, status.error, timeZone, agent, rawLocale]);
}

/**
 * A managed Whombat's line for the tab's dot: the shared Overview, and “Update ready” while an update waits for the
 * owner's yes; undefined while it loads, null when it can't be read. The demo world's says so.
 */
export function useApplianceLine(): ApplianceLine | null | undefined {
  const { rawLocale } = useI18n();
  const { mode } = useBurrowBase();
  const whombat = useWhombatStatus();
  if (mode !== 'managed') return demoApplianceLine(mode, rawLocale);
  if (!whombat) return whombat;
  return managedApplianceLine(whombat.overview, whombat.ready, rawLocale);
}

/** The assistant's line from what the bootstrap and the AI sign-ins say. */
function useAssistantFacts() {
  const agent = useTheAgentHere();
  const ai = useAiProviderCards();
  const facts = useMemo(
    () => (agent ? { name: agent.name, provider: agent.runtime.provider } : undefined),
    [agent],
  );
  return { agent: facts, ai };
}

/** The Settings tab's dot: the assistant's AI sign-in and This Whombat, then a newer app. */
export function useSettingsTabDot(): 'ok' | 'warn' | 'bad' | null {
  const assistant = useAssistantFacts();
  const appliance = useApplianceLine();
  const update = useAppUpdate(useManaged()?.updates) !== null;
  const { rawLocale } = useI18n();
  return settingsTabDot({ agent: assistantLine(assistant, rawLocale), appliance: appliance ?? null, update });
}

/** The screens' line where the Whombat has a screen or screens of widgets; null where it has neither. */
function useScreensLine(): string | null {
  const { rawLocale } = useI18n();
  const deskApi = useDeskApi();
  const desk = useDesk(deskApi).data;
  const asked = useDeskScreens(deskApi);
  const screens = screensOffered(asked) === 'screens' ? asked.data : undefined;
  if (screens) return screensRowLine(screens, rawLocale);
  return desk && deskSectionShown(desk) ? deskScreenLine(desk.display, rawLocale) : null;
}

/** The pages this phone shows here, in the list's order. */
export function useSettingsPagesHere(): SettingsPageId[] {
  const { mode, slug } = useBurrowBase();
  const protocol = useSessionProtocol();
  const news = placeNewsShown(protocol);
  const screens = useScreensLine() !== null;
  // People where the Whombat takes members: it answers its channels (members-channels.md).
  const people = useChannels(mode === 'managed' ? slug : null).data !== undefined;
  // Whombat Home for the owner of a Whombat that speaks it, and in the demo, whose made-up Home box pairs (home.md).
  const owner = useIsOwner();
  const homeBox = mode === 'fixtures' || homeBoxSettingsShown({ protocol, owner });
  return useMemo(
    () => phonePagesHere({ managed: mode === 'managed', news, screens, people, homeBox }),
    [mode, news, screens, people, homeBox],
  );
}

/**
 * The list as far as each page has answered: its rows with their lines, what needs the person, and the Whombat's own
 * read (undefined while it loads, null when it couldn't be read; the demo world has none to wait for).
 */
export function useSettingsList(): {
  rows: SettingsListRow[];
  needs: SettingsNeed[];
  whombat: 'ok' | null | undefined;
} {
  const { rawLocale: locale } = useI18n();
  const { mode } = useBurrowBase();
  const agent = useAgentWords().name;
  const { ai } = useAssistantFacts();
  const whombat = useWhombatStatus();
  // The same reads as Settings → Connections, so opening it finds them in the cache.
  const { list, rows: connected } = useConnections();
  const connections = useMemo(
    () => (list.data ? connectionsLine(connected, locale) : undefined),
    [list.data, connected, locale],
  );
  const screens = useScreensLine();
  const pages = useSettingsPagesHere();
  return useMemo(() => {
    const facts = {
      pages,
      agent,
      ai,
      connections,
      overview: whombat?.overview ?? null,
      ready: whombat?.ready ?? null,
      screens,
      demo: mode !== 'managed',
    };
    return {
      rows: settingsListRows(facts, locale),
      needs: settingsNeeds(facts, locale),
      whombat: mode !== 'managed' ? 'ok' : whombat ? 'ok' : whombat,
    };
  }, [pages, agent, ai, connections, whombat, screens, mode, locale]);
}
