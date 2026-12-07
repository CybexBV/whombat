/**
 * Finance's questions on the phone, one at a time (docs/decisions/finance.md, “Finance on the phone”): To do as cards,
 * in the web's walk order, with what the phone can't answer in place last (`financeQuestions.ts`). Each
 * card asks one thing with big buttons; the answer is the same command the web's To do sends, and the next card comes.
 * A card that needs a form says so and offers the web. After an answer the box may offer to answer the others the same
 * way: that offer is the next card. *Skip* passes a card for now, *Previous* goes back to one passed. A business's
 * receipts that ask how they were paid are one card, answered all at once (`finance.itemAnswers`), and so are a party's
 * waiting payments (`finance.bankAnswerGroup`), with “Also for new payments from {party}” beside the answer.
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { financeRefusal, newBookAllPressId } from '@whombat/client/finance';
import { paymentGroupsShown } from '@whombat/client/finance/payments';
import {
  useApproveProposal,
  useBookPair,
  useFinanceAdministrations,
  useFinanceBankAnswers,
  useFinanceChange,
  useFinanceTodo,
} from '@whombat/client/finance/react';
import { paymentGroupEntryKey } from '@whombat/client/finance/review';
import { useSessionProtocol, useWhombat } from '@whombat/client/react';
import { api, FINANCE_LIST_MAX, QuestionReason } from '@whombat/core';
import { useMemo, useState } from 'react';
import { ScrollView, Switch, View } from 'react-native';
import { useBurrowBase } from '../../data/BurrowProvider';
import { invoiceGroupRefusals } from '../../data/financeItemGroups';
import {
  financeCardOn,
  financeInvoiceGroupsOn,
  financePaymentRulesOn,
  phoneToday,
} from '../../data/financePhone';
import {
  type AnswerButton,
  bookAllSteps,
  financeQuestionCards,
  type ListedRow,
  type PhoneAnswer,
  paymentGroupRefusals,
  type QuestionCard,
  questionCounts,
  runBookAll,
  sameSupplierCard,
  sameSupplierChanged,
  sameWayCard,
  withQuickAnswers,
} from '../../data/financeQuestions';
import { usePhoneFinance } from '../../data/usePhoneFinance';
import { useI18n, useMobileT } from '../../i18n';
import { backWordUnder } from '../../navigation/backWord';
import type { RootStackParamList } from '../../navigation/routes';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { BackBar, Screen } from '../../ui/headers';
import { ChevronDown } from '../../ui/icons';
import { PlacesButton } from '../../ui/places';
import { Button, ErrorState, Loading } from '../../ui/primitives';
import { useBottomRoom } from '../../ui/screenBottom';
import { switchColors } from '../../ui/switchColors';
import { Touchable } from '../../ui/Touchable';
import { errorText, showFailure, showHeldBack, showNotice } from '../feedback';
import { openFinanceWeb } from './FinanceScreen';

type Props = NativeStackScreenProps<RootStackParamList, 'FinanceQuestions'>;

const f = api.finance;

/** What a refusal of one press means here: a ready booking that now needs a look, or one made again meanwhile. */
function passOver(error: unknown): boolean {
  const code = financeRefusal(error)?.code;
  return code === 'needs_look' || code === 'draft_outdated';
}

