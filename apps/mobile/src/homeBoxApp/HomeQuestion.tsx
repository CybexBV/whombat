/**
 * Asking about a home from Whombat Home (docs/decisions/product-apps.md). The question starts in Home
 * and is asked on the website, in one browser tab that holds both the person's Home and Whombat sessions: there they
 * choose a Whombat they own, read exactly what goes to private Chat, and review any suggestion within ten minutes
 * before Home changes anything. The phone only opens that page, after saying what happens there, and reads the home
 * again when the person is back. A connector link opens only the directory. All choices stay on this phone.
 *
 * The person's assistant choice for the home comes first (PAPP-18): the phone reads it where it is kept (the Home box
 * from Home API 2.47, else this phone) and offers Ask only while it allows something here. Off, a choice not known
 * yet, or a page the chosen assistant may not help with shows no Ask. The address opens the page alone; the website
 * reads the choice again before anything is shared.
 */
import {
  type HomeAgentLinkKey,
  type HomeAgentLinkStore,
  type HomeAskStart,
  homeAskOffered,
  homeMayAsk,
  homeQuestionWords,
  memoryHomeAgentLinkStore,
} from '@whombat/client/home-box-app';
import { useHomeAgentLink } from '@whombat/client/home-box-app/react';
import { useRef } from 'react';
import { useI18n } from '../i18n';
import { HomeSuggestion } from '../ui/HomeSuggestion';
import { Button } from '../ui/primitives';
import { phoneHomeAgentLinks } from './agentLinks';
import { useHomeDevice } from './device';
import { HomeWebHandoffSheet } from './HomeQuestionHandoff';
import { type HomeBoxHere, useHomeBoxScope } from './here';
import { type HomeWebHandoffState, useHomeWebHandoff } from './questionHost';

export { HomeSuggestion };

const NO_SOURCES = () => [];
const NO_SUBSCRIBE = () => () => {};
/** The demo's made-up home, and a page drawn without the phone's part, keep nothing on the phone. */
let demoLinks: HomeAgentLinkStore | null = null;
const demoStore = () => {
  demoLinks ??= memoryHomeAgentLinkStore();
  return demoLinks;
};

/** Whose choice: the home and the person its session names, kept while the session drops for a moment. */
function useWho(here: HomeBoxHere | null): HomeAgentLinkKey | null {
  const last = useRef<HomeAgentLinkKey | null>(null);
  if (here?.state.phase === 'open') {
    const person = here.state.you.person;
    if (last.current?.home !== here.box || last.current.person !== person)
      last.current = { home: here.box, person };
  }
  return here && last.current?.home === here.box ? last.current : null;
}

/** The way to the website's page of the same home, or null while this person's choice of assistant offers none. */
export function useHomeAsk(start: HomeAskStart | null): { label: string; web: HomeWebHandoffState } | null {
  const { rawLocale } = useI18n();
  const here = useHomeBoxScope();
  const device = useHomeDevice();
  const w = homeQuestionWords(rawLocale);
  const label = start?.kind === 'rule' ? w.newRule : w.ask;
  const who = useWho(here);
  // The choice alone: the phone holds no session with a Whombat, so none is read.
  const { link } = useHomeAgentLink({
    connection: here?.connection ?? null,
    who,
    store: device && !device.demo ? phoneHomeAgentLinks() : demoStore(),
    sources: NO_SOURCES,
    subscribe: NO_SUBSCRIBE,
    locale: rawLocale,
  });
  // Only the directory crosses to the browser. Choose equipment and preview what to share there.
  const web = useHomeWebHandoff({
    box: here?.box ?? '',
    home: here?.name ?? '',
    page: !start || start.kind === 'connector' ? { kind: 'connector' } : start,
    ask: label,
  });
  if (!start || here?.state.phase !== 'open' || !homeMayAsk(here.role) || !web.handoff) return null;
  return homeAskOffered(link, start).length ? { label, web } : null;
}

/** Home → the website's page of the same home, where the person asks their own Whombat in private Chat. */
export function HomeAsk({ start }: { start: HomeAskStart }) {
  const ask = useHomeAsk(start);
  if (!ask) return null;
  return (
    <>
      <Button label={ask.label} variant="secondary" onPress={ask.web.start} />
      <HomeWebHandoffSheet web={ask.web} />
    </>
  );
}
