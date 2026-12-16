/**
 * The routine workshop on the web (Home API 2.21, `rules.workshop`), for owners and admins in their own session: the
 * Templates card on Automations (use one, change or remove a household one, undo), and on an automation's page the
 * check of what it would do now, Make a template, who each run's messages reached, and the runs it skipped with why.
 * The Home box does the work through the `useHomeTemplate*` and `useHomeRule*` hooks; this file only draws what they
 * give, in their words. The forms of making and using a template are in `HomeWorkshopForms.tsx`.
 */

import { fillWords, homeWorkshopWords } from '@whombat/client/home-box-app';
import {
  type HomeWorkshopTemplateRow,
  useHomeRuleDeliveries,
  useHomeRuleDryRun,
  useHomeRuleSkipped,
  useHomeTemplateRemove,
  useHomeWorkshopTemplates,
} from '@whombat/client/home-box-app/react';
import {
  BellRing,
  Check,
  ChevronDown,
  FlaskConical,
  LayoutTemplate,
  SkipForward,
  TriangleAlert,
  Undo2,
} from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import c from './HomeControls.module.css';
import x from './HomeRules.module.css';
import styles from './HomeSection.module.css';
import s from './HomeWorkshop.module.css';
import { TemplateMaker, TemplateUse } from './HomeWorkshopForms';
import {
  DryRunBody,
  Recipients,
  Spinning,
  useWorkshopHere,
  type WorkshopHere,
  WorkshopPanel,
} from './HomeWorkshopParts';

export { useWorkshopHere, type WorkshopHere } from './HomeWorkshopParts';

/** An automation's body, as its page reads it. */
type RuleBody = Parameters<typeof useHomeRuleDryRun>[2];

/* Templates on Automations --------------------------------------------------------------------------------------- */

/**
 * Templates, at the end of the Automations tab for owners and admins, and after it what `helpers` brings (the helpers
 * and event permissions, drawn by their own component).
 */
export function HomeWorkshopArea({ helpers }: { helpers?: ReactNode }) {
  const at = useWorkshopHere();
  if (!at) return null;
  return (
    <>
      <TemplatesCard key={at.box} at={at} />
      {helpers}
    </>
  );
}

/** Where the way in at the top of the tab lands: the Templates card, the first of the workshop's cards. */
const WORKSHOP_ANCHOR = 'home-workshop';

/**
 * Templates and helpers, beside New automation. With many automations those cards are far down the tab, so this takes
 * owners and admins straight there and gives the keyboard to the Templates card. Nothing when the cards aren't shown.
 */
export function HomeWorkshopJump() {
  const at = useWorkshopHere();
  if (!at) return null;
  const w = homeWorkshopWords(at.context.locale);
  return (
    <a
      href={`#${WORKSHOP_ANCHOR}`}
      className={cx(styles.btn, styles.ghost, s.jump)}
      data-home-workshop-jump=""
      onClick={(e) => {
        const to = document.getElementById(WORKSHOP_ANCHOR);
        if (!to) return;
        e.preventDefault();
        const still = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;
        to.scrollIntoView?.({ block: 'start', behavior: still ? 'auto' : 'smooth' });
        to.focus({ preventScroll: true });
      }}
    >
      <Icon icon={LayoutTemplate} size={16} />
      {w.templates.jump}
    </a>
  );
}

