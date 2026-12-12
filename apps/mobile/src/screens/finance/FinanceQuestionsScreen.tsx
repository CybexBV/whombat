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
import { useFinanceVatFiling } from '@whombat/client/finance/react';
import { waitingOnlyForBank } from '@whombat/client/finance/review';
import { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useBurrowBase } from '../../data/BurrowProvider';
import { financeDate, financePeriod } from '../../data/financeFormat';
import { type AnswerButton, type QuestionCard, questionCounts } from '../../data/financeQuestions';
import { useI18n, useMobileT } from '../../i18n';
import { backWordUnder } from '../../navigation/backWord';
import { reviewWebPath } from '../../navigation/financeLinks';
import type { RootStackParamList } from '../../navigation/routes';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { BackBar, Screen } from '../../ui/headers';
import { PlacesButton } from '../../ui/places';
import { Button, ErrorState, Loading } from '../../ui/primitives';
import { useBottomRoom } from '../../ui/screenBottom';
import { openFinanceWeb } from './FinanceScreen';
import { QuestionView } from './QuestionView';
import { useReadySelection } from './ReadySelection';
import { useFinanceAnswer, useFinanceQuestionCards, useQuickAnswers } from './useFinanceAnswer';

type Props = NativeStackScreenProps<RootStackParamList, 'FinanceQuestions'>;

export function FinanceQuestionsScreen({ navigation, route }: Props) {
  const theme = useTheme();
  const bottomRoom = useBottomRoom();
  const { rawLocale } = useI18n();
  const { t, tp } = useMobileT();
  const params = route.params;
  const { on, todo, cards, paymentGroups, loading, failed, retry, business, pages } = useFinanceQuestionCards(
    {
      admin: params?.admin,
      reason: params?.reason,
      needs: params?.needs,
      only: params?.only,
    },
  );

  /** The cards answered or skipped, in the order they went; offers to answer the rest the same way, first. */
  const [passed, setPassed] = useState<string[]>([]);
  const [offers, setOffers] = useState<QuestionCard[]>([]);
  const [more, setMore] = useState(false);
  /** The card whose “Also for new payments from {party}” the owner ticked: off again on any other card. */
  const [rememberOn, setRememberOn] = useState<string | null>(null);
  const needs = params?.needs;
  const admin = params?.admin;
  const webTarget = (path: string) => reviewWebPath(path, admin, needs);
  const webList = webTarget('/finance/todo');
  const remaining = cards.filter((c) => !passed.includes(c.key));
  const asked = offers[0] ?? remaining[0] ?? null;
  const active = useQuickAnswers(asked);
  const selection = useReadySelection(active, cards, todo.data?.items ?? []);
  const card = selection.card;
  const moreWaiting = !card && pages.hasMore && !failed;
  useEffect(() => {
    if (moreWaiting && !pages.busy) pages.more();
  }, [pages, moreWaiting]);
  const total = passed.length + remaining.length;
  const back = params?.back ?? backWordUnder(navigation.getState(), route.key, rawLocale);
  const previous = [...passed].reverse().find((key) => cards.some((c) => c.key === key)) ?? null;
  const answer = useFinanceAnswer({ items: selection.items, paymentGroups });
  const busy = answer.busy;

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

  const press = (shown: QuestionCard, button: AnswerButton) =>
    answer.press(
      shown,
      button.answer.kind === 'web' && needs
        ? { ...button, answer: { kind: 'web', path: webTarget(button.answer.path) } }
        : button,
      rememberOn === shown.key,
      (next) => {
        // Every ready card had its turn: the ones that now need a look wait in To do with their reason.
        if (button.answer.kind === 'book_all')
          setPassed((list) => [...list, ...cards.filter((c) => c.kind === 'ready').map((c) => c.key)]);
        done(shown, needs && (next?.kind === 'same_way' || next?.kind === 'same_supplier') ? null : next);
      },
    );

  const skip = (shown: QuestionCard) => done(shown, null);
  const goPrevious = () => {
    if (!previous) return;
    setMore(false);
    setRememberOn(null);
    setOffers([]);
    setPassed((list) => list.filter((key) => key !== previous));
  };

  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Finance'));
  const title = needs
    ? [business?.name, financePeriod(needs, rawLocale)].filter(Boolean).join(' · ')
    : t('finance.q.title');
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
            <Button label={t('finance.web')} variant="secondary" onPress={() => openFinanceWeb(webList)} />
          </View>
        ) : loading || moreWaiting ? (
          <Loading label={t('finance.q.loading')} />
        ) : failed ? (
          <ErrorState text={t('finance.q.failed')} onRetry={retry} />
        ) : card ? (
          <>
            <QuestionView
              card={card}
              about={selection.picker(!!busy)}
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
                onPress={() => openFinanceWeb(webTarget(card.web))}
                accessibilityHint={card.title}
              />
            ) : null}
          </>
        ) : (
          <View style={{ gap: 10, paddingTop: 12 }}>
            {admin && needs ? (
              <PeriodResult
                admin={admin}
                period={needs}
                forAccountant={business?.officialFiler === 'accountant'}
              />
            ) : (
              <>
                <Text size={17} weight={600}>
                  {t(skipped ? 'finance.q.endTitle' : 'finance.q.doneTitle')}
                </Text>
                <Text size={14} color={theme.colors.mut}>
                  {skipped ? tp('finance.q.skipped', skipped) : t('finance.q.doneLine')}
                </Text>
              </>
            )}
            {needs && skipped ? (
              <Text size={14} color={theme.colors.mut}>
                {tp('finance.q.skipped', skipped)}
              </Text>
            ) : null}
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
                  onPress={() => openFinanceWeb(webList)}
                />
              </>
            ) : null}
          </View>
        )}
      </ScrollView>
    </Screen>
  );
}

