/**
 * Clearing the Home Assistant import (Home API 2.23, the owner's alone), opened from Settings: the preview the Home box
 * gives as the page opens, what goes for everyone and what stays, an explicit tick, then the destructive button. A
 * refusal says what to do first; a changed import shows the new numbers to confirm again. Restart onboarding from
 * scratch stays the harmless way back into the move.
 */
import { useNavigate } from '@tanstack/react-router';
import { homeClearImportView, homeMigrateProblemText, homeMoveInWords } from '@whombat/client/home-box-app';
import { useHomeClearImport } from '@whombat/client/home-box-app/react';
import { Check } from 'lucide-react';
import { useEffect, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import c from './HomeClearImport.module.css';
import m from './HomeMigrate.module.css';
import { type Ctx, Frame, HaMark } from './HomeMigrateBits';
import x from './HomeMoveIn.module.css';

export function ClearImport({ ctx, done }: { ctx: Ctx; done: () => void }) {
  const toast = useToast();
  const navigate = useNavigate();
  const cancel = () => void navigate({ to: `${ctx.here.base}/settings` as never, replace: true });
  const words = homeMoveInWords(ctx.o.locale).clear;
  const flow = useHomeClearImport(ctx.here.app, () => {
    toast.show(words.done);
    done();
  });
  const [sure, setSure] = useState(false);
  // Every new preview (the numbers changed) needs a new yes.
  useEffect(() => {
    if (flow.result) setSure(false);
  }, [flow.result]);
  const view = flow.result ? homeClearImportView(flow.result, flow.stale, ctx.o) : null;
  const state = flow.result ? (flow.stale ? 'stale' : flow.result.state) : flow.error ? 'error' : 'checking';
  return (
    <Frame>
      <div data-home-clear-import={state}>
        <p className={m.kick}>
          <HaMark size={14} />
          {ctx.w.kick}
        </p>
        <h1 className={m.title}>{words.title}</h1>
        <p className={m.lead}>{words.body}</p>
        <div className={m.body}>
          {!view && !flow.error ? (
            <p className={m.sub} role="status">
              {words.checking}
            </p>
          ) : null}
          {view && (view.lines.length || view.canClear) ? (
            <section className={cx(m.card, m.notice)} data-home-clear-import-counts="">
              <strong>{words.removes}</strong>
              <ul className={c.list}>
                {view.lines.map((l) => (
                  <li key={l.key}>{l.text}</li>
                ))}
              </ul>
              <p className={m.sub}>{words.also}</p>
            </section>
          ) : null}
          {view?.kind === 'preview' ? <p className={m.sub}>{words.keeps}</p> : null}
          {view?.note ? (
            <section
              className={cx(m.card, m.notice)}
              role={view.kind === 'empty' ? 'status' : 'alert'}
              data-home-clear-import-note=""
            >
              {view.note}
            </section>
          ) : null}
          {flow.error ? (
            <p className={c.problem} role="alert" data-home-clear-import-problem="">
              {homeMigrateProblemText(flow.error, ctx.o)}
            </p>
          ) : null}
          {view?.canClear ? (
            <section className={cx(m.card, c.sure)}>
              <label className={cx(x.pick, sure && x.pickOn)}>
                <input
                  type="checkbox"
                  checked={sure}
                  disabled={flow.clearing}
                  onChange={() => setSure(!sure)}
                  data-home-clear-import-sure=""
                />
                <span className={x.mark} aria-hidden="true">
                  {sure ? <Icon icon={Check} size={13} /> : null}
                </span>
                <span className={m.tx}>{words.understand}</span>
              </label>
            </section>
          ) : null}
          <div className={m.acts}>
            <button
              type="button"
              className={cx(m.btn, m.lg)}
              disabled={flow.clearing}
              onClick={cancel}
              data-home-clear-import-cancel=""
            >
              {words.cancel}
            </button>
            {(!view && flow.error) || view?.kind === 'blocked' ? (
              <button
                type="button"
                className={cx(m.btn, m.lg)}
                disabled={flow.looking}
                onClick={flow.again}
                data-home-clear-import-retry=""
              >
                {words.retry}
              </button>
            ) : null}
            {view?.canClear ? (
              <button
                type="button"
                className={cx(m.btn, m.lg, c.danger)}
                disabled={!sure || flow.clearing}
                aria-busy={flow.clearing || undefined}
                onClick={flow.clear}
                data-home-clear-import-submit=""
              >
                {words.submit}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </Frame>
  );
}
