/**
 * What channel review and local push setup share on the web (Home API 2.25): why a part shows nothing, where its
 * summary was read with Read again, a list's foot, the owner's preview with Confirm and Cancel, and what a change came
 * to. A preview's token never reaches the page: the hooks hold it, and the page only offers Confirm while it holds.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type HomeChannelsWords,
  type HomeSetupAccess,
  type HomeSetupCall,
  homeAppErrorText,
  homeSetupNoneText,
  homeSetupReadOnlyText,
} from '@whombat/client/home-box-app';
import { type HomeSetupFlow, type HomeSetupPages, useHomeSetup } from '@whombat/client/home-box-app/react';
import { History, RefreshCw, TriangleAlert } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import type { HomeBoxHere } from './context';
import x from './HomeChannelRows.module.css';
import c from './HomeChannelSetup.module.css';
import m from './HomeMigrate.module.css';
import { Chip } from './HomeMigrateBits';

/** What every part of the page is given. */
export interface SetupCtx {
  here: HomeBoxHere;
  o: HomeViewOptions;
  cw: HomeChannelsWords;
}

/** The route of the session open now; null while it isn't. */
function routeOf(here: HomeBoxHere) {
  return here.state.phase === 'open' ? here.state.route : null;
}

/** One call's summary, asked only of the owner connected at home or on the box's own Link. */
export function useSetupHere<C extends HomeSetupCall>(here: HomeBoxHere, call: C) {
  return useHomeSetup(here.app, call, {
    version: here.version,
    role: here.role,
    route: routeOf(here),
    connected: here.state.phase === 'open',
  });
}

type Setup = ReturnType<typeof useHomeSetup>;
export type Shown<S> = Extract<HomeSetupAccess<S>, { view: 'shown' }>;

/** What a part shows while it has no summary to show: why, reading, or a failure with Try again. */
export function SetupGate({ ctx, setup, name }: { ctx: SetupCtx; setup: Setup; name: string }) {
  const { o, cw } = ctx;
  const { t } = useWebI18n();
  const { access } = setup;
  if (access.view === 'shown') return null;
  if (setup.error)
    return (
      <section className={m.card} data-home-setup={name} data-home-setup-access="failed">
        <div className={cx(m.lr, m.first)}>
          <span className={cx(m.tx, x.problem)} role="alert">
            {homeAppErrorText(setup.error, o)}
          </span>
          <button type="button" className={cx(m.btn, m.sm)} onClick={setup.readAgain}>
            {t('common.tryAgain')}
          </button>
        </div>
      </section>
    );
  if (setup.loading)
    return (
      <section className={m.card} data-home-setup={name} data-home-setup-access="loading">
        <div className={cx(m.lr, m.first)}>
          <Chip tone="plain">
            <span aria-hidden="true" className={m.spin} />
            {cw.access.loading}
          </Chip>
        </div>
      </section>
    );
  const why = access.view === 'older' ? 'older' : access.why;
  return (
    <section className={m.card} data-home-setup={name} data-home-setup-access={why}>
      <div className={cx(m.lr, m.first)}>
        <span className={m.tx} role="status">
          {homeSetupNoneText(access, o)}
        </span>
        {access.view === 'unavailable' && setup.mayAsk ? (
          <button type="button" className={cx(m.btn, m.sm)} onClick={setup.readAgain}>
            {cw.access.readAgain}
          </button>
        ) : null}
      </div>
    </section>
  );
}

