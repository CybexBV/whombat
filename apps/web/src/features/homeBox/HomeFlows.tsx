/**
 * Flows and reusable scripts on Automations (Home API 2.36, `rules.flows`): the Flows card, with New flow, each flow's
 * Edit and Try now, and the Scripts card, with New script, Edit and Remove. Only owners and admins on a Home box at 2.36
 * or later see them, by any route of their own session; while it isn't connected they read but change nothing. A flow is
 * saved switched off and switched on from its row in Automations, after its own review.
 */

import type { HomeEditorChoices } from '@whombat/client/home-box';
import {
  type FlowStep,
  fillWords,
  type HomeFlowsContext,
  homeFlowDryRunView,
  homeFlowRowView,
  homeFlowsShown,
  homeFlowsWords,
  homeScriptRowView,
  type ScriptRow,
} from '@whombat/client/home-box-app';
import {
  useHomeFlow,
  useHomeFlowEditor,
  useHomeFlowScripts,
  useHomeFlowScriptsRead,
  useHomeFlows,
  useHomeFlowTry,
  useHomeScriptEditor,
  useHomeScriptRemove,
} from '@whombat/client/home-box-app/react';
import { Check, Play, Puzzle, TriangleAlert, Undo2, Workflow } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { useWebI18n } from '../../i18n/provider';
import { useHomeBoxHere } from '../homeBoxApp/context';
import c from './HomeControls.module.css';
import f from './HomeFlows.module.css';
import { DryRunList, FlowEditorPanel } from './HomeFlowsEditor';
import { ScriptEditorPanel } from './HomeFlowsScript';
import { useEditorChoices } from './HomeRuleEditorFields';
import x from './HomeRules.module.css';
import styles from './HomeSection.module.css';
import s from './HomeWorkshop.module.css';
import { Spinning } from './HomeWorkshopParts';
import { type HomeRulesHere, useHomeRulesHere } from './homeRulesContext';

/** The Flows and Scripts cards, where this person may see them. */
export function HomeFlowsArea() {
  const r = useHomeRulesHere();
  const here = useHomeBoxHere();
  if (!r || !here) return null;
  const open = here.state.phase === 'open' ? here.state : null;
  const key = JSON.stringify([here.box, r.role, open?.you?.person, open?.route, !!open]);
  return <HomeFlowsFor key={key} r={r} connected={!!open} />;
}

/** The cards of this Home box, as this person may see them; while the session isn't connected, read only. */
export function HomeFlowsFor({ r, connected }: { r: HomeRulesHere; connected: boolean }) {
  const { language } = useWebI18n();
  const shown = homeFlowsShown({ minor: r.minor, role: r.role, connected });
  if (shown.view !== 'shown') return null;
  const context: HomeFlowsContext = { ...r.o, locale: r.o.locale ?? language, minor: r.minor };
  return <FlowsCards r={r} change={shown.change} context={context} />;
}

function FlowsCards({
  r,
  change,
  context,
}: {
  r: HomeRulesHere;
  change: boolean;
  context: HomeFlowsContext;
}) {
  const flows = useHomeFlows(r.app);
  const scripts = useHomeFlowScripts(r.app);
  const choices = useEditorChoices();
  const ctx = useMemo<HomeFlowsContext>(
    () => ({
      ...context,
      choices,
      scriptName: (id) => scripts.data?.find((row) => row.script === id)?.name ?? null,
      rule: (id) => flows.data?.find((row) => row.rule === id)?.name ?? null,
    }),
    [context, choices, scripts.data, flows.data],
  );
  return (
    <>
      <FlowsCard
        r={r}
        change={change}
        context={ctx}
        flows={flows}
        scripts={scripts.data ?? []}
        choices={choices}
      />
      <ScriptsCard r={r} change={change} context={ctx} scripts={scripts} choices={choices} />
    </>
  );
}

function CardHead({
  icon,
  id,
  title,
  sub,
}: {
  icon: typeof Workflow;
  id: string;
  title: string;
  sub: string;
}) {
  return (
    <div className={styles.ch}>
      <span className={styles.ic} aria-hidden="true">
        <Icon icon={icon} size={18} />
      </span>
      <div className={styles.chText}>
        <h3 id={id}>{title}</h3>
        <small>{sub}</small>
      </div>
    </div>
  );
}