function TemplatesCard({ at }: { at: WorkshopHere }) {
  const { r, context } = at;
  const q = useHomeWorkshopTemplates(r.app);
  const remove = useHomeTemplateRemove(r.app, context);
  const [open, setOpen] = useState<{ kind: 'use' | 'edit'; template: string } | null>(null);
  const [asking, setAsking] = useState<HomeWorkshopTemplateRow | null>(null);
  const w = remove.words;
  const rows = q.data ?? [];
  return (
    <section
      id={WORKSHOP_ANCHOR}
      tabIndex={-1}
      aria-labelledby={`${WORKSHOP_ANCHOR}-title`}
      className={cx(styles.card, s.anchor)}
      data-home-workshop-templates=""
    >
      <div className={styles.ch}>
        <span className={styles.ic} aria-hidden="true">
          <Icon icon={LayoutTemplate} size={18} />
        </span>
        <div className={styles.chText}>
          <h3 id={`${WORKSHOP_ANCHOR}-title`}>{w.templates.title}</h3>
          <small>{w.templates.sub}</small>
        </div>
      </div>
      {q.isError ? (
        <div className={styles.notice}>
          <span role="alert">{w.templates.loadError}</span>
          <button type="button" className={cx(styles.btn, styles.small)} onClick={() => void q.refetch()}>
            {w.common.retry}
          </button>
        </div>
      ) : q.isPending ? (
        <Spinning text={w.common.loading} />
      ) : rows.length === 0 ? (
        <div className={styles.notice}>
          <span>{w.templates.none}</span>
        </div>
      ) : (
        <ul className={s.rows}>
          {rows.map((row) => (
            <li key={row.template} className={s.row} data-home-workshop-template={row.template}>
              <div className={s.rowMain}>
                <div className={styles.tx}>
                  <b>{row.name}</b>
                  <small>{row.about}</small>
                  <span className={s.meta}>
                    <span className={cx(styles.chip, styles.chipPlain)}>
                      {row.origin === 'built_in' ? w.templates.builtIn : w.templates.household}
                    </span>
                    <span>
                      {row.params.length
                        ? `${w.templates.choices(row.params.length)}: ${row.params.map((p) => p.name).join(', ')}`
                        : w.templates.noChoices}
                    </span>
                  </span>
                </div>
                <div className={s.rowActs}>
                  <button
                    type="button"
                    className={cx(styles.btn, styles.small, x.pri)}
                    aria-label={fill(w.templates.useLabel, row.name)}
                    aria-expanded={open?.kind === 'use' && open.template === row.template}
                    onClick={() => setOpen({ kind: 'use', template: row.template })}
                    data-home-workshop-use-open=""
                  >
                    {w.templates.use}
                  </button>
                  {row.origin === 'household' ? (
                    <>
                      <button
                        type="button"
                        className={cx(styles.btn, styles.small)}
                        aria-label={fill(w.templates.editLabel, row.name)}
                        aria-expanded={open?.kind === 'edit' && open.template === row.template}
                        onClick={() => setOpen({ kind: 'edit', template: row.template })}
                        data-home-workshop-edit-open=""
                      >
                        {w.templates.edit}
                      </button>
                      <button
                        type="button"
                        className={cx(styles.btn, styles.small, styles.ghost)}
                        aria-label={fill(w.templates.removeLabel, row.name)}
                        disabled={remove.busy}
                        onClick={() => setAsking(row)}
                        data-home-workshop-remove=""
                      >
                        {w.templates.remove}
                      </button>
                    </>
                  ) : null}
                </div>
              </div>
              {open?.template === row.template ? (
                open.kind === 'use' ? (
                  <TemplateUse
                    key={`use:${row.template}`}
                    app={r.app}
                    template={row.template}
                    context={context}
                    base={r.base}
                    onClose={() => setOpen(null)}
                  />
                ) : (
                  <TemplateMaker
                    key={`edit:${row.template}`}
                    app={r.app}
                    source={{ kind: 'template', template: row.template }}
                    context={context}
                    onClose={() => setOpen(null)}
                  />
                )
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {remove.line || remove.error ? (
        <div className={s.receipt} data-home-workshop-removed={remove.phase}>
          <p role={remove.error ? 'alert' : 'status'} className={s.receiptText}>
            {remove.error ? <Icon icon={TriangleAlert} size={15} /> : <Icon icon={Check} size={15} />}
            <span>
              {remove.error ?? remove.line}
              {remove.undoLine && !remove.error ? <small> {remove.undoLine}</small> : null}
            </span>
          </p>
          <span className={s.acts}>
            {remove.canUndo ? (
              <button
                type="button"
                className={cx(styles.btn, styles.small)}
                onClick={() => void remove.undo()}
                disabled={remove.busy}
                aria-busy={remove.busy || undefined}
                data-home-workshop-remove-undo=""
              >
                {remove.busy ? <i className={c.spin} aria-hidden="true" /> : <Icon icon={Undo2} size={15} />}
                {w.common.undo}
              </button>
            ) : null}
            <button
              type="button"
              className={cx(styles.btn, styles.small, styles.ghost)}
              onClick={remove.dismiss}
              disabled={remove.busy}
            >
              {w.common.close}
            </button>
          </span>
        </div>
      ) : null}
      <Modal open={asking !== null} onOpenChange={(o) => !o && setAsking(null)}>
        <ModalTitle className={x.askTitle}>{fill(w.templates.removeAsk, asking?.name ?? '')}</ModalTitle>
        <p className={s.askNote}>{w.templates.removeNote}</p>
        <div className={x.askActs}>
          <button
            type="button"
            className={cx(styles.btn, x.dangerConfirm)}
            onClick={() => {
              const row = asking;
              setAsking(null);
              if (row) {
                if (open?.template === row.template) setOpen(null);
                void remove.remove(row);
              }
            }}
            data-home-workshop-remove-yes=""
          >
            {w.templates.removeYes}
          </button>
          <button type="button" className={styles.btn} onClick={() => setAsking(null)}>
            {w.common.cancel}
          </button>
        </div>
      </Modal>
    </section>
  );
}

const fill = (text: string, name: string) => fillWords(text, { name });

/* On an automation's page ---------------------------------------------------------------------------------------- */

/**
 * Check what it would do and Make a template, beside Copy to another room on an automation's page. Only one panel is
 * open at a time; a template is made only from an automation of steps.
 */
export function RuleWorkshop({
  at,
  rule,
  name,
  says,
  body,
}: {
  at: WorkshopHere;
  rule: string;
  name: string;
  says: string;
  body: RuleBody | null;
}) {
  const [open, setOpen] = useState<'dry' | 'make' | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const dryButton = useRef<HTMLButtonElement>(null);
  const makeButton = useRef<HTMLButtonElement>(null);
  const was = useRef(open);
  useEffect(() => {
    if (was.current && !open) trigger.current?.focus();
    was.current = open;
  }, [open]);
  const w = homeWorkshopWords(at.context.locale);
  const steps = body?.kind === 'steps' ? body : null;
  return (
    <div className={s.ruleTools} data-home-workshop-rule={open ?? 'closed'}>
      {open ? null : (
        <span className={s.acts}>
          <button
            ref={dryButton}
            type="button"
            className={cx(styles.btn, styles.small, styles.ghost, x.edit)}
            aria-expanded={false}
            onClick={() => {
              trigger.current = dryButton.current;
              setOpen('dry');
            }}
            data-home-workshop-dry-open=""
          >
            <Icon icon={FlaskConical} size={15} />
            {w.dryRun.open}
          </button>
          {steps ? (
            <button
              ref={makeButton}
              type="button"
              className={cx(styles.btn, styles.small, styles.ghost, x.edit)}
              aria-expanded={false}
              onClick={() => {
                trigger.current = makeButton.current;
                setOpen('make');
              }}
              data-home-workshop-make-open=""
            >
              <Icon icon={LayoutTemplate} size={15} />
              {w.make.open}
            </button>
          ) : null}
        </span>
      )}
      {open === 'dry' ? (
        <RuleDryRun at={at} rule={rule} body={body} onClose={() => setOpen(null)} />
      ) : open === 'make' && steps ? (
        <TemplateMaker
          app={at.r.app}
          source={{ kind: 'rule', name, says, body: steps }}
          context={at.context}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </div>
  );
}

function RuleDryRun({
  at,
  rule,
  body,
  onClose,
}: {
  at: WorkshopHere;
  rule: string;
  body: RuleBody | null;
  onClose: () => void;
}) {
  const dry = useHomeRuleDryRun(at.r.app, rule, body, at.context);
  const w = dry.words;
  const check = dry.check;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the check runs once, when the panel opens.
  useEffect(() => {
    void check('do');
  }, []);
  const close = () => {
    dry.close();
    onClose();
  };
  return (
    <WorkshopPanel
      icon={FlaskConical}
      title={w.dryRun.title}
      busy={false}
      error={dry.error}
      closeLabel={w.common.close}
      onClose={close}
      data="dry"
    >
      <div className={s.body}>
        {dry.hasUntil ? (
          <fieldset className={cx(s.group, s.parts)}>
            <legend className={x.srOnly}>{w.dryRun.parts}</legend>
            {(['do', 'until'] as const).map((part) => (
              <button
                key={part}
                type="button"
                className={cx(styles.btn, styles.small, dry.part === part && s.partOn)}
                aria-pressed={dry.part === part}
                disabled={dry.busy}
                onClick={() => void dry.check(part)}
                data-home-workshop-dry-part={part}
              >
                {part === 'do' ? w.dryRun.start : w.dryRun.stop}
              </button>
            ))}
          </fieldset>
        ) : null}
        {dry.busy && !dry.view ? <Spinning text={w.common.loading} /> : null}
        {dry.view ? <DryRunBody view={dry.view} words={w} /> : null}
        <div className={s.acts}>
          <button
            type="button"
            className={styles.btn}
            onClick={() => void dry.check(dry.part)}
            disabled={dry.busy}
            aria-busy={dry.busy || undefined}
            data-home-workshop-dry-again=""
          >
            {dry.busy ? <i className={c.spin} aria-hidden="true" /> : null}
            {w.dryRun.again}
          </button>
          <button type="button" className={cx(styles.btn, styles.ghost)} onClick={close}>
            {w.common.close}
          </button>
        </div>
      </div>
    </WorkshopPanel>
  );
}

/* After a run ---------------------------------------------------------------------------------------------------- */

/** Who got a run's messages, under that run's line; read from the Home box when the person opens it. */
export function RunDeliveries({
  at,
  rule,
  run,
  time,
}: {
  at: WorkshopHere;
  rule: string;
  run: string;
  time: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const w = homeWorkshopWords(at.context.locale);
  return (
    <div className={s.deliveries}>
      <button
        type="button"
        className={cx(styles.btn, styles.small, styles.ghost, x.ghostStart)}
        aria-expanded={open}
        aria-controls={`${id}-who`}
        aria-label={open ? undefined : fillWords(w.deliveries.openLabel, { time })}
        onClick={() => setOpen(!open)}
        data-home-workshop-deliveries-open=""
      >
        <Icon icon={ChevronDown} size={15} className={cx(s.chev, open && s.chevOpen)} />
        {open ? w.deliveries.hide : w.deliveries.open}
      </button>
      <div id={`${id}-who`} hidden={!open}>
        {open ? <Deliveries at={at} rule={rule} run={run} /> : null}
      </div>
    </div>
  );
}

function Deliveries({ at, rule, run }: { at: WorkshopHere; rule: string; run: string }) {
  const q = useHomeRuleDeliveries(at.r.app, rule, run, true, at.context);
  const w = q.words.deliveries;
  if (q.loading) return <Spinning text={q.words.common.loading} />;
  if (q.error)
    return (
      <p className={s.quietLine} role="alert">
        {q.error}{' '}
        <button type="button" className={cx(styles.btn, styles.small, styles.ghost)} onClick={q.retry}>
          {q.words.common.retry}
        </button>
      </p>
    );
  if (!q.view) return null;
  return (
    <div className={s.who} data-home-workshop-deliveries="">
      {q.view.none ? <p className={s.quietLine}>{q.view.none}</p> : null}
      {q.view.messages.map((m) => (
        <div key={m.key} className={s.message}>
          <span className={s.messageTitle}>
            <Icon icon={BellRing} size={14} />
            {m.title}
            <small>{m.to}</small>
            {m.urgent ? <span className={cx(styles.chip, styles.chipWarn)}>{w.urgent}</span> : null}
          </span>
          <Recipients list={m.recipients} />
        </div>
      ))}
    </div>
  );
}

/** The runs an automation skipped lately, and why: a card beside its runs. */
export function RuleSkipped({ at, rule, body }: { at: WorkshopHere; rule: string; body: RuleBody | null }) {
  const q = useHomeRuleSkipped(at.r.app, rule, body, true, at.context);
  const w = q.words.skipped;
  return (
    <section className={styles.card} data-home-workshop-skipped="">
      <div className={styles.ch}>
        <span className={styles.ic} aria-hidden="true">
          <Icon icon={SkipForward} size={18} />
        </span>
        <div className={styles.chText}>
          <h3>{w.title}</h3>
          <small>{w.sub}</small>
        </div>
      </div>
      {q.loading ? (
        <Spinning text={q.words.common.loading} />
      ) : q.error ? (
        <div className={styles.notice}>
          <span role="alert">{q.error}</span>
          <button type="button" className={cx(styles.btn, styles.small)} onClick={q.retry}>
            {q.words.common.retry}
          </button>
        </div>
      ) : q.rows.length === 0 ? (
        <div className={styles.notice}>
          <span>{w.none}</span>
        </div>
      ) : (
        <ul className={s.skips}>
          {q.rows.map((row) => (
            <li key={row.key} className={x.run} data-home-workshop-skip="">
              <span className={x.runTime}>{row.time}</span>
              <div>
                <div className={s.skipLine}>
                  <b>{row.part}</b>
                  <span>{row.text}</span>
                </div>
                {row.by ? <div className={x.sent}>{row.by}</div> : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {q.more || q.loadingMore ? (
        <div className={cx(styles.tfoot, x.foot)}>
          <button
            type="button"
            className={cx(styles.btn, styles.small, styles.ghost, x.ghostStart)}
            onClick={q.showMore}
            disabled={q.loadingMore}
            aria-busy={q.loadingMore || undefined}
            data-home-workshop-skipped-more=""
          >
            {q.loadingMore ? <i className={c.spin} aria-hidden="true" /> : null}
            {w.more}
          </button>
          <span />
        </div>
      ) : null}
    </section>
  );
}