/** Where the summary was read, whether the owner may choose now, and Read again. */
export function AccessNote({
  ctx,
  access,
  setup,
  line,
}: {
  ctx: SetupCtx;
  access: Shown<{ checked: string; revision: number }>;
  setup: Setup;
  line: string;
}) {
  const { o, cw } = ctx;
  const readOnly = homeSetupReadOnlyText(access, o);
  return (
    <div className={cx(m.rnote, c.accessNote, access.readOnly ? m.warn : undefined)}>
      <Icon icon={History} size={15} />
      <span className={c.access}>
        {readOnly ? (
          <span role="status" data-home-setup-readonly={access.readOnly ?? ''}>
            {readOnly}
          </span>
        ) : null}
        <span>{line}</span>
      </span>
      {setup.mayAsk ? (
        <button
          type="button"
          className={cx(m.btn, m.sm, c.again)}
          onClick={setup.readAgain}
          disabled={setup.reading}
          aria-busy={setup.reading || undefined}
          data-home-setup-read-again=""
        >
          <Icon icon={RefreshCw} size={14} />
          {cw.access.readAgain}
        </button>
      ) : null}
    </div>
  );
}

/** What a list says when its call changed while it was read and it started over. */
export function Restarted({ pages, cw }: { pages: HomeSetupPages<unknown>; cw: HomeChannelsWords }) {
  if (!pages.restarted) return null;
  return (
    <p className={cx(m.rnote, c.inset)} role="status" data-home-setup-restarted="">
      <Icon icon={RefreshCw} size={15} />
      <span>{cw.access.listChanged}</span>
    </p>
  );
}

/** A list's foot: reading, a failure with Try again, nothing to show, or Show more. */
export function ListFoot({
  ctx,
  pages,
  empty,
}: {
  ctx: SetupCtx;
  pages: HomeSetupPages<unknown>;
  empty: string;
}) {
  const { o, cw } = ctx;
  const { t } = useWebI18n();
  if (pages.loading)
    return (
      <div className={m.lr}>
        <Chip tone="plain">
          <span aria-hidden="true" className={m.spin} />
          {t('common.loading')}
        </Chip>
      </div>
    );
  return (
    <>
      {pages.error ? (
        <div className={m.lr}>
          <span className={cx(m.tx, x.problem)} role="alert">
            {homeAppErrorText(pages.error, o)}
          </span>
          <button type="button" className={cx(m.btn, m.sm)} onClick={pages.refetch}>
            {t('common.tryAgain')}
          </button>
        </div>
      ) : null}
      {!pages.error && pages.items.length === 0 ? (
        <div className={m.lr} data-home-setup-empty="">
          <span className={m.tx}>
            <small>{pages.read ? empty : cw.access.offlineEmpty}</small>
          </span>
        </div>
      ) : null}
      {pages.hasMore ? (
        <div className={x.more}>
          <button
            type="button"
            className={cx(m.btn, m.sm)}
            disabled={pages.readingMore}
            aria-busy={pages.readingMore || undefined}
            onClick={pages.more}
            data-home-setup-more=""
          >
            {cw.access.more}
          </button>
        </div>
      ) : null}
    </>
  );
}

/**
 * The owner's preview of one change: what it touches (children), until when it holds, and Confirm and Cancel. Confirm
 * shows only while the token holds and the owner may choose; a lapsed preview says to preview again.
 */
