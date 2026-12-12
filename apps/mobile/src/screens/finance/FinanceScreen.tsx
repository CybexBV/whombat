/**
 * Finance on the phone (docs/decisions/finance.md, “Finance on the phone”), the place for its owner while Finance is on:
 * *Snap receipt* first (the camera, or a photo already taken), then To do's count with *Answer questions* and a quiet
 * line of what the owner's rules booked lately, the money at a glance per business (in the bank, the result this year,
 * the VAT of this period, what to keep aside), and the way to the archive in Files and to Finance on the web, where
 * everything else is. Bookkeeping stays on the web.
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQueryClient } from '@tanstack/react-query';
import { paymentGroupsShown } from '@whombat/client/finance/payments';
import { useFinanceAdministrations, useFinanceOverview, useFinanceTodo } from '@whombat/client/finance/react';
import { todoCountsShown, todoTotal } from '@whombat/client/finance/review';
import { invalidateFinance } from '@whombat/client/query';
import { useSessionProtocol } from '@whombat/client/react';
import { FINANCE_LIST_MAX, type FinanceBusinessFigures } from '@whombat/core';
import { FINANCE_FOCUSED_REVIEW_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { useMemo, useState } from 'react';
import { Linking, ScrollView, View } from 'react-native';
import { useBurrowBase } from '../../data/BurrowProvider';
import { financeDay, financePeriod } from '../../data/financeFormat';
import {
  financeCardOn,
  financeInvoiceGroupsOn,
  financeMoneyCards,
  financePaymentRulesOn,
  financeWebPath,
  type MoneyCard,
  type MoneyTile,
  phoneToday,
  phoneTodoCountsOn,
  ruleBookedWords,
} from '../../data/financePhone';
import { financeQuestionCards, questionCounts } from '../../data/financeQuestions';
import { usePhoneFinance } from '../../data/usePhoneFinance';
import { useI18n, useMobileT } from '../../i18n';
import { UI_ORIGINS } from '../../managed/config';
import { backWordUnder } from '../../navigation/backWord';
import { financeWebUrl, type RootStackParamList } from '../../navigation/routes';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { BackBar, Screen } from '../../ui/headers';
import { Camera, ChevronRight, ExternalLink, Folder, ImageIcon, type LucideIcon } from '../../ui/icons';
import { PlacesButton } from '../../ui/places';
import { Button, ErrorState, SectionLabel, SkeletonRows, ThemedRefreshControl } from '../../ui/primitives';
import { useBottomRoom } from '../../ui/screenBottom';
import { Touchable } from '../../ui/Touchable';
import { useSnapReceipt } from './snap';

type Props = NativeStackScreenProps<RootStackParamList, 'Finance'>;

/** Finance's page on the web, in the browser. */
export function openFinanceWeb(path: string): void {
  const url = financeWebUrl(path, UI_ORIGINS[0] ?? 'https://app.whombat.com');
  if (url) void Linking.openURL(url).catch(() => {});
}