export function FinanceQuestionsScreen({ navigation, route }: Props) {
  const theme = useTheme();
  const bottomRoom = useBottomRoom();
  const { slug } = useBurrowBase();
  const { client } = useWhombat();
  const { rawLocale } = useI18n();
  const { t, tp } = useMobileT();
  const on = usePhoneFinance();
  const protocol = useSessionProtocol();
  const cardOn = financeCardOn(protocol);
  const invoiceGroupsOn = financeInvoiceGroupsOn(protocol);
  const rulesOn = financePaymentRulesOn(protocol);
  const today = phoneToday();
  const params = route.params;

  const query = useMemo(() => {
    const reason = QuestionReason.safeParse(params?.reason);
    return {
      limit: FINANCE_LIST_MAX,
      ...(params?.admin === 'staging'
        ? { staging: true }
        : params?.admin
          ? { administrationId: params.admin }
          : {}),
      ...(reason.success ? { reason: reason.data } : {}),
      ...(params?.only === 'bank' ? { only: 'bank' as const } : {}),
    };
  }, [params?.admin, params?.reason, params?.only]);
  const todo = useFinanceTodo(on ? { params: { burrow: slug }, query } : null);
  const admins = useFinanceAdministrations(on ? { params: { burrow: slug } } : null);
  const businesses = useMemo(() => admins.data?.administrations ?? [], [admins.data]);
  // A party's payments as one card, beside everything or one business only, as the web's To do shows them.
  const paymentGroups = useMemo(
    () =>
      todo.data
        ? paymentGroupsShown([todo.data], { reason: params?.reason, only: params?.only }, rulesOn)
        : [],
    [todo.data, params?.reason, params?.only, rulesOn],
  );
  const cards = useMemo(
    () =>
      todo.data && admins.data
        ? financeQuestionCards({
            items: todo.data.items,
            supplierCards: todo.data.supplierCards,
            businessGroups: todo.data.businessGroups,
            receiptGroups: todo.data.receiptGroups,
            invoiceGroups: todo.data.invoiceGroups,
            paymentGroups,
            vatLines: todo.data.vatLines,
            cardOn,
            invoiceGroupsOn,
            businesses,
            today,
            locale: rawLocale,
          })
        : [],
    [todo.data, admins.data, businesses, today, rawLocale, cardOn, invoiceGroupsOn, paymentGroups],
  );

  /** The cards answered or skipped, in the order they went; offers to answer the rest the same way, first. */
  const [passed, setPassed] = useState<string[]>([]);
  const [offers, setOffers] = useState<QuestionCard[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  /** The card whose “Also for new payments from {party}” the owner ticked: off again on any other card. */
  const [rememberOn, setRememberOn] = useState<string | null>(null);
  const remaining = cards.filter((c) => !passed.includes(c.key));
  const asked = offers[0] ?? remaining[0] ?? null;
  // A payment's quick answers as the box lists them for it, once read; the answers every payment takes until then.
  const answers = useFinanceBankAnswers(
    asked?.kind === 'payment' && asked.bankLineId
      ? { params: { burrow: slug, bankLineId: asked.bankLineId } }
      : null,
  );
  const card = asked && answers.data ? withQuickAnswers(asked, answers.data, rawLocale) : asked;
  const total = passed.length + remaining.length;
  const back = params?.back ?? backWordUnder(navigation.getState(), route.key, rawLocale);
  const previous = [...passed].reverse().find((key) => cards.some((c) => c.key === key)) ?? null;

  const approve = useApproveProposal(slug);
  const bookPair = useBookPair(slug);
  const routeTo = useFinanceChange(slug, f.dossiersRoute);
  const act = useFinanceChange(slug, f.dossiersAct);
  const group = useFinanceChange(slug, f.dossiersAnswerGroup);
  const supplier = useFinanceChange(slug, f.supplierChoice);
  const item = useFinanceChange(slug, f.itemAnswer);
  const items = useFinanceChange(slug, f.itemAnswers);
  const bank = useFinanceChange(slug, f.bankAnswer);
  const bankGroup = useFinanceChange(slug, f.bankAnswerGroup);
  const sameWay = useFinanceChange(slug, f.bankAnswerSame);
  const sameSupplier = useFinanceChange(slug, f.dossiersSameSupplier);

  /** A dossier's change goes against its version, which To do doesn't carry: read it first, as the web does. */
  const version = async (dossierId: string) => {
    const res = await client.request(f.dossiersGet, { params: { burrow: slug, dossierId } });
    if (res.status !== 'ok') throw new Error(res.status);
    return res.data.dossier.version;
  };

  /** Sends one answer; what comes back that asks something more (an offer) is returned as the next card. */
  const send = async (answer: PhoneAnswer, shown: QuestionCard): Promise<QuestionCard | null> => {
    switch (answer.kind) {
      case 'book':
        await approve.mutateAsync(answer.proposal);
        showNotice(tp('finance.q.booked', 1));
        return null;
      case 'book_pair':
        await bookPair.mutateAsync(answer);
        showNotice(tp('finance.q.booked', 2));
        return null;
      case 'book_all': {
        const pressId = newBookAllPressId();
        const out = await runBookAll(
          bookAllSteps(todo.data?.items ?? [], rawLocale),
          (p) => approve.mutateAsync({ ...p, bookAll: { pressId } }),
          passOver,
        );
        // Every ready card had its turn: the ones that now need a look wait in To do with their reason.
        setPassed((list) => [...list, ...cards.filter((c) => c.kind === 'ready').map((c) => c.key)]);
        if (out.stopped)
          showFailure(
            t('finance.q.bookAllStopped', { booked: out.booked, name: out.stopped.name }),
            rawLocale,
          );
        else
          showNotice(
            out.skipped
              ? tp('finance.q.bookedSkipped', out.skipped, { booked: out.booked })
              : tp('finance.q.booked', out.booked),
          );
        return null;
      }
      case 'route': {
        const reply = await routeTo.mutateAsync({
          params: { dossierId: answer.dossierId },
          body: {
            expectedVersion: await version(answer.dossierId),
            administrationId: answer.administrationId,
          },
        });
        return reply.sameSupplier ? sameSupplierCard(answer.dossierId, reply.sameSupplier, rawLocale) : null;
      }
      case 'private': {
        // At the version the card showed: one that changed since is refused, and To do shows it as it is now.
        const reply = await act.mutateAsync({
          params: { dossierId: answer.dossierId },
          body: { action: 'private', expectedVersion: answer.expectedVersion },
        });
        return reply.sameSupplier ? sameSupplierCard(answer.dossierId, reply.sameSupplier, rawLocale) : null;
      }
      case 'not_invoice':
        await act.mutateAsync({
          params: { dossierId: answer.dossierId },
          body: { action: 'not_invoice', expectedVersion: await version(answer.dossierId) },
        });
        return null;
      case 'group': {
        const reply = await group.mutateAsync({ body: answer.body });
        showNotice(tp('finance.q.answered', reply.done));
        return null;
      }
      case 'supplier':
        await supplier.mutateAsync({ params: { counterpartyId: answer.counterpartyId }, body: answer.body });
        return null;
      case 'item':
        await item.mutateAsync({ body: answer.body });
        return null;
      case 'items': {
        const reply = await items.mutateAsync({ body: answer.body });
        // A receipt that changed since the card was read is refused and keeps its own question.
        showNotice(
          [
            tp('finance.rg.done', reply.done),
            reply.refused.length ? tp('finance.rg.refused', reply.refused.length) : null,
          ]
            .filter(Boolean)
            .join(' '),
        );
        return null;
      }
      case 'invoices': {
        const reply = await items.mutateAsync({ body: answer.body });
        // An invoice that changed since the card was read is refused and keeps its own question: named until tapped away.
        const refused = invoiceGroupRefusals(reply, answer.body.answer, answer.names, rawLocale);
        if (refused) showHeldBack(refused);
        else
          showNotice(
            tp(answer.body.answer === 'later' ? 'finance.ig.laterDone' : 'finance.ig.done', reply.done),
          );
        return null;
      }
      case 'bank': {
        const reply = await bank.mutateAsync({
          params: { bankLineId: answer.bankLineId },
          body: answer.body,
        });
        return reply.sameWay ? sameWayCard(reply.sameWay, rawLocale) : null;
      }
      case 'bank_group': {
        const remember = !!shown.remember && rememberOn === shown.key;
        const reply = await bankGroup.mutateAsync({
          params: { bankLineId: answer.bankLineId },
          body: remember ? { ...answer.body, remember: true } : answer.body,
        });
        const group = paymentGroups.find((g) => paymentGroupEntryKey(g) === shown.key);
        const refused = paymentGroupRefusals(reply, group?.lines ?? [], group?.currency ?? 'EUR', rawLocale);
        const kept = reply.rule
          ? answer.name
            ? t('finance.pg.ruleSaved', { name: answer.name })
            : t('finance.pg.ruleSavedNoName')
          : null;
        // The ones it couldn't answer stay named until tapped away; otherwise a short notice.
        if (refused)
          showHeldBack({ title: refused.title, body: [refused.body, kept].filter(Boolean).join('\n\n') });
        else showNotice([tp('finance.pg.done', reply.done), kept].filter(Boolean).join(' '));
        return null;
      }
      case 'same_way': {
        const reply = await sameWay.mutateAsync({
          params: { bankLineId: answer.bankLineId },
          body: answer.body,
        });
        showNotice(tp('finance.q.answered', reply.done));
        return reply.next ? sameWayCard(reply.next, rawLocale) : null;
      }
      case 'same_supplier': {
        const reply = await sameSupplier.mutateAsync({
          params: { dossierId: answer.dossierId },
          body: answer.body,
        });
        // A yes that left them all because they changed since says so on the card that asks again, not “0 answered”.
        const changed = sameSupplierChanged(answer.body.dossierIds, reply);
        if (!changed) showNotice(tp('finance.q.answered', reply.done));
        return reply.next ? sameSupplierCard(answer.dossierId, reply.next, rawLocale, changed) : null;
      }
      case 'no':
        return null;
      case 'web':
        openFinanceWeb(answer.path);
        return null;
    }
  };

  /** The card is done with: an offer goes, any other card is passed. */
  const done = (shown: QuestionCard, next: QuestionCard | null) => {
    setMore(false);
    setRememberOn(null);
    if (offers[0]?.key === shown.key) setOffers((list) => [...(next ? [next] : []), ...list.slice(1)]);
    else {
      setPassed((list) => (list.includes(shown.key) ? list : [...list, shown.key]));
      if (next) setOffers((list) => [next, ...list]);
    }
  };

  const press = async (shown: QuestionCard, button: AnswerButton) => {
    if (busy) return;
    setBusy(button.id);
    try {
      done(shown, await send(button.answer, shown));
    } catch (error) {
      // Changed meanwhile (answered elsewhere, made again): the card shows it as it is now.
      if (financeRefusal(error)?.code === 'stale') showNotice(t('finance.q.stale'));
      else showFailure(errorText(error, rawLocale), rawLocale);
    } finally {
      setBusy(null);
    }
  };

  const skip = (shown: QuestionCard) => done(shown, null);
  const goPrevious = () => {
    if (!previous) return;
    setMore(false);
    setRememberOn(null);
    setOffers([]);
    setPassed((list) => list.filter((key) => key !== previous));
  };

  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Finance'));
  const title = t('finance.q.title');
  const loading = on && (todo.isLoading || admins.isLoading);
  const failed = (!!todo.error && !todo.data) || (!!admins.error && !admins.data);
  // What is left once every card had its turn: the ones that need the web, and the ones skipped here.
  const webLeft = questionCounts(cards).web;
  const skipped = cards.filter((c) => c.native && passed.includes(c.key)).length;

  return (
    <Screen>
      <BackBar label={back} onPress={goBack} right={<PlacesButton current="finance" here={title} />} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: bottomRoom + 24, gap: 16 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 36, paddingTop: 6 }}>
          <Text size={20} weight={700} tracking={-0.01} accessibilityRole="header" style={{ flex: 1 }}>
            {title}
          </Text>
          {card && !offers.length && total > 1 ? (
            <Text size={12.5} mono color={theme.colors.mut}>
              {t('finance.q.progress', { n: Math.min(passed.length + 1, total), count: total })}
            </Text>
          ) : null}
        </View>
        {!on ? (
          <View style={{ gap: 12 }}>
            <Text size={14.5} color={theme.colors.mut}>
              {t('finance.notHere')}
            </Text>
            <Button
              label={t('finance.web')}
              variant="secondary"
              onPress={() => openFinanceWeb('/finance/todo')}
            />
          </View>
        ) : loading ? (
          <Loading label={t('finance.q.loading')} />
        ) : failed ? (
          <ErrorState
            text={t('finance.q.failed')}
            onRetry={() => {
              void todo.refetch();
              void admins.refetch();
            }}
          />
        ) : card ? (
          <>
            <QuestionView
              card={card}
              busy={busy}
              more={more}
              remember={rememberOn === card.key}
              onRemember={(on) => setRememberOn(on ? card.key : null)}
              onMore={() => setMore((m) => !m)}
              onPress={(button) => void press(card, button)}
            />
            <View style={{ flexDirection: 'row', gap: 10 }}>
              {previous && !offers.length ? (
                <Button
                  label={t('finance.q.previous')}
                  variant="quiet"
                  onPress={goPrevious}
                  disabled={!!busy}
                  style={{ flex: 1 }}
                />
              ) : null}
              {card.kind === 'same_way' || card.kind === 'same_supplier' ? null : (
                <Button
                  label={t('finance.q.skip')}
                  variant="secondary"
                  onPress={() => skip(card)}
                  disabled={!!busy}
                  style={{ flex: 1 }}
                />
              )}
            </View>
            {/* An offer is answered here or not at all: it has no page on the web. */}
            {card.native && card.kind !== 'same_way' && card.kind !== 'same_supplier' ? (
              <Button
                label={card.webLabel ?? t('finance.q.openWeb')}
                variant="quiet"
                wrap
                onPress={() => openFinanceWeb(card.web)}
                accessibilityHint={card.title}
              />
            ) : null}
          </>
        ) : (
          <View style={{ gap: 10, paddingTop: 12 }}>
            <Text size={17} weight={600}>
              {t(skipped ? 'finance.q.endTitle' : 'finance.q.doneTitle')}
            </Text>
            <Text size={14} color={theme.colors.mut}>
              {skipped ? tp('finance.q.skipped', skipped) : t('finance.q.doneLine')}
            </Text>
            {previous ? (
              <Button label={t('finance.q.previous')} variant="secondary" onPress={goPrevious} />
            ) : null}
            {webLeft > 0 ? (
              <>
                <Text size={14} color={theme.colors.mut}>
                  {tp('finance.q.doneWeb', webLeft)}
                </Text>
                <Button
                  label={t('finance.q.openTodo')}
                  variant="secondary"
                  onPress={() => openFinanceWeb('/finance/todo')}
                />
              </>
            ) : null}
          </View>
        )}
      </ScrollView>
    </Screen>
  );
}

