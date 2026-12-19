/**
 * The Assistant row in a home's Settings: what the person picked for this home, where it is kept (the Home box for an
 * owner or admin from Home API 2.47, else this browser), with the way to the home's assistant page. No Whombat is opened
 * or read for it.
 */
import { Link } from '@tanstack/react-router';
import {
  fillWords,
  type HomeAgentLink,
  type HomeAgentLinkKey,
  homeAssistantPageWords,
  homeMayAsk,
} from '@whombat/client/home-box-app';
import { homeAgentLinkWords, useHomeAgentLink } from '@whombat/client/home-box-app/react';
import { useMemo, useRef } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import hb from '../homeBox/HomeBox.module.css';
import { webHomeAgentLinks } from './agentLinks';
import type { HomeBoxHere } from './context';

/** The choice for this home in a line: the assistant and its Whombat, none picked, or off. */
export function homeAgentChoiceLine(link: HomeAgentLink, locale?: string | null): string {
  const p = homeAssistantPageWords(locale);
  if (link.kind === 'off') return p.now.off;
  if (link.kind !== 'chosen') return p.now.manual;
  return fillWords(homeAgentLinkWords(locale).chosen, {
    assistant: link.pin.assistantName ?? link.pin.name,
    name: link.pin.name,
  });
}

const NO_SOURCES = () => [];
const NO_SUBSCRIBE = () => () => {};

/** Shown to those Home lets ask about it (owners and admins), whatever their session does now. */
export function HomeAssistantSettingsRow({ here }: { here: HomeBoxHere }) {
  // The person the session named last: the row stays while the session drops for a moment.
  const last = useRef<HomeAgentLinkKey | null>(null);
  if (here.state.phase === 'open' && last.current?.person !== here.state.you.person)
    last.current = { home: here.box, person: here.state.you.person };
  const who = last.current?.home === here.box ? last.current : null;
  // Someone Home doesn't let ask gets no row, and nothing reads a choice for them.
  if (!who || !homeMayAsk(here.role ?? here.away.role)) return null;
  return <ChoiceRow here={here} who={who} />;
}

function ChoiceRow({ here, who }: { here: HomeBoxHere; who: HomeAgentLinkKey }) {
  const { tag } = useWebI18n();
  const p = useMemo(() => homeAssistantPageWords(tag), [tag]);
  // Spread, so the row reads the same with a client that doesn't take the Home box's connection yet.
  const kept = { connection: here.connection };
  const view = useHomeAgentLink({
    ...kept,
    who,
    store: webHomeAgentLinks(),
    sources: NO_SOURCES,
    subscribe: NO_SUBSCRIBE,
    locale: tag,
  });
  const { link } = view;
  return (
    <div className={cx(hb.row, hb.rowWithAction)} data-home-box-row="assistant">
      <dt className={hb.rowLabel}>{p.settings.label}</dt>
      <dd
        className={hb.rowText}
        data-home-assistant-choice={link?.kind ?? 'waiting'}
        aria-busy={link ? undefined : true}
      >
        {link ? homeAgentChoiceLine(link, tag) : view.w.availability.checking}
      </dd>
      <div className={hb.rowActions}>
        <Link
          to={`${here.base}/assistant` as never}
          className={hb.rowAction}
          aria-label={p.settings.changeLabel}
          data-home-assistant-open=""
        >
          {p.settings.change}
        </Link>
      </div>
    </div>
  );
}