/* Flows ---------------------------------------------------------------------------------------------------------- */

function FlowTry({
  r,
  rule,
  context,
  onClose,
}: {
  r: HomeRulesHere;
  rule: string;
  context: HomeFlowsContext;
  onClose: () => void;
}) {
  const w = homeFlowsWords(context.locale);
  const flow = useHomeFlow(r.app, rule);
  const calls = useMemo(() => {
    const ids: string[] = [];
    const visit = (steps: readonly FlowStep[]) => {
      for (const st of steps) {
        if (st.do === 'call') ids.push(st.script);
        if (st.do === 'choose') {
          for (const b of st.branches) visit(b.steps);
          visit(st.otherwise);
        }
        if (st.do === 'repeat') visit(st.steps);
        if (st.do === 'parallel') for (const b of st.branches) visit(b.steps);
      }
    };
    if (flow.data) visit(flow.data.body.do);
    return ids;
  }, [flow.data]);
  const read = useHomeFlowScriptsRead(r.app, calls);
  const ctx = { ...context, scripts: read.lookup };
  const tryOut = useHomeFlowTry(r.app, ctx);
  // biome-ignore lint/correctness/useExhaustiveDependencies: one try each time the panel opens.
  useEffect(() => {
    void tryOut.tryNow({ of: 'rule', rule });
  }, [rule]);
  const st = tryOut.state;
  return (
    <div className={s.body} data-home-flow-try-saved={st.state}>
      {st.state === 'trying' || st.state === 'idle' ? <Spinning text={w.dry.trying} /> : null}
      {st.state === 'failed' ? (
        <p className={cx(x.note, s.alert)} role="alert">
          <Icon icon={TriangleAlert} size={15} />
          <span>{st.error}</span>
        </p>
      ) : null}
      {st.state === 'ready' ? (
        <DryRunList view={homeFlowDryRunView(st.dryRun, flow.data?.body ?? null, ctx)} w={w} />
      ) : null}
      <div className={s.acts}>
        <button
          type="button"
          className={cx(styles.btn, styles.small, styles.ghost, styles.grows)}
          onClick={onClose}
        >
          {w.common.close}
        </button>
      </div>
    </div>
  );
}

