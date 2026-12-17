/**
 * The owner's controls for members and charging's payment requests on the phone (Home API 2.33). A member gets one
 * item's controls for a while, chosen by name, never by role; payment requests are records the owner marks settled
 * outside Home or cancels, apart from every control: nothing here pays, charges or sends anything anywhere.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  fillWords,
  HOME_WORKFLOW_GRANT_DAYS,
  HOME_WORKFLOW_GRANT_EMPTY,
  type HomeRole,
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
import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import type { HomeWorkflowsPlace } from '../../homeBoxApp/workflowsHere';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { CircleAlert, CircleCheck, Euro, KeyRound, Plus, RefreshCw, UserRound } from '../../ui/icons';
import { ChoiceRow, Group, NoteLine, Segments } from './HomeWorkflowsParts';
import {
  announce,
  HouseholdActions,
  HouseholdButton,
  HouseholdCard,
  HouseholdMore,
  HouseholdNoticeView,
  HouseholdQuiet,
  HouseholdRowView,
  HouseholdSheet,
  HouseholdTag,
  HouseholdText,
  useShownSheet,
} from './householdParts';

type People = { readonly people: readonly { person: string; name: string; role: HomeRole }[] } | null;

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
}: {
  w: HomeWorkflowsWords;
  place: HomeWorkflowsPlace;
  kind: WorkflowKind;
  access: HomeWorkflowsAccess;
  names: HomeWorkflowNames;
  people: People;
  items: ReadonlyMap<string, WorkflowItemRef>;
  o: HomeViewOptions;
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
  const st = change.state;
  const label = (grant: { kind: WorkflowKind; item: string }) =>
    homeWorkflowItemLabel(
      { item: homeWorkflowGrantItemKind(grant.kind), id: grant.item },
      grant.kind,
      names,
      o,
    );
  const outcome =
    st.status === 'given'
      ? fillWords(w.grants.given, {
          name: st.grant.name,
          ops: homeWorkflowOpsText(st.grant.ops, o),
          item: label(st.grant),
        })
      : st.status === 'revoked'
        ? fillWords(w.grants.revoked, { name: st.grant.name, item: label(st.grant) })
        : st.status === 'refused'
          ? w.grants.refused[st.why]
          : st.status === 'lost'
            ? w.grants.lost
            : st.status === 'failed'
              ? homeAppErrorText(st.error, o)
              : null;
  useEffect(() => {
    announce(outcome);
  }, [outcome]);
  const good = st.status === 'given' || st.status === 'revoked';

  return (
    <HouseholdCard
      title={w.grants.title}
      right={
        may ? (
          <HouseholdButton
            label={w.grants.give}
            icon={Plus}
            kind="bare"
            disabled={change.sending || list.revision === null}
            onPress={() => setGiving(true)}
          />
        ) : null
      }
    >
      <View testID="workflows-grants" style={{ gap: 8 }}>
        <HouseholdText text={w.grants.lead} />
        {!may ? (
          <HouseholdNoticeView icon={CircleAlert} text={w.grants.route} />
        ) : (
          <>
            {outcome ? (
              <HouseholdNoticeView
                icon={good ? CircleCheck : CircleAlert}
                tone={good ? 'plain' : 'warn'}
                text={outcome}
                action={
                  st.status === 'lost'
                    ? { label: w.control.check, icon: RefreshCw, onPress: list.readAgain }
                    : { label: w.control.cancel, onPress: change.dismiss }
                }
              />
            ) : null}
            {list.error ? (
              <HouseholdNoticeView
                icon={CircleAlert}
                tone="warn"
                text={homeAppErrorText(list.error, o)}
                action={{ label: w.readAgain, icon: RefreshCw, onPress: list.readAgain }}
              />
            ) : list.loading ? (
              <HouseholdQuiet text={w.loading} />
            ) : list.grants && !byPerson.length ? (
              <HouseholdQuiet text={w.grants.none} />
            ) : null}
            {byPerson.map((p, i) => (
              <View key={p.person}>
                <HouseholdRowView
                  first={i === 0}
                  row={{ glyph: 'gauge', tone: null, title: p.name, detail: p.detail, to: null }}
                  icon={UserRound}
                />
                {p.grants.map((g) => (
                  <View key={g.grant} style={{ paddingLeft: 50, paddingBottom: 10, gap: 2 }}>
                    <Text size={15} weight={600} lh={1.4}>
                      {g.item}
                    </Text>
                    <NoteLine text={g.detail} />
                    {g.state !== 'ended' ? (
                      <HouseholdActions top={6}>
                        <HouseholdButton
                          label={
                            st.status === 'sending' && st.grant === g.grant
                              ? w.grants.revoking
                              : w.grants.revoke
                          }
                          spoken={g.revokeLabel}
                          disabled={change.sending || list.revision === null}
                          onPress={() =>
                            list.revision !== null ? void change.revoke(g.row, list.revision) : undefined
                          }
                        />
                      </HouseholdActions>
                    ) : null}
                  </View>
                ))}
              </View>
            ))}
            {list.hasMore ? <HouseholdMore label={w.more} onPress={list.more} /> : null}
          </>
        )}
      </View>
      <GrantSheet
        w={w}
        visible={giving && list.revision !== null}
        kind={kind}
        names={names}
        people={people}
        items={items}
        o={o}
        sending={change.sending}
        onClose={() => setGiving(false)}
        onGive={async (input) => {
          if (list.revision === null) return;
          const next = await change.give({ ...input, revision: list.revision });
          if (next.status !== 'idle') setGiving(false);
        }}
      />
    </HouseholdCard>
  );
}

function GrantSheet({
  w,
  visible,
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
  visible: boolean;
  kind: WorkflowKind;
  names: HomeWorkflowNames;
  people: People;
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
  useEffect(() => {
    if (visible) {
      setDraft(HOME_WORKFLOW_GRANT_EMPTY);
      setMissing([]);
    }
  }, [visible]);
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
      announce(pick.missing.map((m) => homeWorkflowGrantMissingText(m, o)).join(' '));
      return;
    }
    setMissing([]);
    void onGive(pick.input);
  };
  const problem = (key: HomeWorkflowGrantMissing) =>
    missing.includes(key) ? <NoteLine text={homeWorkflowGrantMissingText(key, o)} warn /> : null;
  return (
    <HouseholdSheet
      visible={visible}
      icon={KeyRound}
      title={w.grants.form.title}
      sub={w.rehearsal.tag}
      close={w.grants.form.cancel}
      onClose={onClose}
      actions={
        <>
          <HouseholdButton label={w.grants.form.cancel} onPress={onClose} grow />
          <HouseholdButton
            label={sending ? w.grants.giving : w.grants.give}
            kind="primary"
            busy={sending}
            disabled={!members.length || !choices.length}
            onPress={give}
            grow
          />
        </>
      }
    >
      <View style={{ gap: 14 }} testID="workflows-grant-form">
        {!members.length ? <NoteLine text={w.grants.form.noMembers} /> : null}
        {!choices.length ? <NoteLine text={w.grants.form.noItems} /> : null}
        {members.length ? (
          <Group label={w.grants.form.person}>
            {members.map((m, i) => (
              <ChoiceRow
                key={m.person}
                kind="radio"
                label={m.label}
                checked={draft.person === m.person}
                first={i === 0}
                onPress={() => setDraft((d) => ({ ...d, person: m.person }))}
              />
            ))}
            {problem('person')}
          </Group>
        ) : null}
        {choices.length ? (
          <Group label={w.grants.form.item}>
            {choices.map((c, i) => (
              <ChoiceRow
                key={c.key}
                kind="radio"
                label={c.label}
                checked={draft.item === c.key}
                first={i === 0}
                onPress={() => setDraft((d) => ({ ...d, item: c.key }))}
              />
            ))}
            {problem('item')}
          </Group>
        ) : null}
        <Group label={w.grants.form.ops}>
          {ops.map((op, i) => {
            const on = draft.ops.includes(op);
            return (
              <ChoiceRow
                key={op}
                kind="checkbox"
                label={w.grants.ops[op]}
                checked={on}
                first={i === 0}
                onPress={() =>
                  setDraft((d) => ({ ...d, ops: on ? d.ops.filter((x) => x !== op) : [...d.ops, op] }))
                }
              />
            );
          })}
          {problem('ops')}
        </Group>
        <Group label={w.grants.form.days}>
          {HOME_WORKFLOW_GRANT_DAYS.map((d, i) => (
            <ChoiceRow
              key={d}
              kind="radio"
              label={homeWorkflowGrantDaysText(d, o)}
              checked={draft.days === d}
              first={i === 0}
              onPress={() => setDraft((x) => ({ ...x, days: d }))}
            />
          ))}
          {problem('days')}
          <NoteLine text={w.grants.form.daysLine} />
        </Group>
      </View>
    </HouseholdSheet>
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
}: {
  w: HomeWorkflowsWords;
  place: HomeWorkflowsPlace;
  access: HomeWorkflowsAccess;
  names: HomeWorkflowNames;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const may = access.view === 'shown' && access.payments;
  const [filter, setFilter] = useState<HomeWorkflowPaymentFilter>('open');
  const list = useHomeWorkflowPayments(place.app, may, filter);
  const close = useHomeWorkflowPaymentClose(place.app, place.box);
  const [asking, setAsking] = useState<{
    view: HomeWorkflowPaymentView;
    decision: 'settled_outside_home' | 'cancelled';
  } | null>(null);
  const shown = useShownSheet(asking);
  const views = useMemo(
    () => (list.requests ?? []).map((r) => homeWorkflowPaymentView(r, names, list.now, o)),
    [list.requests, names, list.now, o],
  );
  const st = close.state;
  const outcome =
    st.status === 'closed'
      ? st.row.status === 'cancelled'
        ? w.payments.cancelledNow
        : w.payments.settled
      : st.status === 'refused'
        ? w.payments.refused[st.why]
        : st.status === 'lost'
          ? w.payments.lost
          : st.status === 'failed'
            ? homeAppErrorText(st.error, o)
            : null;
  useEffect(() => {
    announce(outcome);
  }, [outcome]);
  const f2 = w.payments.filter;
  return (
    <HouseholdCard title={w.payments.title}>
      <View testID="workflows-payments" style={{ gap: 8 }}>
        <HouseholdText text={w.payments.lead} />
        {!may ? (
          <HouseholdNoticeView icon={CircleAlert} text={w.payments.route} />
        ) : (
          <>
            <HouseholdNoticeView icon={KeyRound} text={w.payments.connection} />
            <Segments
              label={f2.label}
              options={FILTERS.map((x) => ({ key: x, label: f2[x] }))}
              value={filter}
              onChange={setFilter}
            />
            {outcome ? (
              <HouseholdNoticeView
                icon={st.status === 'closed' ? CircleCheck : CircleAlert}
                tone={st.status === 'closed' ? 'plain' : 'warn'}
                text={outcome}
                action={
                  st.status === 'lost'
                    ? { label: w.control.check, icon: RefreshCw, onPress: list.readAgain }
                    : { label: w.control.cancel, onPress: close.dismiss }
                }
              />
            ) : null}
            {list.error ? (
              <HouseholdNoticeView
                icon={CircleAlert}
                tone="warn"
                text={homeAppErrorText(list.error, o)}
                action={{ label: w.readAgain, icon: RefreshCw, onPress: list.readAgain }}
              />
            ) : list.loading ? (
              <HouseholdQuiet text={w.loading} />
            ) : list.requests && !views.length ? (
              <HouseholdQuiet text={w.payments.none} />
            ) : null}
            {views.map((v, i) => (
              <View key={v.request} testID={`workflows-payment-${v.status}`}>
                <HouseholdRowView
                  first={i === 0}
                  row={{
                    glyph: 'gauge',
                    tone: v.tone === 'warn' ? 'amber' : v.tone === 'good' ? 'sage' : null,
                    title: v.title,
                    detail: v.detail,
                    to: null,
                  }}
                  icon={Euro}
                  end={
                    v.amount ? (
                      <Text size={16} weight={700} lh={1.3} mono color={theme.colors.ink}>
                        {v.amount}
                      </Text>
                    ) : undefined
                  }
                />
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingBottom: 6 }}>
                  <HouseholdTag text={v.statusText} tone={v.tone === 'warn' ? 'amber' : null} />
                </View>
                {v.settle || v.cancel ? (
                  <HouseholdActions top={2}>
                    {v.settle ? (
                      <HouseholdButton
                        label={w.payments.settle}
                        spoken={v.settleLabel}
                        disabled={close.sending}
                        onPress={() => setAsking({ view: v, decision: 'settled_outside_home' })}
                      />
                    ) : null}
                    {v.cancel ? (
                      <HouseholdButton
                        label={w.payments.cancel}
                        spoken={v.cancelLabel}
                        disabled={close.sending}
                        onPress={() => setAsking({ view: v, decision: 'cancelled' })}
                      />
                    ) : null}
                  </HouseholdActions>
                ) : null}
              </View>
            ))}
            {list.hasMore ? <HouseholdMore label={w.more} onPress={list.more} /> : null}
          </>
        )}
      </View>
      <HouseholdSheet
        visible={asking !== null}
        icon={Euro}
        title={
          shown ? (shown.decision === 'cancelled' ? shown.view.cancelLabel : shown.view.settleLabel) : ''
        }
        close={w.payments.keep}
        onClose={() => setAsking(null)}
        actions={
          <>
            <HouseholdButton label={w.payments.keep} onPress={() => setAsking(null)} grow />
            <HouseholdButton
              label={
                close.sending
                  ? w.payments.closing
                  : shown?.decision === 'cancelled'
                    ? w.payments.cancel
                    : w.payments.settle
              }
              kind="primary"
              busy={close.sending}
              disabled={list.revision === null}
              onPress={async () => {
                if (!asking || list.revision === null) return;
                await close.close(asking.view.row, asking.decision, list.revision);
                setAsking(null);
              }}
              grow
            />
          </>
        }
      >
        {shown ? (
          <View style={{ gap: 6 }}>
            <HouseholdText
              text={shown.decision === 'cancelled' ? w.payments.confirmCancel : w.payments.confirmSettle}
              strong
            />
            <NoteLine text={[shown.view.detail, shown.view.amount].filter(Boolean).join(' · ')} />
          </View>
        ) : null}
      </HouseholdSheet>
    </HouseholdCard>
  );
}