/** One card: what it is, its title and amount, the facts, the question, and an answer button each (44 tall or more). */
function QuestionView({
  card,
  busy,
  more,
  remember,
  onRemember,
  onMore,
  onPress,
}: {
  card: QuestionCard;
  busy: string | null;
  more: boolean;
  /** “Also for new payments from {party}” ticked on this card. */
  remember: boolean;
  onRemember: (on: boolean) => void;
  onMore: () => void;
  onPress: (button: AnswerButton) => void;
}) {
  const theme = useTheme();
  const { t } = useMobileT();
  const button = (b: AnswerButton) => (
    <Button
      key={b.id}
      label={b.label}
      {...(b.spokenHint ? { accessibilityHint: b.spokenHint } : {})}
      variant={b.main ? 'primary' : 'secondary'}
      wrap
      busy={busy === b.id}
      disabled={!!b.disabled || (!!busy && busy !== b.id)}
      onPress={() => onPress(b)}
    />
  );
  const hints = card.answers.filter((a) => a.hint).map((a) => a.hint as string);
  return (
    <View
      style={{
        borderRadius: 16,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
        padding: 16,
        gap: 12,
      }}
    >
      <View style={{ gap: 4 }} accessible accessibilityRole="header">
        <Text size={11} weight={500} mono tracking={0.05} color={theme.colors.mut}>
          {card.kicker}
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 10 }}>
          <Text size={18} weight={600} style={{ flex: 1 }}>
            {card.title}
          </Text>
          {card.amount ? (
            <Text size={16} weight={500} mono>
              {card.amount}
            </Text>
          ) : null}
        </View>
        {card.facts.map((fact) => (
          <Text key={fact} size={13.5} lh={1.45} color={theme.colors.mut}>
            {fact}
          </Text>
        ))}
      </View>
      {card.list?.length ? (
        <ListedRows key={card.key} list={card.list} more={card.listMore} all={card.listAll} />
      ) : null}
      <Text size={15.5} weight={600}>
        {card.question}
      </Text>
      {card.remember ? (
        <RememberRow words={card.remember} on={remember} disabled={!!busy} onChange={onRemember} />
      ) : null}
      <View style={{ gap: 10 }}>
        {card.answers.map(button)}
        {[...hints, ...(card.notes ?? [])].map((line) => (
          <Text key={line} size={12.5} lh={1.45} color={theme.colors.mut}>
            {line}
          </Text>
        ))}
        {card.more.length ? (
          <>
            <Button
              label={t('finance.q.more')}
              variant="quiet"
              onPress={onMore}
              accessibilityState={{ expanded: more }}
            />
            {more ? card.more.map(button) : null}
          </>
        ) : null}
      </View>
    </View>
  );
}