function FlowsCard({
  r,
  change,
  context,
  flows,
  scripts,
  choices,
}: {
  r: HomeRulesHere;
  change: boolean;
  context: HomeFlowsContext;
  flows: ReturnType<typeof useHomeFlows>;
  scripts: readonly ScriptRow[];
  choices: HomeEditorChoices | null;
}) {
  const editor = useHomeFlowEditor(r.app, context);
  const [open, setOpen] = useState<{ kind: 'edit' | 'try'; rule: string } | 'new' | null>(null);
  const w = editor.words;
  const rows = flows.data ?? [];
  const close = () => {
    editor.close();
    setOpen(null);
  };
  const panel = (key: string) =>
    choices ? (
      <FlowEditorPanel key={key} r={r} editor={editor} scripts={scripts} choices={choices} onClose={close} />
    ) : (
      <Spinning text={w.editor.loading} />
    );
  return (
    <section aria-labelledby="home-flows-title" className={styles.card} data-home-flows="">
      <CardHead icon={Workflow} id="home-flows-title" title={w.card.title} sub={w.card.sub} />
      {!change ? (
        <div className={styles.notice}>
          <span>{w.card.readOnly}</span>
        </div>
      ) : null}
      {open === 'new' ? panel('new') : null}
      {flows.isError ? (
        <div className={styles.notice}>
          <span role="alert">{w.card.loadError}</span>
          <button
            type="button"
            className={cx(styles.btn, styles.small, styles.grows)}
            onClick={() => void flows.refetch()}
          >
            {w.common.retry}
          </button>
        </div>
      ) : flows.isPending ? (
        <Spinning text={w.common.loading} />
      ) : rows.length === 0 ? (
        <div className={styles.notice}>
          <span>{w.card.none}</span>
        </div>
      ) : (
        <ul className={s.rows}>
          {rows.map((row) => {
            const v = homeFlowRowView(row, context);
            const here = open !== 'new' && open?.rule === row.rule ? open : null;
            return (
              <li key={row.rule} className={s.row} data-home-flow={row.rule}>
                <div className={s.rowMain}>
                  <div className={cx(styles.tx, f.rowText)}>
                    <b>{v.name}</b>
                    <small>{v.calls}</small>
                    <span className={s.meta}>
                      <span className={cx(styles.chip, styles.chipPlain, styles.grows)}>{v.onText}</span>
                      <span>{v.runs}</span>
                      {v.behind ? (
                        <span
                          className={cx(styles.chip, styles.chipPlain, styles.grows)}
                          title={w.card.behindNote}
                        >
                          {v.behind}
                        </span>
                      ) : null}
                    </span>
                  </div>
                  <div className={s.rowActs}>
                    <button
                      type="button"
                      className={cx(styles.btn, styles.small, styles.grows)}
                      aria-label={fillWords(w.card.tryLabel, { name: row.name })}
                      aria-expanded={here?.kind === 'try'}
                      onClick={() => {
                        editor.close();
                        setOpen({ kind: 'try', rule: row.rule });
                      }}
                      data-home-flow-try-open=""
                    >
                      <Icon icon={Play} size={15} />
                      {w.card.tryNow}
                    </button>
                    {change ? (
                      <button
                        type="button"
                        className={cx(styles.btn, styles.small, x.pri, styles.grows)}
                        aria-label={fillWords(w.card.editLabel, { name: row.name })}
                        aria-expanded={here?.kind === 'edit'}
                        onClick={() => {
                          setOpen({ kind: 'edit', rule: row.rule });
                          void editor.openEdit(row.rule);
                        }}
                        data-home-flow-edit-open=""
                      >
                        {w.card.edit}
                      </button>
                    ) : null}
                  </div>
                </div>
                {here?.kind === 'edit' ? panel(`edit:${row.rule}`) : null}
                {here?.kind === 'try' ? (
                  <FlowTry
                    key={`try:${row.rule}`}
                    r={r}
                    rule={row.rule}
                    context={context}
                    onClose={() => setOpen(null)}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {change && open !== 'new' ? (
        <div className={cx(s.acts, f.foot)}>
          <button
            type="button"
            className={cx(styles.btn, styles.small, x.pri, styles.grows)}
            onClick={() => {
              setOpen('new');
              editor.openNew();
            }}
            data-home-flow-new=""
          >
            <Icon icon={Workflow} size={15} />
            {w.card.new}
          </button>
        </div>
      ) : null}
    </section>
  );
}

/* Scripts -------------------------------------------------------------------------------------------------------- */

function ScriptsCard({
  r,
  change,
  context,
  scripts,
  choices,
}: {
  r: HomeRulesHere;
  change: boolean;
  context: HomeFlowsContext;
  scripts: ReturnType<typeof useHomeFlowScripts>;
  choices: HomeEditorChoices | null;
}) {
  const editor = useHomeScriptEditor(r.app, context);
  const remove = useHomeScriptRemove(r.app, context);
  const [open, setOpen] = useState<string | 'new' | null>(null);
  const [asking, setAsking] = useState<ScriptRow | null>(null);
  const w = editor.words;
  const rows = scripts.data ?? [];
  const close = () => {
    editor.close();
    setOpen(null);
  };
  const panel = (key: string) =>
    choices ? (
      <ScriptEditorPanel
        key={key}
        app={r.app}
        editor={editor}
        scripts={rows}
        choices={choices}
        context={context}
        onClose={close}
      />
    ) : (
      <Spinning text={w.editor.loading} />
    );
  return (
    <section aria-labelledby="home-flow-scripts-title" className={styles.card} data-home-flow-scripts="">
      <CardHead icon={Puzzle} id="home-flow-scripts-title" title={w.scripts.title} sub={w.scripts.sub} />
      {open === 'new' ? panel('new') : null}
      {scripts.isError ? (
        <div className={styles.notice}>
          <span role="alert">{w.scripts.loadError}</span>
          <button
            type="button"
            className={cx(styles.btn, styles.small, styles.grows)}
            onClick={() => void scripts.refetch()}
          >
            {w.common.retry}
          </button>
        </div>
      ) : scripts.isPending ? (
        <Spinning text={w.common.loading} />
      ) : rows.length === 0 ? (
        <div className={styles.notice}>
          <span>{w.scripts.none}</span>
        </div>
      ) : (
        <ul className={s.rows}>
          {rows.map((row) => {
            const v = homeScriptRowView(row, context);
            return (
              <li key={row.script} className={s.row} data-home-flow-script={row.script}>
                <div className={s.rowMain}>
                  <div className={cx(styles.tx, f.rowText)}>
                    <b>{v.name}</b>
                    <small>{v.inputs}</small>
                    <span className={s.meta}>
                      <span className={cx(styles.chip, styles.chipPlain, styles.grows)}>{v.used}</span>
                      <span>{v.runs}</span>
                    </span>
                  </div>
                  {change ? (
                    <div className={s.rowActs}>
                      <button
                        type="button"
                        className={cx(styles.btn, styles.small, x.pri, styles.grows)}
                        aria-label={fillWords(w.scripts.editLabel, { name: row.name })}
                        aria-expanded={open === row.script}
                        onClick={() => {
                          setOpen(row.script);
                          void editor.openEdit(row.script);
                        }}
                        data-home-flow-script-edit=""
                      >
                        {w.scripts.edit}
                      </button>
                      <button
                        type="button"
                        className={cx(styles.btn, styles.small, styles.ghost, styles.grows)}
                        aria-label={fillWords(w.scripts.removeLabel, { name: row.name })}
                        disabled={remove.phase === 'busy'}
                        onClick={() => setAsking(row)}
                        data-home-flow-script-remove=""
                      >
                        {w.scripts.remove}
                      </button>
                    </div>
                  ) : null}
                </div>
                {open === row.script ? panel(`edit:${row.script}`) : null}
              </li>
            );
          })}
        </ul>
      )}
      {remove.line || remove.error ? (
        <div className={s.receipt} data-home-flow-script-removed={remove.phase}>
          <p role={remove.error ? 'alert' : 'status'} className={s.receiptText}>
            {remove.error ? <Icon icon={TriangleAlert} size={15} /> : <Icon icon={Check} size={15} />}
            <span>{remove.error ?? remove.line}</span>
          </p>
          <span className={s.acts}>
            {remove.phase === 'removed' ? (
              <button
                type="button"
                className={cx(styles.btn, styles.small, styles.grows)}
                onClick={() => void remove.undo()}
                data-home-flow-script-remove-undo=""
              >
                <Icon icon={Undo2} size={15} />
                {w.saved.undo}
              </button>
            ) : null}
            <button
              type="button"
              className={cx(styles.btn, styles.small, styles.ghost, styles.grows)}
              onClick={remove.clear}
            >
              {w.common.close}
            </button>
          </span>
        </div>
      ) : null}
      {change && open !== 'new' ? (
        <div className={cx(s.acts, f.foot)}>
          <button
            type="button"
            className={cx(styles.btn, styles.small, styles.grows)}
            onClick={() => {
              setOpen('new');
              editor.openNew();
            }}
            data-home-flow-script-new=""
          >
            <Icon icon={Puzzle} size={15} />
            {w.scripts.new}
          </button>
        </div>
      ) : null}
      <Modal open={asking !== null} onOpenChange={(o) => !o && setAsking(null)}>
        <ModalTitle className={x.askTitle}>
          {fillWords(w.scripts.removeAsk, { name: asking?.name ?? '' })}
        </ModalTitle>
        <p className={s.askNote}>{w.scripts.removeNote}</p>
        <div className={x.askActs}>
          <button
            type="button"
            className={cx(styles.btn, x.dangerConfirm)}
            onClick={() => {
              const row = asking;
              setAsking(null);
              if (row) {
                if (open === row.script) close();
                void remove.remove(row);
              }
            }}
            data-home-flow-script-remove-yes=""
          >
            {remove.phase === 'busy' ? <i className={c.spin} aria-hidden="true" /> : null}
            {w.scripts.removeYes}
          </button>
          <button type="button" className={styles.btn} onClick={() => setAsking(null)}>
            {w.common.cancel}
          </button>
        </div>
      </Modal>
    </section>
  );
}