export function PreviewPanel({
  ctx,
  flow,
  title,
  mayConfirm,
  expires,
  onConfirm,
  onCancel,
  className,
  children,
  name,
}: {
  ctx: SetupCtx;
  flow: HomeSetupFlow<HomeSetupCall>;
  title: string;
  mayConfirm: boolean;
  expires: string | null;
  onConfirm: () => void;
  onCancel: () => void;
  className?: string;
  children: ReactNode;
  name: string;
}) {
  const { cw } = ctx;
  const id = useId();
  const head = useRef<HTMLHeadingElement>(null);
  const shown = flow.status === 'preview';
  // A new preview takes the focus, so a keyboard or screen reader lands on what changes.
  useEffect(() => {
    if (shown) head.current?.focus();
  }, [shown]);
  const lapsed = flow.status === 'preview' ? flow.lapsed : null;
  const confirming = flow.status === 'confirming';
  return (
    <section
      className={cx(c.preview, className)}
      aria-labelledby={`${id}-title`}
      data-home-setup-preview={name}
      data-home-setup-preview-state={lapsed ?? (confirming ? 'confirming' : 'held')}
    >
      <div className={c.previewHead}>
        <h4 id={`${id}-title`} ref={head} tabIndex={-1}>
          {title}
        </h4>
        <p className={c.small}>{cw.preview.lead}</p>
      </div>
      {children}
      {lapsed ? (
        <p className={cx(m.rnote, m.warn)} role="status" data-home-setup-lapsed={lapsed}>
          <Icon icon={TriangleAlert} size={15} />
          <span>{lapsed === 'expired' ? cw.preview.expired : cw.preview.moved}</span>
        </p>
      ) : expires ? (
        <p className={c.small}>{expires}</p>
      ) : null}
      <div className={c.acts}>
        {mayConfirm || confirming ? (
          <button
            type="button"
            className={cx(m.btn, m.pri)}
            onClick={onConfirm}
            disabled={confirming}
            aria-busy={confirming || undefined}
            data-home-setup-confirm=""
          >
            {cw.preview.confirm}
          </button>
        ) : null}
        <button
          type="button"
          className={cx(m.btn, m.ghost)}
          onClick={onCancel}
          disabled={confirming}
          data-home-setup-cancel=""
        >
          {cw.preview.cancel}
        </button>
      </div>
    </section>
  );
}

/** While a preview is asked for. */
export function Previewing({ ctx, className }: { ctx: SetupCtx; className?: string }) {
  return (
    <div className={cx(c.preview, className)} data-home-setup-previewing="">
      <Chip tone="plain">
        <span aria-hidden="true" className={m.spin} />
        {ctx.cw.preview.checking}
      </Chip>
    </div>
  );
}

/**
 * What a change came to, once it isn't a preview: saved, refused, lost with Try again (the same request, once more),
 * unknown after a lost token ran out, or failed.
 */
export function ChangeNote({
  ctx,
  flow,
  saved,
  refused,
  onRetry,
  className,
}: {
  ctx: SetupCtx;
  flow: HomeSetupFlow<HomeSetupCall>;
  saved: string | null;
  refused: string | null;
  onRetry: () => void;
  className?: string;
}) {
  const { o, cw } = ctx;
  switch (flow.status) {
    case 'saved':
      return (
        <p
          className={cx(m.rnote, className)}
          role="status"
          data-home-setup-saved={flow.saved.again ? 'again' : 'saved'}
        >
          <span>{saved}</span>
        </p>
      );
    case 'lost':
      return (
        <p className={cx(m.rnote, m.warn, className)} role="alert" data-home-setup-lost="">
          <Icon icon={TriangleAlert} size={15} />
          <span className={c.grow}>{cw.outcome.lost}</span>
          <button type="button" className={cx(m.btn, m.sm)} onClick={onRetry} data-home-setup-try-again="">
            {cw.outcome.tryAgain}
          </button>
        </p>
      );
    case 'unknown':
      return (
        <p className={cx(m.rnote, m.warn, className)} role="alert" data-home-setup-unknown="">
          <Icon icon={TriangleAlert} size={15} />
          <span>{cw.outcome.unknown}</span>
        </p>
      );
    case 'refused':
      return (
        <p className={cx(m.rnote, m.warn, className)} role="alert" data-home-setup-refused={flow.why}>
          <Icon icon={TriangleAlert} size={15} />
          <span>{refused}</span>
        </p>
      );
    case 'failed':
      return (
        <p className={cx(m.rnote, m.warn, className)} role="alert" data-home-setup-failed={flow.at}>
          <Icon icon={TriangleAlert} size={15} />
          <span>{flow.at === 'confirm' ? cw.outcome.failed : homeAppErrorText(flow.error, o)}</span>
        </p>
      );
    default:
      return null;
  }
}