export function FinanceScreen({ navigation, route }: Props) {
  const theme = useTheme();
  const bottomRoom = useBottomRoom();
  const { slug } = useBurrowBase();
  const { rawLocale } = useI18n();
  const { t, tp } = useMobileT();
  const qc = useQueryClient();
  const on = usePhoneFinance();
  const protocol = useSessionProtocol();
  const cardOn = financeCardOn(protocol);
  const invoiceGroupsOn = financeInvoiceGroupsOn(protocol);
  const rulesOn = financePaymentRulesOn(protocol);
  const today = phoneToday();
  const title = t('finance.title');

  const read = on ? { params: { burrow: slug } } : null;
  const admins = useFinanceAdministrations(read);
  const overview = useFinanceOverview(on ? { params: { burrow: slug }, query: {} } : null);
  const todo = useFinanceTodo(on ? { params: { burrow: slug }, query: { limit: FINANCE_LIST_MAX } } : null);
  const businesses = useMemo(() => admins.data?.administrations ?? [], [admins.data]);
  const cards = useMemo(
    () =>
      overview.data
        ? financeMoneyCards({
            figures: overview.data.businesses,
            businesses,
            today,
            locale: rawLocale,
          })
        : [],
    [overview.data, businesses, today, rawLocale],
  );
  // What the owner sees in To do, rows and cards each once: the web's tab and Overview say the same number.
  const counts = todoCountsShown(todo.data, phoneTodoCountsOn(protocol));
  const waiting = counts ? todoTotal(counts) : 0;
  const here = useMemo(
    () =>
      todo.data
        ? questionCounts(
            financeQuestionCards({
              items: todo.data.items,
              supplierCards: todo.data.supplierCards,
              businessGroups: todo.data.businessGroups,
              receiptGroups: todo.data.receiptGroups,
              invoiceGroups: todo.data.invoiceGroups,
              paymentGroups: paymentGroupsShown([todo.data], {}, rulesOn),
              vatLines: todo.data.vatLines,
              cardOn,
              invoiceGroupsOn,
              businesses,
              today,
              locale: rawLocale,
            }),
          ).here
        : 0,
    [todo.data, businesses, today, rawLocale, cardOn, invoiceGroupsOn, rulesOn],
  );
  const ruleBooked = ruleBookedWords(todo.data?.ruleBooked, rulesOn, rawLocale);
  const snap = useSnapReceipt();
  const [refreshing, setRefreshing] = useState(false);

  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Tabs'));
  const back = route.params?.back ?? backWordUnder(navigation.getState(), route.key, rawLocale);

  return (
    <Screen>
      <BackBar label={back} onPress={goBack} right={<PlacesButton current="finance" here={title} />} />
      <ScrollView
        contentContainerStyle={{ paddingBottom: bottomRoom + 24 }}
        refreshControl={
          <ThemedRefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void Promise.resolve(invalidateFinance(qc)).finally(() => setRefreshing(false));
            }}
          />
        }
      >
        <View style={{ paddingTop: 6, paddingHorizontal: 16, paddingBottom: 12 }}>
          <Text size={20} weight={700} tracking={-0.01} accessibilityRole="header" style={{ minHeight: 36 }}>
            {title}
          </Text>
        </View>
        {!on ? (
          <View style={{ paddingHorizontal: 16, gap: 12 }}>
            <Text size={14.5} color={theme.colors.mut}>
              {t('finance.notHere')}
            </Text>
            <Button label={t('finance.web')} variant="secondary" onPress={() => openFinanceWeb('/finance')} />
          </View>
        ) : (
          <View style={{ paddingHorizontal: 16, gap: 18 }}>
            <View style={{ gap: 10 }}>
              <Button
                label={t('finance.snap.button')}
                size="lg"
                icon={Camera}
                busy={snap.busy}
                disabled={!snap.ready}
                onPress={() => void snap.take('camera')}
              />
              <Button
                label={t('finance.snap.library')}
                variant="secondary"
                icon={ImageIcon}
                disabled={snap.busy || !snap.ready}
                onPress={() => void snap.take('library')}
              />
            </View>

            <TodoCard
              loading={todo.isLoading}
              failed={!!todo.error && !todo.data}
              waiting={waiting}
              here={here}
              onRetry={() => void todo.refetch()}
              onAnswer={() => navigation.navigate('FinanceQuestions', { back: title })}
              onWeb={() => openFinanceWeb('/finance/todo')}
              words={{
                label: t('finance.todo.label'),
                count: tp('finance.todo.count', waiting),
                here: t('finance.todo.here', { count: here }),
                none: t('finance.todo.none'),
                answer: t('finance.todo.answer'),
                failed: t('finance.todo.failed'),
                web: t('finance.q.openTodo'),
              }}
            />

            {ruleBooked ? (
              <QuietLink
                line={ruleBooked.line}
                link={ruleBooked.link}
                onPress={() => openFinanceWeb('/finance/todo')}
              />
            ) : null}

            <View>
              <SectionLabel>{t('finance.money.label')}</SectionLabel>
              {overview.isLoading || admins.isLoading ? (
                <SkeletonRows count={2} label={t('finance.money.label')} />
              ) : (overview.error && !overview.data) || (admins.error && !admins.data) ? (
                <ErrorState
                  text={t('finance.money.failed')}
                  onRetry={() => {
                    void overview.refetch();
                    void admins.refetch();
                  }}
                />
              ) : cards.length ? (
                <View style={{ gap: 12 }}>
                  {cards.map((card) => {
                    const admin = card.administrationId;
                    const figures = overview.data?.businesses.find((b) => b.administrationId === admin);
                    const check = figures?.periodReadiness;
                    const period =
                      check?.period ?? todo.data?.vatLines?.find((l) => l.administrationId === admin)?.period;
                    return (
                      <View key={admin} style={{ gap: 6 }}>
                        <BusinessMoney card={card} />
                        {figures?.nextAction ? <NextAction figures={figures} /> : null}
                        {period &&
                        !check?.filed &&
                        protocolAtLeast(protocol, FINANCE_FOCUSED_REVIEW_MINOR) ? (
                          <Button
                            variant="secondary"
                            wrap
                            label={t('finance.review.period', { period: financePeriod(period, rawLocale) })}
                            onPress={() =>
                              navigation.navigate('FinanceQuestions', { admin, needs: period, back: title })
                            }
                          />
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              ) : (
                <Text size={14} color={theme.colors.mut} style={{ paddingHorizontal: 6 }}>
                  {t('finance.money.none')}
                </Text>
              )}
            </View>

            <View
              style={{
                borderRadius: 16,
                borderWidth: 1,
                borderColor: theme.colors.line,
                backgroundColor: theme.colors.sf,
                overflow: 'hidden',
              }}
            >
              <LinkRow
                Icon={Folder}
                title={t('finance.files')}
                line={t('finance.files.line')}
                onPress={() => navigation.navigate('FinanceFiles', { back: title })}
              />
              <LinkRow
                Icon={ExternalLink}
                title={t('finance.web')}
                line={t('finance.web.line')}
                link
                onPress={() => openFinanceWeb(financeWebPath())}
                last
              />
            </View>
          </View>
        )}
      </ScrollView>
      {snap.sheet}
    </Screen>
  );
}

/**
 * To do at a glance: how many things wait, how many the phone answers, and *Answer questions*; To do on the web when
 * none of them can be answered here.
 */
function TodoCard({
  loading,
  failed,
  waiting,
  here,
  onRetry,
  onAnswer,
  onWeb,
  words,
}: {
  loading: boolean;
  failed: boolean;
  waiting: number;
  here: number;
  onRetry: () => void;
  onAnswer: () => void;
  onWeb: () => void;
  words: Record<'label' | 'count' | 'here' | 'none' | 'answer' | 'failed' | 'web', string>;
}) {
  const theme = useTheme();
  if (loading) return <SkeletonRows count={1} label={words.label} />;
  if (failed) return <ErrorState text={words.failed} onRetry={onRetry} />;
  const some = waiting > 0;
  return (
    <View
      style={{
        borderRadius: 16,
        borderWidth: 1,
        borderColor: theme.colors.line,
        borderLeftWidth: some ? 3 : 1,
        borderLeftColor: some ? theme.colors.warn : theme.colors.line,
        backgroundColor: theme.colors.sf,
        padding: 16,
        gap: 10,
      }}
    >
      <Text size={17} weight={600} accessibilityRole="header">
        {some ? words.count : words.none}
      </Text>
      {some && here > 0 ? (
        <>
          <Text size={14} color={theme.colors.mut}>
            {words.here}
          </Text>
          <Button label={words.answer} onPress={onAnswer} />
        </>
      ) : some ? (
        <Button label={words.web} variant="secondary" onPress={onWeb} />
      ) : null}
    </View>
  );
}

/**
 * A quiet line under To do with its way to the web: what the owner's rules booked lately, which the web lists with
 * *Undo* on each.
 */
function QuietLink({ line, link, onPress }: { line: string; link: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Touchable
      onPress={onPress}
      feedback="wash"
      accessibilityRole="link"
      accessibilityLabel={`${line}. ${link}`}
      style={{ minHeight: 44, justifyContent: 'center', gap: 2, paddingHorizontal: 6, marginTop: -6 }}
    >
      <Text size={13.5} lh={1.45} color={theme.colors.mut}>
        {line}
      </Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Text size={13.5} weight={500} color={theme.colors.ink2}>
          {link}
        </Text>
        <ExternalLink size={14} color={theme.colors.ink2} strokeWidth={1.75} />
      </View>
    </Touchable>
  );
}

function NextAction({ figures }: { figures: FinanceBusinessFigures }) {
  const { t } = useMobileT();
  const { rawLocale } = useI18n();
  const { administrationId: admin, nextAction: action, completeUpTo } = figures;
  const blocker = completeUpTo?.blocker;
  if (!action || action.kind === 'wait_bank' || !blocker) return null;
  const day = 'firstDay' in blocker ? financeDay(blocker.firstDay, rawLocale) : '';
  const label =
    action.kind === 'statement'
      ? t(action.checkBalances ? 'finance.review.balances' : 'finance.review.add', {
          account: 'accountName' in blocker ? (blocker.accountName ?? '') : '',
          from: financeDay(action.from, rawLocale),
          to: financeDay(action.to, rawLocale),
        })
      : t(action.kind === 'payment' ? 'finance.review.payment' : 'finance.review.document', { day });
  const path =
    action.kind === 'statement'
      ? `/finance/import?${new URLSearchParams({ admin, kind: 'camt053', bank: action.bankAccountId, since: action.from, until: action.to })}`
      : action.kind === 'payment'
        ? `/finance/bank?admin=${admin}&payment=${action.bankLineId}`
        : `/finance/documents/${action.dossierId}?admin=${blocker.kind === 'unrouted_documents' ? 'staging' : admin}&from=todo`;
  return <Button variant="quiet" wrap label={label} onPress={() => openFinanceWeb(path)} />;
}

/**
 * One business's money: its name, *Yours to spend* across the card, then the other figures two to a row (a last one on
 * its own takes the whole row), each with what it is from.
 */
function BusinessMoney({ card }: { card: MoneyCard }) {
  const theme = useTheme();
  const rows: MoneyTile[][] = card.spend ? [[card.spend]] : [];
  for (let i = 0; i < card.tiles.length; i += 2) rows.push(card.tiles.slice(i, i + 2));
  return (
    <View
      accessible
      accessibilityLabel={card.label}
      style={{
        borderRadius: 16,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
        overflow: 'hidden',
      }}
    >
      <View style={{ paddingHorizontal: 16, paddingTop: 14, paddingBottom: 12 }}>
        <Text size={16.5} weight={600}>
          {card.name}
        </Text>
        {card.stopped ? (
          <Text size={13} color={theme.colors.mut} style={{ marginTop: 2 }}>
            {card.stopped}
          </Text>
        ) : null}
      </View>
      {rows.map((row) => (
        <View
          key={row.map((tile) => tile.key).join('-')}
          style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: theme.colors.line }}
        >
          {row.map((tile, i) => (
            <View
              key={tile.key}
              style={{
                // Half the card each, so a long line can't push the column between them; one alone takes it all.
                width: row.length > 1 ? '50%' : '100%',
                paddingHorizontal: 16,
                paddingVertical: 12,
                gap: 3,
                borderLeftWidth: i > 0 ? 1 : 0,
                borderLeftColor: theme.colors.line,
              }}
            >
              <Text size={10.5} weight={500} mono tracking={0.06} color={theme.colors.mut}>
                {tile.label.toLocaleUpperCase()}
              </Text>
              <Text
                size={18}
                weight={600}
                mono
                color={
                  tile.tone === 'ok'
                    ? theme.colors.okText
                    : tile.tone === 'warn'
                      ? theme.colors.warnText
                      : theme.colors.ink
                }
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {tile.value}
              </Text>
              {tile.lines.map((line) => (
                <Text
                  key={line.text}
                  size={12.5}
                  lh={1.4}
                  color={line.warn ? theme.colors.warnText : theme.colors.mut}
                >
                  {line.text}
                </Text>
              ))}
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

/** A row to the archive in Files or to Finance on the web. */
function LinkRow({
  Icon,
  title,
  line,
  onPress,
  link = false,
  last = false,
}: {
  Icon: LucideIcon;
  title: string;
  line: string;
  onPress: () => void;
  link?: boolean;
  last?: boolean;
}) {
  const theme = useTheme();
  return (
    <Touchable
      onPress={onPress}
      feedback="wash"
      accessibilityRole={link ? 'link' : 'button'}
      accessibilityLabel={`${title}. ${line}`}
      style={{
        minHeight: 56,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingHorizontal: 16,
        paddingVertical: 10,
        borderBottomWidth: last ? 0 : 1,
        borderBottomColor: theme.colors.line,
      }}
    >
      <Icon size={19} color={theme.colors.ink2} strokeWidth={1.75} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text size={15} weight={500}>
          {title}
        </Text>
        <Text size={12.5} color={theme.colors.mut}>
          {line}
        </Text>
      </View>
      {link ? null : <ChevronRight size={18} color={theme.colors.mut} strokeWidth={1.75} />}
    </Touchable>
  );
}
