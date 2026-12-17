/**
 * The owner's controls for members and charging's payment requests on the web (Home API 2.33). A member gets one
 * item's controls for a while, chosen by name, never by role; payment requests are records the owner marks settled
 * outside Home or cancels, apart from every control: nothing here pays, charges or sends anything anywhere.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  fillWords,
  HOME_WORKFLOW_GRANT_DAYS,
  HOME_WORKFLOW_GRANT_EMPTY,
  type HomeRole,
  type HomeWorkflowGrantDays,
  type HomeWorkflowGrantDraft,
  type HomeWorkflowGrantMissing,
  type HomeWorkflowNames,
  type HomeWorkflowPaymentView,
  type HomeWorkflowsAccess,
  type HomeWorkflowsWords,
  homeAppErrorText,
  homeWorkflowGrantChoice,
  homeWorkflowGrantDaysText,
  homeWorkflowGrantItemKind,
  homeWorkflowGrantMissingText,
  homeWorkflowGrantPeople,
  homeWorkflowGrantsByPerson,
  homeWorkflowItemKey,
  homeWorkflowItemLabel,
  homeWorkflowOpsText,
  homeWorkflowPaymentView,
  WORKFLOW_GRANT_OPS,
  type WorkflowGrantOp,
  type WorkflowItemRef,
  type WorkflowKind,
} from '@whombat/client/home-box-app';
import {
  type HomeWorkflowPaymentFilter,
  useHomeWorkflowGrantChange,
  useHomeWorkflowGrants,
  useHomeWorkflowPaymentClose,
  useHomeWorkflowPayments,
} from '@whombat/client/home-box-app/react';
import { CircleAlert, CircleCheck, Euro, KeyRound, UserRound } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import type { HomeWorkflowsPlace } from './HomeWorkflows';
import f from './HomeWorkflows.module.css';
import s from './Household.module.css';
import { Button, Card, MoreButton, Notice, Row, Sheet, Tag } from './householdParts';

/* Controls for members ------------------------------------------------------------------------------------------- */

