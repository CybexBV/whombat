/**
 * Lighting routines on the web (Home API 2.32, `rules.lighting`; docs/contracts/home-lighting.md): on an automation's
 * page, what Home reads in a light on movement or a button scene, each thing that doesn't work now with what it means,
 * the equipment that would work instead, and a repair that is checked, reviewed step by step and saved only when the
 * person presses Save; another routine to compare it with. On the switch-over page, what Bring in did with Home
 * Assistant's lights on movement. Owners and admins only; nothing here sends anything to a device.
 *
 * The Home box does the work through `useHomeLightingRepair`, `useHomeLightingCompare` and `useHomeLightingImports`;
 * this file only draws it, in their words. The design references have no screen of their own for it, so it is drawn in
 * the automation pages' cards, rows, notes and buttons (docs/design-handoff/home-automations).
 */

import { useNavigate } from '@tanstack/react-router';
import {
  fillWords,
  type HomeAppApi,
  type HomeLightingNames,
  type HomeOperationNames,
  type HomeRole,
  homeLightingFailureText,
  homeLightingFields,
  homeLightingGapsView,
  homeLightingImportsView,
  homeLightingNames,
  homeLightingNoticeText,
  homeLightingRepairView,
  homeLightingRoutineView,
  homeLightingSavedText,
  homeLightingShown,
  homeLightingUnnamed,
  homeLightingWords,
  homeOperationWords,
  NO_LIGHTING_NAMES,
  NO_OPERATION_NAMES,
} from '@whombat/client/home-box-app';
import {
  type HomeLightingRepair,
  useHomeLedgerOriginal,
  useHomeLightingCompare,
  useHomeLightingImports,
  useHomeLightingRepair,
  useHomeScenes,
} from '@whombat/client/home-box-app/react';
import {
  ArrowLeftRight,
  ArrowRight,
  Check,
  ChevronRight,
  Info,
  Lightbulb,
  RefreshCw,
  TriangleAlert,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import c from './HomeControls.module.css';
import l from './HomeLightingRepair.module.css';
import { OperationReviewBody, useOperationNames } from './HomeOperationReview';
import x from './HomeRules.module.css';
import styles from './HomeSection.module.css';
import { homeRulePath } from './homeParts';
import type { HomeRulesHere } from './homeRulesContext';

type LW = ReturnType<typeof homeLightingWords>;

/* On an automation's page ---------------------------------------------------------------------------------------- */

/** The automation page's lighting check for the open automation, from what the automation pages share. */
export function RuleLighting({
  r,
  rule,
  kind,
}: {
  r: HomeRulesHere;
  rule: string;
  kind: 'steps' | 'program';
}) {
  const navigate = useNavigate();
  const shown = homeLightingShown({ role: r.role, minor: r.minor, kind });
  const scenes = useHomeScenes(r.app, undefined, shown);
  const operationNames = useOperationNames(r);
  const rules = r.rules.data?.rules;
  const names = useMemo(
    () =>
      r.o.names
        ? homeLightingNames(
            r.o.names,
            (scenes.data ?? []).map((s) => ({ scene: s.scene, name: s.name })),
            (rules ?? []).map((it) => ({ rule: it.rule, name: it.name })),
          )
        : NO_LIGHTING_NAMES,
    [r.o.names, scenes.data, rules],
  );
  const others = useMemo(
    () =>
      (rules ?? [])
        .filter((it) => it.rule !== rule && it.kind === 'steps')
        .map((it) => ({ rule: it.rule, name: it.name })),
    [rules, rule],
  );
  if (!shown) return null;
  return (
    <HomeLightingCheck
      app={r.app}
      rule={rule}
      role={r.role}
      minor={r.minor}
      locale={r.o.locale ?? null}
      {...(r.o.timeZone ? { timeZone: r.o.timeZone } : {})}
      names={names}
      operationNames={operationNames}
      others={others}
      onOpenRule={(to) => void navigate({ to: homeRulePath(r.base, to) } as never)}
    />
  );
}

/**
 * The lighting check of one automation, with its repair and its comparison. Mount it keyed by the Home box, the
 * person and the automation, so another home or session never shows what this one read.
 */
export function HomeLightingCheck({
  app,
  rule,
  role,
  minor,
  locale,
  timeZone,
  names,
  operationNames = NO_OPERATION_NAMES,
  others = [],
  onOpenRule,
}: {
  app: HomeAppApi;
  rule: string;
  role: HomeRole | null;
  minor: number;
  locale: string | null;
  timeZone?: string;
  names: HomeLightingNames;
  operationNames?: HomeOperationNames;
  /** The other automations it may be compared with. */
  others?: readonly { rule: string; name: string }[];
  onOpenRule?: (rule: string) => void;
}) {
  const shown = homeLightingShown({ role, minor });
  const flow = useHomeLightingRepair(app, rule, shown);
  const w = homeLightingWords(locale);
  const id = useId();
  const o = { locale, ...(timeZone ? { timeZone } : {}) };
  const busy = flow.phase === 'reading' || flow.phase === 'checking' || flow.phase === 'saving';
  if (!shown) return null;
  return (
    <section
      className={cx(styles.card, l.card)}
      aria-labelledby={`${id}-title`}
      aria-busy={busy || undefined}
      data-home-lighting={flow.phase}
    >
      <div className={styles.ch}>
        <span
          className={cx(styles.ic, (flow.routine?.problems.length ?? 0) > 0 && x.icWarn)}
          aria-hidden="true"
        >
          <Icon icon={Lightbulb} size={18} />
        </span>
        <div className={styles.chText}>
          <h3 id={`${id}-title`}>{w.card.title}</h3>
          <small>{w.card.sub}</small>
        </div>
        <div className={x.chEnd}>
          <button
            type="button"
            className={cx(styles.btn, styles.small, styles.ghost)}
            onClick={flow.read}
            disabled={busy}
            data-home-lighting-again=""
          >
            <Icon icon={RefreshCw} size={14} />
            {w.card.again}
          </button>
        </div>
      </div>
      <div className={l.body}>
        <Status flow={flow} w={w} names={names} operationNames={operationNames} o={o} />
        {flow.phase === 'failed' && flow.failure ? (
          <p className={cx(x.note, l.alert)} role="alert" data-home-lighting-failure={flow.failure}>
            <Icon icon={TriangleAlert} size={15} />
            <span>{homeLightingFailureText(flow.failure, o)}</span>
          </p>
        ) : null}
        {flow.phase === 'reading' && !flow.routine ? (
          <p className={l.quiet} role="status">
            <i className={c.spin} aria-hidden="true" />
            {w.card.reading}
          </p>
        ) : null}
        {flow.phase === 'not_lighting' && flow.gaps ? <Gaps flow={flow} w={w} o={o} /> : null}
        {flow.routine && flow.phase !== 'not_lighting' && flow.phase !== 'failed' ? (
          flow.phase === 'draft' || flow.phase === 'saving' ? (
            <Repair flow={flow} w={w} names={names} operationNames={operationNames} o={o} id={id} />
          ) : (
            <Routine flow={flow} w={w} names={names} o={o} id={id} />
          )
        ) : null}
        {flow.routine && (flow.phase === 'routine' || flow.phase === 'reading') ? (
          <Compare
            app={app}
            rule={rule}
            others={others}
            names={names}
            w={w}
            o={o}
            id={id}
            onOpenRule={onOpenRule}
          />
        ) : null}
      </div>
    </section>
  );
}

type O = { locale: string | null; timeZone?: string };

/** What went wrong with the last check or save, or how the last save went. */
function Status({
  flow,
  w,
  names,
  operationNames,
  o,
}: {
  flow: HomeLightingRepair;
  w: LW;
  names: HomeLightingNames;
  operationNames: HomeOperationNames;
  o: O;
}) {
  return (
    <>
      {flow.saved ? (
        <p className={cx(l.done)} role="status" data-home-lighting-saved={flow.saved}>
          <Icon icon={Check} size={15} />
          <span>{homeLightingSavedText(flow.saved, o)}</span>
        </p>
      ) : null}
      {flow.notice ? (
        <p className={cx(x.note, l.alert)} role="alert" data-home-lighting-notice={flow.notice.code}>
          <Icon icon={TriangleAlert} size={15} />
          <span>{homeLightingNoticeText(flow.notice, names, { ...o, operationNames })}</span>
        </p>
      ) : null}
      {flow.phase === 'failed' ? null : <span className={l.srOnly}>{w.card.nothingSent}</span>}
    </>
  );
}

/** The routine as Home reads it, its problems with what each means, and the choices a repair asks for. */
function Routine({
  flow,
  w,
  names,
  o,
  id,
}: {
  flow: HomeLightingRepair;
  w: LW;
  names: HomeLightingNames;
  o: O;
  id: string;
}) {
  const routine = flow.routine;
  if (!routine) return null;
  const view = homeLightingRoutineView(routine, names, o);
  const checking = flow.phase === 'checking';
  return (
    <>
      <p className={l.kind}>
        <b>{view.kind}</b>
      </p>
      <dl className={l.facts} data-home-lighting-facts="">
        {view.facts.map((f) => (
          <div key={f.key} className={l.fact} data-home-lighting-fact={f.key}>
            <dt>{f.label}</dt>
            {f.lines.map((line, i) => (
              // The lines are one fact's parts in the routine's own order.
              // biome-ignore lint/suspicious/noArrayIndexKey: lines repeat and never move.
              <dd key={i}>{line}</dd>
            ))}
          </div>
        ))}
      </dl>
      {view.ok ? (
        <p className={l.ok} data-home-lighting-ok="">
          <Icon icon={Check} size={15} />
          <span>{view.ok}</span>
        </p>
      ) : (
        <section aria-labelledby={`${id}-problems`} className={l.problems}>
          <h4 id={`${id}-problems`} className={l.sub}>
            {view.count}
          </h4>
          <ul className={l.list}>
            {view.problems.map((p) => (
              <li
                key={p.key}
                className={l.problem}
                data-home-lighting-problem={p.why}
                data-home-lighting-route={p.route ?? undefined}
              >
                <div className={l.pHead}>
                  <Icon icon={p.route ? Info : TriangleAlert} size={15} />
                  <div>
                    <small>{p.place}</small>
                    <b>{p.title}</b>
                  </div>
                </div>
                <p className={l.reason}>{p.reason}</p>
                <p className={l.effect}>{p.effect}</p>
                {p.later ? <p className={l.later}>{p.later}</p> : null}
                {p.none ? <p className={l.later}>{p.none}</p> : null}
                {p.shared ? <p className={l.hint}>{w.fix.sameAbove}</p> : null}
                {p.replace ? (
                  <fieldset
                    className={l.choose}
                    data-home-lighting-choose={p.replace.value}
                    disabled={checking}
                  >
                    <legend className={l.legend}>{w.fix.choose}</legend>
                    <div className={l.options}>
                      <label className={l.option}>
                        <input
                          type="radio"
                          name={`${id}-${p.replace.value}`}
                          checked={!flow.picks.has(p.replace.value)}
                          onChange={() => p.replace && flow.pick(p.replace.value, null)}
                        />
                        <span>{w.fix.keep}</span>
                      </label>
                      {p.replace.choices.map((choice) => (
                        <label
                          key={choice.value}
                          className={l.option}
                          data-home-lighting-candidate={choice.value}
                        >
                          <input
                            type="radio"
                            name={`${id}-${p.replace?.value}`}
                            checked={flow.picks.get(p.replace?.value ?? '') === choice.value}
                            onChange={() => p.replace && flow.pick(p.replace.value, choice.value)}
                          />
                          <span>{choice.name}</span>
                        </label>
                      ))}
                    </div>
                    {p.replace.more ? <p className={l.hint}>{w.fix.noneMore(p.replace.more)}</p> : null}
                  </fieldset>
                ) : null}
              </li>
            ))}
          </ul>
          {view.more ? <p className={l.hint}>{view.more}</p> : null}
          {view.problems.some((p) => p.replace) ? (
            <div className={l.acts}>
              <button
                type="button"
                className={cx(styles.btn, x.pri)}
                onClick={flow.check}
                disabled={!flow.canCheck || checking}
                aria-busy={checking || undefined}
                data-home-lighting-check=""
              >
                {checking ? <i className={c.spin} aria-hidden="true" /> : null}
                {checking ? w.fix.checking : w.fix.check}
              </button>
              <span className={l.hint}>{w.fix.note}</span>
            </div>
          ) : null}
        </section>
      )}
    </>
  );
}

/** A checked repair: what it replaces, what stays, its switch, every step it would send, and Save. */
function Repair({
  flow,
  w,
  names,
  operationNames,
  o,
  id,
}: {
  flow: HomeLightingRepair;
  w: LW;
  names: HomeLightingNames;
  operationNames: HomeOperationNames;
  o: O;
  id: string;
}) {
  // The review's words in the card's language, which is the page's.
  const ow = homeOperationWords(o.locale);
  const heading = useRef<HTMLHeadingElement>(null);
  // The review starts at its heading, so a screen reader hears where it is.
  useEffect(() => heading.current?.focus(), []);
  const repair = flow.repair;
  if (!repair) return null;
  const choices = new Map<string, string>();
  for (const p of flow.routine?.problems ?? [])
    for (const cand of p.candidates) choices.set(cand.value, cand.name);
  const view = homeLightingRepairView(repair, choices, names, o);
  const saving = flow.phase === 'saving';
  return (
    <section className={l.repair} aria-labelledby={`${id}-repair`} data-home-lighting-repair="">
      <h4 id={`${id}-repair`} ref={heading} tabIndex={-1} className={l.repairTitle}>
        {w.repair.title}
      </h4>
      <div>
        <small className={l.sub}>{w.repair.replaced}</small>
        <ul className={l.replaced}>
          {view.replaced.map((r) => (
            <li key={r.key} data-home-lighting-replaced={r.key} aria-label={r.text}>
              <span>{r.from}</span>
              <Icon icon={ArrowRight} size={15} />
              <b>{r.to}</b>
            </li>
          ))}
        </ul>
      </div>
      <p className={l.reason}>{view.same}</p>
      {view.differs ? (
        <p className={cx(x.note, l.alert)} data-home-lighting-differs="">
          <Icon icon={Info} size={15} />
          <span>{view.differs}</span>
        </p>
      ) : null}
      <p className={view.afterTone === 'ok' ? l.ok : l.effect}>
        {view.afterTone === 'ok' ? <Icon icon={Check} size={15} /> : null}
        <span>{view.after}</span>
      </p>
      <p className={l.switch} data-home-lighting-switch={repair.draft.willBe}>
        {view.switch}
      </p>
      <div className={l.review} aria-live="polite">
        <OperationReviewBody
          state={flow.review}
          names={operationNames}
          purpose="save"
          w={ow}
          locale={o.locale}
          onAgain={flow.reviewAgain}
          label={ow.card.draftTitle}
          goneText={w.error.expired}
        />
      </div>
      {!flow.canSave ? <p className={l.hint}>{w.repair.waitReview}</p> : null}
      <p className={l.hint}>{view.expires}</p>
      <div className={l.acts}>
        <button
          type="button"
          className={cx(styles.btn, x.pri)}
          onClick={flow.save}
          disabled={!flow.canSave || saving}
          aria-busy={saving || undefined}
          data-home-lighting-save=""
        >
          {saving ? <i className={c.spin} aria-hidden="true" /> : null}
          {saving ? w.repair.saving : w.repair.save}
        </button>
        <button
          type="button"
          className={styles.btn}
          onClick={flow.back}
          disabled={saving}
          data-home-lighting-back=""
        >
          {w.repair.back}
        </button>
      </div>
    </section>
  );
}

/** Why Home doesn't read the automation as a routine, each reason with its place and what it needs. */
function Gaps({ flow, w, o }: { flow: HomeLightingRepair; w: LW; o: O }) {
  if (!flow.gaps) return null;
  const view = homeLightingGapsView(flow.gaps, o);
  return (
    <div className={l.gaps} data-home-lighting-gaps="">
      <p className={l.kind}>
        <b>{view.title}</b>
      </p>
      <p className={l.reason}>{view.lead}</p>
      <ul className={l.list}>
        {view.rows.map((g) => (
          <li key={g.key} className={l.problem} data-home-lighting-gap={g.route}>
            <div className={l.pHead}>
              <Icon icon={Info} size={15} />
              <div>
                <small>{g.place}</small>
                <b>{g.text}</b>
              </div>
            </div>
            <p className={l.later}>{g.needs}</p>
          </li>
        ))}
      </ul>
      {view.more ? <p className={l.hint}>{view.more}</p> : null}
      <span className={l.srOnly}>{w.card.nothingSent}</span>
    </div>
  );
}

/** Another routine to compare this one with, and what differs. */
function Compare({
  app,
  rule,
  others,
  names,
  w,
  o,
  id,
  onOpenRule,
}: {
  app: HomeAppApi;
  rule: string;
  others: readonly { rule: string; name: string }[];
  names: HomeLightingNames;
  w: LW;
  o: O;
  id: string;
  onOpenRule?: ((rule: string) => void) | undefined;
}) {
  const { compare, state } = useHomeLightingCompare(app, rule);
  const [other, setOther] = useState('');
  const going = state.state === 'comparing';
  const otherName = (r: string) =>
    others.find((it) => it.rule === r)?.name ?? names.rule(r) ?? w.unknown.rule;
  let result: string | null = null;
  if (state.state === 'same') result = w.compare.same;
  else if (state.state === 'differs')
    result = fillWords(w.compare.differs, { fields: homeLightingFields(state.differences, o) });
  else if (state.state === 'not_lighting')
    result = fillWords(w.compare.notLighting, { name: otherName(state.rule) });
  else if (state.state === 'gone') result = w.compare.gone;
  else if (state.state === 'failed') result = homeLightingFailureText(state.failure, o);
  return (
    <section className={l.compare} aria-labelledby={`${id}-compare`} data-home-lighting-compare={state.state}>
      <h4 id={`${id}-compare`} className={l.sub}>
        <Icon icon={ArrowLeftRight} size={14} />
        {w.compare.title}
      </h4>
      {others.length ? (
        <div className={l.compareRow}>
          <label className={l.field} htmlFor={`${id}-other`}>
            <span className={l.label}>{w.compare.pick}</span>
            <select
              id={`${id}-other`}
              className={l.select}
              value={other}
              disabled={going}
              onChange={(e) => setOther(e.target.value)}
              data-home-lighting-other=""
            >
              <option value="" disabled>
                {w.compare.choose}
              </option>
              {others.map((r) => (
                <option key={r.rule} value={r.rule}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className={styles.btn}
            disabled={!other || going}
            aria-busy={going || undefined}
            onClick={() => compare(other)}
            data-home-lighting-compare-go=""
          >
            {going ? <i className={c.spin} aria-hidden="true" /> : null}
            {going ? w.compare.going : w.compare.go}
          </button>
        </div>
      ) : (
        <p className={l.hint}>{w.compare.none}</p>
      )}
      {result ? (
        <p className={l.result} role="status" data-home-lighting-compare-result="">
          <span>{result}</span>
          {onOpenRule && state.state !== 'idle' && state.state !== 'gone' && state.state !== 'comparing' ? (
            <button type="button" className={l.link} onClick={() => onOpenRule(state.other)}>
              {otherName(state.other)}
              <Icon icon={ChevronRight} size={14} />
            </button>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}

/* On the switch-over page ---------------------------------------------------------------------------------------- */

/** The switch-over page's card of Bring in's lights on movement, from what the automation pages share. */
export function SwitchOverLighting({ r }: { r: HomeRulesHere }) {
  const navigate = useNavigate();
  const rules = r.rules.data?.rules;
  return (
    <HomeLightingImportsCard
      app={r.app}
      role={r.role}
      minor={r.minor}
      locale={r.o.locale ?? null}
      ruleName={(id) => rules?.find((it) => it.rule === id)?.name ?? null}
      onOpenRule={(to) => void navigate({ to: homeRulePath(r.base, to) } as never)}
    />
  );
}

/** What Bring in did with Home Assistant's lights on movement, for an owner or admin of a Home box at 2.32. */
export function HomeLightingImportsCard({
  app,
  role,
  minor,
  locale,
  now,
  ruleName,
  onOpenRule,
}: {
  app: HomeAppApi;
  role: HomeRole | null;
  minor: number;
  locale: string | null;
  now?: Date;
  /** An automation's name, for a light Bring in made one of. */
  ruleName: (rule: string) => string | null;
  onOpenRule: (rule: string) => void;
}) {
  const shown = homeLightingShown({ role, minor });
  const { imports, restarted, more, again } = useHomeLightingImports(app, shown);
  const w = homeLightingWords(locale);
  const id = useId();
  if (!shown) return null;
  const list =
    imports.state === 'ready' || imports.state === 'reading' || imports.state === 'failed'
      ? imports.imports
      : null;
  const o = { locale, ...(now ? { now } : {}) };
  const view = list ? homeLightingImportsView(list, o) : null;
  return (
    <section
      className={cx(styles.card, l.card)}
      aria-labelledby={`${id}-title`}
      aria-busy={imports.state === 'reading' || undefined}
      data-home-lighting-imports={imports.state}
    >
      <div className={styles.ch}>
        <span className={styles.ic} aria-hidden="true">
          <Icon icon={Lightbulb} size={18} />
        </span>
        <div className={styles.chText}>
          <h3 id={`${id}-title`}>{w.imports.title}</h3>
          <small>{view ? view.kept : w.imports.sub}</small>
        </div>
      </div>
      <div className={l.body}>
        {restarted ? (
          <p className={l.hint} role="status">
            <Icon icon={RefreshCw} size={14} />
            {w.error.changed}
          </p>
        ) : null}
        {imports.state === 'none' ? <p className={l.quiet}>{w.imports.none}</p> : null}
        {imports.state === 'reading' && !list ? (
          <p className={l.quiet} role="status">
            <i className={c.spin} aria-hidden="true" />
            {w.imports.reading}
          </p>
        ) : null}
        {imports.state === 'failed' ? (
          <p
            className={cx(x.note, l.alert)}
            role="alert"
            data-home-lighting-imports-failure={imports.failure}
          >
            <Icon icon={TriangleAlert} size={15} />
            <span>
              {imports.failure === 'failed'
                ? w.error.importsFailed
                : homeLightingFailureText(imports.failure, o)}
            </span>
            <button type="button" className={cx(styles.btn, styles.small)} onClick={again}>
              <Icon icon={RefreshCw} size={14} />
              {w.card.again}
            </button>
          </p>
        ) : null}
        {view ? (
          <>
            <p className={l.kind}>
              <b>{view.total}</b>
            </p>
            <ul className={l.counts}>
              {view.counts.map((n) => (
                <li key={n.key} className={l.count} data-home-lighting-count={n.key}>
                  {n.text}
                </li>
              ))}
            </ul>
            <ul className={l.list}>
              {view.rows.map((row, i) => (
                <ImportRow
                  key={row.key}
                  app={app}
                  row={row}
                  n={i + 1}
                  w={w}
                  o={o}
                  ruleName={ruleName}
                  onOpenRule={onOpenRule}
                />
              ))}
            </ul>
            {view.more ? (
              <div className={l.acts}>
                <button
                  type="button"
                  className={cx(styles.btn, styles.small)}
                  onClick={more}
                  disabled={imports.state === 'reading'}
                  data-home-lighting-imports-more=""
                >
                  {imports.state === 'reading' ? <i className={c.spin} aria-hidden="true" /> : null}
                  {w.imports.more}
                </button>
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}

function ImportRow({
  app,
  row,
  n,
  w,
  o,
  ruleName,
  onOpenRule,
}: {
  app: HomeAppApi;
  row: ReturnType<typeof homeLightingImportsView>['rows'][number];
  n: number;
  w: LW;
  o: O;
  ruleName: (rule: string) => string | null;
  onOpenRule: (rule: string) => void;
}) {
  // The ledger's own name for the light; Home Assistant's id never crosses.
  const original = useHomeLedgerOriginal(app, row.original);
  const name =
    original.data?.original.name ?? (row.rule ? ruleName(row.rule) : null) ?? homeLightingUnnamed(n, o);
  const rule = row.rule;
  return (
    <li className={l.problem} data-home-lighting-import={row.outcome}>
      <div className={l.pHead}>
        <Icon
          icon={row.outcome === 'joined' ? Check : row.outcome === 'routed' ? Info : TriangleAlert}
          size={15}
        />
        <div>
          <small>{row.label}</small>
          <b>{name}</b>
        </div>
        {rule ? (
          <button
            type="button"
            className={cx(styles.btn, styles.small, l.open)}
            onClick={() => onOpenRule(rule)}
            aria-label={fillWords(w.imports.openNamed, { name })}
            data-home-lighting-import-open={rule}
          >
            {w.imports.open}
            <Icon icon={ChevronRight} size={14} />
          </button>
        ) : null}
      </div>
      <p className={l.reason}>{row.line}</p>
    </li>
  );
}