function PeriodResult({
  admin,
  period,
  forAccountant,
}: {
  admin: string;
  period: string;
  forAccountant: boolean;
}) {
  const { slug } = useBurrowBase();
  const { t } = useMobileT();
  const view = useFinanceVatFiling({ params: { burrow: slug }, query: { administrationId: admin, period } });
  const { rawLocale } = useI18n();
  const check = view.error ? undefined : view.data?.readiness;
  if (view.isFetching) return <Loading label={t('finance.q.loading')} />;
  const missing = check && !check.filed ? check.missingStatement : undefined;
  const report = new URLSearchParams({ admin, report: 'vat', period });
  const statement = missing
    ? new URLSearchParams({
        admin,
        kind: 'camt053',
        needs: period,
        bank: missing.bankAccountId,
        since: missing.from,
        until: missing.to,
      })
    : null;
  const text = missing
    ? t(missing.checkBalances ? 'finance.review.balances' : 'finance.review.add', {
        account: missing.name,
        from: financeDate(missing.from, rawLocale),
        to: financeDate(missing.to, rawLocale),
      })
    : t(
        !check
          ? 'finance.review.check'
          : check.filed
            ? 'finance.review.filed'
            : check.ready
              ? 'finance.review.ready'
              : waitingOnlyForBank(check, forAccountant)
                ? 'finance.review.wait'
                : !check.statementsCovered && !check.waitingForBank
                  ? 'finance.review.statements'
                  : 'finance.review.check',
      );
  return (
    <>
      <Text size={17} weight={600}>
        {text}
      </Text>
      {statement ? (
        <Button
          variant="secondary"
          wrap
          label={t('finance.review.import')}
          onPress={() => openFinanceWeb(`/finance/import?${statement}`)}
        />
      ) : null}
      <Button
        variant="secondary"
        label={t('finance.review.open')}
        onPress={() => openFinanceWeb(`/finance/reports?${report}`)}
      />
    </>
  );
}