export function HomeWorkflowGrants({
  w,
  place,
  kind,
  access,
  names,
  people,
  items,
  o,
  say,
}: {
  w: HomeWorkflowsWords;
  place: HomeWorkflowsPlace;
  kind: WorkflowKind;
  access: HomeWorkflowsAccess;
  names: HomeWorkflowNames;
  people: { readonly people: readonly { person: string; name: string; role: HomeRole }[] } | null;
  items: ReadonlyMap<string, WorkflowItemRef>;
  o: HomeViewOptions;
  say: (text: string) => void;
}) {
  const may = access.view === 'shown' && access.grants;
  const list = useHomeWorkflowGrants(place.app, may);
  const change = useHomeWorkflowGrantChange(place.app, place.box);
  const [giving, setGiving] = useState(false);
  const mine = useMemo(() => (list.grants ?? []).filter((g) => g.kind === kind), [list.grants, kind]);
  const byPerson = useMemo(
    () => homeWorkflowGrantsByPerson(mine, names, list.now, o),
    [mine, names, list.now, o],
  );
  const outcome = (() => {
    const st = change.state;
    switch (st.status) {
      case 'given':
        return fillWords(w.grants.given, {
          name: st.grant.name,
          ops: homeWorkflowOpsText(st.grant.ops, o),
          item: homeWorkflowItemLabel(
            { item: homeWorkflowGrantItemKind(st.grant.kind), id: st.grant.item },
            st.grant.kind,
            names,
            o,
          ),
        });
      case 'revoked':
        return fillWords(w.grants.revoked, {
          name: st.grant.name,
          item: homeWorkflowItemLabel(
            { item: homeWorkflowGrantItemKind(st.grant.kind), id: st.grant.item },
            st.grant.kind,
            names,
            o,
          ),
        });
      case 'refused':
        return w.grants.refused[st.why];
      case 'lost':
        return w.grants.lost;
      case 'failed':
        return homeAppErrorText(st.error, o);
      default:
        return null;
    }
  })();
  useEffect(() => {
    if (outcome) say(outcome);
  }, [outcome, say]);

  return (
    <Card
      title={w.grants.title}
      extra={
        may ? (
          <MoreButton onClick={() => setGiving(true)} disabled={change.sending || list.revision === null}>
            {w.grants.give}
          </MoreButton>
        ) : null
      }
      className={f.cardGap}
      data="workflows-grants"
    >
      <p>{w.grants.lead}</p>
      {!may ? (
        <Notice icon={CircleAlert} data="grants-route">
          {w.grants.route}
        </Notice>
      ) : (
        <>
          {outcome ? (
            <Notice
              icon={
                change.state.status === 'given' || change.state.status === 'revoked'
                  ? CircleCheck
                  : CircleAlert
              }
              role={change.state.status === 'given' || change.state.status === 'revoked' ? 'status' : 'alert'}
              data={`grants-${change.state.status}`}
              action={
                change.state.status === 'lost' ? (
                  <Button onClick={list.readAgain}>{w.control.check}</Button>
                ) : (
                  <Button onClick={change.dismiss}>{w.control.cancel}</Button>
                )
              }
            >
              {outcome}
            </Notice>
          ) : null}
          {list.error ? (
            <Notice
              icon={CircleAlert}
              role="alert"
              data="grants-error"
              action={<Button onClick={list.readAgain}>{w.readAgain}</Button>}
            >
              {homeAppErrorText(list.error, o)}
            </Notice>
          ) : list.loading ? (
            <p className={s.quiet} role="status">
              {w.loading}
            </p>
          ) : list.grants && !byPerson.length ? (
            <p className={s.quiet}>{w.grants.none}</p>
          ) : null}
          {byPerson.map((p) => (
            <div key={p.person} className={f.item} data-workflows-person="">
              <Row icon={UserRound} title={p.name} detail={p.detail} />
              {p.grants.map((g) => (
                <div key={g.grant} className={f.controls}>
                  <span className={s.flex}>
                    <strong className={s.strong}>{g.item}</strong>
                    <small className={s.small}>{g.detail}</small>
                  </span>
                  {g.state !== 'ended' ? (
                    <Button
                      label={g.revokeLabel}
                      onClick={() =>
                        list.revision !== null ? void change.revoke(g.row, list.revision) : undefined
                      }
                      disabled={change.sending || list.revision === null}
                    >
                      {change.state.status === 'sending' && change.state.grant === g.grant
                        ? w.grants.revoking
                        : w.grants.revoke}
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          ))}
          {list.hasMore ? (
            <MoreButton onClick={list.more} disabled={list.readingMore}>
              {w.more}
            </MoreButton>
          ) : null}
        </>
      )}
      {giving && list.revision !== null ? (
        <GrantSheet
          w={w}
          kind={kind}
          names={names}
          people={people}
          items={items}
          o={o}
          sending={change.sending}
          onClose={() => setGiving(false)}
          onGive={async (input) => {
            const next = await change.give({ ...input, revision: list.revision as number });
            if (next.status !== 'idle') setGiving(false);
          }}
        />
      ) : null}
    </Card>
  );
}

function GrantSheet({
  w,
  kind,
  names,
  people,
  items,
  o,
  sending,
  onClose,
  onGive,
}: {
  w: HomeWorkflowsWords;
  kind: WorkflowKind;
  names: HomeWorkflowNames;
  people: { readonly people: readonly { person: string; name: string; role: HomeRole }[] } | null;
  items: ReadonlyMap<string, WorkflowItemRef>;
  o: HomeViewOptions;
  sending: boolean;
  onClose: () => void;
  onGive: (
    input: Extract<ReturnType<typeof homeWorkflowGrantChoice>, { ok: true }>['input'],
  ) => Promise<void>;
}) {
  const [draft, setDraft] = useState<HomeWorkflowGrantDraft>(HOME_WORKFLOW_GRANT_EMPTY);
  const [missing, setMissing] = useState<readonly HomeWorkflowGrantMissing[]>([]);
  const members = homeWorkflowGrantPeople(people, o);
  const itemKind = homeWorkflowGrantItemKind(kind);
  const choices = [...items.values()]
    .filter((r) => r.item === itemKind && r.id)
    .map((r) => ({ key: homeWorkflowItemKey(r), label: homeWorkflowItemLabel(r, kind, names, o) }))
    .sort((a, b) => a.label.localeCompare(b.label, o.locale ?? undefined));
  const ops = WORKFLOW_GRANT_OPS[kind] as readonly WorkflowGrantOp[];
  const give = () => {
    const pick = homeWorkflowGrantChoice(
      kind,
      draft,
      [...items.values()],
      members.map((m) => ({ person: m.person, role: m.role })),
    );
    if (!pick.ok) {
      setMissing(pick.missing);
      return;
    }
    setMissing([]);
    void onGive(pick.input);
  };
  const problem = (key: HomeWorkflowGrantMissing) =>
    missing.includes(key) ? <p className={f.problem}>{homeWorkflowGrantMissingText(key, o)}</p> : null;
  return (
    <Sheet
      open
      onClose={onClose}
      title={w.grants.form.title}
      data="workflows-grant"
      actions={
        <>
          <Button onClick={onClose}>{w.grants.form.cancel}</Button>
          <Button primary onClick={give} disabled={sending || !members.length || !choices.length}>
            {sending ? w.grants.giving : w.grants.give}
          </Button>
        </>
      }
    >
      {!members.length ? <p className={f.note}>{w.grants.form.noMembers}</p> : null}
      {!choices.length ? <p className={f.note}>{w.grants.form.noItems}</p> : null}
      {members.length ? (
        <fieldset className={f.fields}>
          <legend className={f.legend}>{w.grants.form.person}</legend>
          {members.map((m) => (
            <label key={m.person} className={f.option}>
              <input
                type="radio"
                name="workflow-grant-person"
                checked={draft.person === m.person}
                onChange={() => setDraft((d) => ({ ...d, person: m.person }))}
              />
              <span>{m.label}</span>
            </label>
          ))}
          {problem('person')}
        </fieldset>
      ) : null}
      {choices.length ? (
        <fieldset className={f.fields}>
          <legend className={f.legend}>{w.grants.form.item}</legend>
          {choices.map((c) => (
            <label key={c.key} className={f.option}>
              <input
                type="radio"
                name="workflow-grant-item"
                checked={draft.item === c.key}
                onChange={() => setDraft((d) => ({ ...d, item: c.key }))}
              />
              <span>{c.label}</span>
            </label>
          ))}
          {problem('item')}
        </fieldset>
      ) : null}
      <fieldset className={f.fields}>
        <legend className={f.legend}>{w.grants.form.ops}</legend>
        {ops.map((op) => (
          <label key={op} className={f.option}>
            <input
              type="checkbox"
              checked={draft.ops.includes(op)}
              onChange={(e) =>
                setDraft((d) => ({
                  ...d,
                  ops: e.target.checked ? [...d.ops, op] : d.ops.filter((x) => x !== op),
                }))
              }
            />
            <span>{w.grants.ops[op]}</span>
          </label>
        ))}
        {problem('ops')}
      </fieldset>
      <fieldset className={f.fields}>
        <legend className={f.legend}>{w.grants.form.days}</legend>
        {HOME_WORKFLOW_GRANT_DAYS.map((d: HomeWorkflowGrantDays) => (
          <label key={d} className={f.option}>
            <input
              type="radio"
              name="workflow-grant-days"
              checked={draft.days === d}
              onChange={() => setDraft((x) => ({ ...x, days: d }))}
            />
            <span>{homeWorkflowGrantDaysText(d, o)}</span>
          </label>
        ))}
        {problem('days')}
        <p className={f.note}>{w.grants.form.daysLine}</p>
      </fieldset>
    </Sheet>
  );
}

/* Payment requests ---------------------------------------------------------------------------------------------- */

const FILTERS: readonly HomeWorkflowPaymentFilter[] = ['open', 'closed', 'all'];

export function HomeWorkflowPayments({
  w,
  place,
  access,
  names,
  o,
  say,
}: {
  w: HomeWorkflowsWords;
  place: HomeWorkflowsPlace;
  access: HomeWorkflowsAccess;
  names: HomeWorkflowNames;
  o: HomeViewOptions;
  say: (text: string) => void;
}) {
  const may = access.view === 'shown' && access.payments;
  const [filter, setFilter] = useState<HomeWorkflowPaymentFilter>('open');
  const list = useHomeWorkflowPayments(place.app, may, filter);
  const close = useHomeWorkflowPaymentClose(place.app, place.box);
  const [asking, setAsking] = useState<{
    view: HomeWorkflowPaymentView;
    decision: 'settled_outside_home' | 'cancelled';
  } | null>(null);
  const views = useMemo(
    () => (list.requests ?? []).map((r) => homeWorkflowPaymentView(r, names, list.now, o)),
    [list.requests, names, list.now, o],
  );
  const outcome = (() => {
    const st = close.state;
    switch (st.status) {
      case 'closed':
        return st.row.status === 'cancelled' ? w.payments.cancelledNow : w.payments.settled;
      case 'refused':
        return w.payments.refused[st.why];
      case 'lost':
        return w.payments.lost;
      case 'failed':
        return homeAppErrorText(st.error, o);
      default:
        return null;
    }
  })();
  useEffect(() => {
    if (outcome) say(outcome);
  }, [outcome, say]);
  const f2 = w.payments.filter;
  return (
    <Card title={w.payments.title} className={f.cardGap} data="workflows-payments">
      <p>{w.payments.lead}</p>
      {!may ? (
        <Notice icon={CircleAlert} data="payments-route">
          {w.payments.route}
        </Notice>
      ) : (
        <>
          <Notice icon={KeyRound} data="payments-connection">
            {w.payments.connection}
          </Notice>
          <fieldset className={cx(f.fields, f.segments)}>
            <legend className={s.sr}>{f2.label}</legend>
            {FILTERS.map((x) => (
              <button
                key={x}
                type="button"
                className={f.choiceButton}
                aria-pressed={filter === x}
                onClick={() => setFilter(x)}
              >
                {f2[x]}
              </button>
            ))}
          </fieldset>
          {outcome ? (
            <Notice
              icon={close.state.status === 'closed' ? CircleCheck : CircleAlert}
              role={close.state.status === 'closed' ? 'status' : 'alert'}
              data={`payments-${close.state.status}`}
              action={
                close.state.status === 'lost' ? (
                  <Button onClick={list.readAgain}>{w.control.check}</Button>
                ) : (
                  <Button onClick={close.dismiss}>{w.control.cancel}</Button>
                )
              }
            >
              {outcome}
            </Notice>
          ) : null}
          {list.error ? (
            <Notice
              icon={CircleAlert}
              role="alert"
              data="payments-error"
              action={<Button onClick={list.readAgain}>{w.readAgain}</Button>}
            >
              {homeAppErrorText(list.error, o)}
            </Notice>
          ) : list.loading ? (
            <p className={s.quiet} role="status">
              {w.loading}
            </p>
          ) : list.requests && !views.length ? (
            <p className={s.quiet}>{w.payments.none}</p>
          ) : null}
          {views.map((v) => (
            <div key={v.request} className={f.item} data-workflows-payment={v.status}>
              <Row
                icon={Euro}
                tone={v.tone === 'warn' ? 'amber' : v.tone === 'good' ? 'sage' : undefined}
                title={v.title}
                detail={
                  <>
                    {v.detail}
                    <span className={f.tags}>
                      <Tag tone={v.tone === 'warn' ? 'amber' : undefined}>{v.statusText}</Tag>
                    </span>
                  </>
                }
                end={v.amount ? <span className={f.amount}>{v.amount}</span> : undefined}
              />
              {v.settle || v.cancel ? (
                <div className={f.controls}>
                  {v.settle ? (
                    <Button
                      label={v.settleLabel}
                      onClick={() => setAsking({ view: v, decision: 'settled_outside_home' })}
                      disabled={close.sending}
                    >
                      {w.payments.settle}
                    </Button>
                  ) : null}
                  {v.cancel ? (
                    <Button
                      label={v.cancelLabel}
                      onClick={() => setAsking({ view: v, decision: 'cancelled' })}
                      disabled={close.sending}
                    >
                      {w.payments.cancel}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ))}
          {list.hasMore ? (
            <MoreButton onClick={list.more} disabled={list.readingMore}>
              {w.more}
            </MoreButton>
          ) : null}
        </>
      )}
      <Sheet
        open={asking !== null}
        onClose={() => setAsking(null)}
        title={
          asking ? (asking.decision === 'cancelled' ? asking.view.cancelLabel : asking.view.settleLabel) : ''
        }
        data="workflows-payment"
        actions={
          <>
            <Button onClick={() => setAsking(null)}>{w.payments.keep}</Button>
            <Button
              primary
              disabled={close.sending || list.revision === null}
              onClick={async () => {
                if (!asking || list.revision === null) return;
                await close.close(asking.view.row, asking.decision, list.revision);
                setAsking(null);
              }}
            >
              {close.sending
                ? w.payments.closing
                : asking?.decision === 'cancelled'
                  ? w.payments.cancel
                  : w.payments.settle}
            </Button>
          </>
        }
      >
        {asking ? (
          <>
            <p className={f.line}>
              {asking.decision === 'cancelled' ? w.payments.confirmCancel : w.payments.confirmSettle}
            </p>
            <p className={f.note}>
              {asking.view.detail}
              {asking.view.amount ? ` · ${asking.view.amount}` : ''}
            </p>
          </>
        ) : null}
      </Sheet>
    </Card>
  );
}
