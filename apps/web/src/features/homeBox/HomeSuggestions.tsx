/** Private suggestions live on Routines and use the same check as the ordinary editor. */
import { Link } from '@tanstack/react-router';
import { type HomeSuggestionsCard, useHomeSuggestions } from '@whombat/client/home-box-app/react';
import { ArrowRight, ChevronDown, ChevronUp, History, Lightbulb, LockKeyhole, RefreshCw } from 'lucide-react';
import { useRef } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useHomeBoxHere } from '../homeBoxApp/context';
import { DraftOperationsCard } from './HomeOperationReview';
import s from './HomeSection.module.css';
import a from './HomeSuggestions.module.css';
import h from './Household.module.css';
import { homeRulePath } from './homeParts';
import type { HomeRulesHere } from './homeRulesContext';
import { Button, Sheet } from './householdParts';

export function HomeSuggestions({ rules }: { rules: HomeRulesHere }) {
  const card = useHomeSuggestions(useHomeBoxHere(), rules.o);
  const toggle = useRef<HTMLButtonElement>(null);
  if (!card) return null;
  const { w, expanded, busy, enabled, preview } = card;
  return (
    <section className={cx(s.card, a.panel)} aria-label={w.title} data-home-suggestions="">
      <button
        ref={toggle}
        type="button"
        className={cx(s.lr, s.click, a.toggle)}
        aria-expanded={expanded}
        onClick={card.toggle}
      >
        <span className={s.ic}>
          <Icon icon={Lightbulb} size={18} />
        </span>
        <span className={s.tx}>
          <b>{w.title}</b>
          <small>{card.lead}</small>
        </span>
        <Icon icon={expanded ? ChevronUp : ChevronDown} size={18} />
      </button>
      {expanded ? (
        <>
          <div className={a.intro}>
            {enabled === false ? (
              <div className={a.privacy}>
                <Icon icon={LockKeyhole} size={16} />
                <span>{w.privacy}</span>
              </div>
            ) : null}
            {enabled !== undefined ? <p>{w.control}</p> : null}
            <div className={a.actions}>
              {enabled !== undefined ? (
                <Button primary={!enabled} disabled={busy} onClick={card.setEnabled}>
                  {enabled ? w.disable : w.enable}
                </Button>
              ) : null}
              {enabled || card.error ? (
                <Button icon={RefreshCw} disabled={busy} onClick={card.refresh}>
                  {card.refreshLabel}
                </Button>
              ) : null}
            </div>
            <div role="status" className={a.status}>
              {card.error ? <span className={a.warn}>{card.error}</span> : null}
              {card.notice ? <span>{card.notice}</span> : null}
              {card.saved ? (
                <Link to={homeRulePath(rules.base, card.saved) as never} className={h.button}>
                  {w.open}
                  <Icon icon={ArrowRight} size={16} />
                </Link>
              ) : null}
              {enabled && !card.rows.length && !card.notice && !card.partial ? <span>{w.none}</span> : null}
              {card.partial ? <span className={a.warn}>{w.partial}</span> : null}
            </div>
          </div>
          {card.rows.map((row) => (
            <Suggestion key={row.id} card={card} row={row} base={rules.base} />
          ))}
        </>
      ) : null}
      {preview ? (
        <Sheet
          open
          title={preview.draft.name}
          onClose={card.cancel}
          data="suggested-routine"
          returnTo={busy ? toggle : undefined}
          actions={
            <>
              <Button disabled={busy} onClick={card.cancel}>
                {w.cancel}
              </Button>
              {card.save ? (
                <Button primary disabled={busy} onClick={card.save}>
                  {busy ? w.saving : w.save}
                </Button>
              ) : null}
            </>
          }
        >
          <div className={a.review}>
            <p>{preview.draft.says}</p>
            <DraftOperationsCard r={rules} state={preview.review} again={() => card.review(preview.id)} />
            {card.save ? <p>{w.confirm}</p> : null}
          </div>
        </Sheet>
      ) : null}
    </section>
  );
}

function Suggestion({
  row,
  card,
  base,
}: {
  row: HomeSuggestionsCard['rows'][number];
  card: HomeSuggestionsCard;
  base: string;
}) {
  const { w, busy } = card;
  const { replay } = row;
  return (
    <article className={a.item}>
      <div>
        <div className={a.meta}>
          {row.kind} · {row.evidence}
        </div>
        <h3>{row.title}</h3>
        <p>{row.explanation}</p>
        <p className={a.change}>{row.change}</p>
      </div>
      {replay ? (
        <div className={a.replay}>
          <h4>
            <Icon icon={History} size={16} />
            {replay.title}
          </h4>
          <p>{replay.result}</p>
          {replay.caution ? <p className={a.warn}>{replay.caution}</p> : null}
        </div>
      ) : null}
      <div className={a.actions}>
        {row.canDraft ? (
          <Button
            primary
            label={`${w.review} · ${row.title}`}
            disabled={busy}
            onClick={() => card.review(row.id)}
          >
            {w.review}
          </Button>
        ) : null}
        {row.rule ? (
          <Link
            className={h.button}
            to={homeRulePath(base, row.rule) as never}
            aria-label={`${w.open} · ${row.title}`}
          >
            {w.open}
            <Icon icon={ArrowRight} size={16} />
          </Link>
        ) : null}
        <Button label={`${w.dismiss} · ${row.title}`} disabled={busy} onClick={() => card.dismiss(row.id)}>
          {w.dismiss}
        </Button>
      </div>
    </article>
  );
}
