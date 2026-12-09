/**
 * The Home box's own Link as its owner switches it on the web (docs/decisions/home.md): in the Home box's Settings and
 * right after claiming it in Add a box. Its state as the Home box says it, and the code that adds it to the owner's
 * Whombat account while its Link waits for that, with the account's Link page to add it there.
 */
import {
  type HomeAppApi,
  type homeBoxAppWords,
  homeOwnLinkView,
  ownLinkAccountLines,
} from '@whombat/client/home-box-app';
import { useHomeOwnLink, useHomeOwnLinkSet } from '@whombat/client/home-box-app/react';
import { accountSiteUrl, linkPagePath } from '@whombat/client/managed';
import { ArrowUpRight } from 'lucide-react';
import { useEffect, useId } from 'react';
import { ButtonLink } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import hb from '../homeBox/HomeBox.module.css';
import s from './HomePeoplePage.module.css';
import type { HomeBoxHub } from './hub';

/** How often the page asks the Home box again while its code waits to be added in the account's other tab. */
const PENDING_ASK_MS = 5_000;

/**
 * The Home box's own Link as its owner reads and switches it, wherever they do (Settings, the offer right after
 * claiming it): this browser keeps what the Home box says of it, so it opens the next session straight at its own
 * address, and while the Link waits to be added to the owner's Whombat account the Home box is asked again until it no
 * longer does. `enabled`: read it now. `carried`: one of the person's Whombats links it.
 */
export function useOwnLinkSwitch(input: {
  app: HomeAppApi;
  hub: HomeBoxHub;
  box: string;
  carried: boolean;
  enabled?: boolean;
}) {
  const { tag } = useWebI18n();
  const { app, hub, box } = input;
  const read = useHomeOwnLink(app, input.enabled ?? true);
  const set = useHomeOwnLinkSet(app);
  const view = homeOwnLinkView(read.data, tag);
  const lines = ownLinkAccountLines(read.data, { carried: input.carried, locale: tag });
  useEffect(() => {
    if (read.data) hub.heardOwnLink(box, read.data);
  }, [hub, box, read.data]);
  // The code is added in the account's own tab: ask again until the Home box says its Link no longer waits.
  const waiting = lines.pending !== null;
  const { refetch } = read;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void refetch(), PENDING_ASK_MS);
    return () => clearInterval(timer);
  }, [waiting, refetch]);
  // While the change goes, the switch stands where it was put.
  const on = set.isPending && set.variables ? set.variables.on : view.on;
  return { read, set, view, lines, on };
}

/**
 * The code that adds the Home box to the owner's Whombat account, as its screen shows it, and the account's Link page
 * with that code to add it there (in a tab of its own, so this page sees the Link connect). The page also gets the Home
 * box's key, so the account's row of it opens these pages.
 */
export function PendingCode({
  box,
  pending,
  words,
}: {
  box: string;
  pending: { code: string; until: string };
  words: ReturnType<typeof homeBoxAppWords>;
}) {
  const p = words.standalone.phone;
  const hintId = useId();
  const href = accountSiteUrl(`${linkPagePath(pending.code)}&home=${encodeURIComponent(box)}`);
  return (
    <div className={hb.row} data-home-box-row="own-link-pending">
      <dt className={hb.rowLabel}>{p.pendingTitle}</dt>
      <dd className={hb.rowText} aria-live="polite">
        {p.pendingLine}
        <span className={s.linkCode} data-home-own-link-code="">
          {pending.code}
        </span>
        <small className={hb.rowSmall}>{pending.until}</small>
        <span className={s.linkCodeAdd}>
          <ButtonLink
            variant="primary"
            size="sm"
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            iconEnd={<Icon icon={ArrowUpRight} size={15} />}
            aria-describedby={hintId}
            data-home-own-link-add=""
          >
            {p.addToAccount}
          </ButtonLink>
          <small id={hintId} className={hb.rowSmall}>
            {words.standalone.web.pendingOpen}
          </small>
        </span>
      </dd>
    </div>
  );
}
