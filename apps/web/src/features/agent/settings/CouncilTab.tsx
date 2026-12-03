import { ApiError, councilSeatView } from '@whombat/client';
import { queryHook } from '@whombat/client/react';
import type { CouncilProviderOption, CouncilSeatSetup } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { LoadErrorNote } from '../../../app/runtime';
import { cx } from '../../../components/cx';
import { SkeletonRows } from '../../../components/ListState';
import { COUNCIL_SETUP_WORDS as W } from '../../../i18n/clientWords';
import { refusalText } from '../../conversations/refusal';
import settings from '../../settings/SettingsScreen.module.css';
import type { SettingsTabProps } from './AgentTab';
import agent from './AgentTab.module.css';
import c from './Council.module.css';
import perm from './Permissions.module.css';

/** Who T3 Code's council sits and what T3 Code can run now (`councils.setup`). */
export const useCouncilSetup = queryHook(api.councils.setup);

/** Why the council didn't load: an older Whombat doesn't have it yet; else try again. */
function loadProblem(error: unknown): string {
  return error instanceof ApiError && (error.status === 404 || error.status === 501)
    ? refusalText(error, W.loadFailed)
    : W.loadFailed;
}

/**
 * Settings → the assistant → **Council** (Whombat docs/decisions/council.md): the one council the assistant calls, to
 * read. T3 Code's own council skill decides who sits and how the council runs (its rounds, when it stops), so the page
 * shows who sits and says to change the skill in T3 Code. Nothing here is edited, so nothing is ever unsaved.
 */
export function CouncilTab({ burrow, profile }: SettingsTabProps) {
  const { data, error, refetch } = useCouncilSetup({ params: { burrow } }, { retry: false });

  if (!data)
    return error ? (
      <LoadErrorNote error={error} message={loadProblem(error)} onRetry={() => void refetch()} />
    ) : (
      <SkeletonRows count={3} lines={2} />
    );

  const { setup, automatic, options } = data;
  // T3 Code's council when it can say who; else the AIs its last council sat.
  const seats = automatic.length > 0 ? automatic : (setup?.seats ?? []);
  return (
    <>
      <p className={perm.intro}>{W.intro(profile.agent.name)}</p>
      {options === null && data.t3 !== 'ready' ? (
        <p className={agent.notice} data-council-t3={data.t3}>
          {W.t3[data.t3]}
        </p>
      ) : null}
      <div className={cx(settings.card, c.list)}>
        <div className={cx(settings.row, c.setup)} data-council="">
          <span className={settings.rowMain}>
            {seats.length > 0 ? (
              <>
                <span className={c.lead}>{W.sits}</span>
                <SeatList seats={seats} options={options} />
                <span className={c.sitsHint} data-council-hint="">
                  {W.sitsHint}
                </span>
              </>
            ) : (
              <span className={c.lead}>{W.sitsUnknown}</span>
            )}
          </span>
        </div>
      </div>
    </>
  );
}

/** The council's seats, a line each: its company, then its model and effort; one T3 Code can't run now is muted. */
function SeatList({
  seats,
  options,
}: {
  seats: readonly CouncilSeatSetup[];
  options: readonly CouncilProviderOption[] | null;
}) {
  return (
    <ul className={c.seats}>
      {seats.map((seat) => {
        const view = councilSeatView(seat, options);
        return (
          <li
            // Seats keep their order; the same model never sits twice on a saved council.
            key={`${seat.provider}:${seat.model}`}
            className={cx(c.seat, !view.available && c.unavailable)}
            data-seat-available={view.available}
          >
            <span className={c.seatProvider}>{view.provider}</span>
            <span className={c.seatLine}>{view.line}</span>
            {view.note ? <span className={c.seatNote}>{view.note}</span> : null}
          </li>
        );
      })}
    </ul>
  );
}