/**
 * “Also for new payments from {party}”: off until the owner switches it on; then the card's answer is kept as their
 * rule and Whombat books the party's new payments by itself.
 */
function RememberRow({
  words,
  on,
  disabled,
  onChange,
}: {
  words: { label: string; line: string };
  on: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text size={14.5} weight={500}>
          {words.label}
        </Text>
        <Text size={12.5} lh={1.4} color={theme.colors.mut}>
          {words.line}
        </Text>
      </View>
      <Switch
        value={on}
        disabled={disabled}
        onValueChange={onChange}
        accessibilityLabel={words.label}
        accessibilityHint={words.line}
        accessibilityRole="switch"
        {...switchColors(theme, on)}
        style={{ minHeight: 44 }}
      />
    </View>
  );
}

/**
 * What a card lists: each receipt's shop and day, or each payment's day and words, and its amount. “and {n} more” opens
 * every row the card's one answer changes, so the owner sees them all before pressing it.
 */
function ListedRows({
  list,
  more,
  all,
}: {
  list: ListedRow[];
  more?: string | undefined;
  all?: ListedRow[] | undefined;
}) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const rows = open && all ? all : list;
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line }}>
      {rows.map((r) => (
        <View
          key={r.key}
          accessible
          accessibilityLabel={[r.name, r.note, r.amount].filter(Boolean).join(', ')}
          style={{
            flexDirection: 'row',
            alignItems: 'baseline',
            gap: 10,
            paddingVertical: 9,
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.line,
          }}
        >
          <Text size={14} numberOfLines={1} style={{ flex: 1 }}>
            {r.name}
            {r.note ? <Text size={12.5} color={theme.colors.mut}>{`  ${r.note}`}</Text> : null}
          </Text>
          <Text size={14} mono>
            {r.amount}
          </Text>
        </View>
      ))}
      {more && all && !open ? (
        <Touchable
          onPress={() => setOpen(true)}
          feedback="wash"
          accessibilityLabel={more}
          accessibilityState={{ expanded: false }}
          style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6 }}
        >
          <Text size={13.5} weight={500} color={theme.colors.ink2}>
            {more}
          </Text>
          <ChevronDown size={14} color={theme.colors.ink2} strokeWidth={1.75} />
        </Touchable>
      ) : more && !all ? (
        <Text size={12.5} color={theme.colors.mut} style={{ paddingTop: 8 }}>
          {more}
        </Text>
      ) : null}
    </View>
  );
}
