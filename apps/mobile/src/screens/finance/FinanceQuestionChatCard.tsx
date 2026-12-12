/**
 * A Finance question under the assistant's message in the owner's Chat (docs/decisions/finance.md, “Finance questions
 * in Chat: the phone card”). The message's words ask it; the card is To do's own question, read live by its key
 * (`card.entry`), with the same buttons and the same answers as Finance's questions one at a time, and the documents it
 * is about (`card.dossierIds`), each opening its original. Once To do no longer holds it, it is a calm “Answered” with
 * the documents still there. Drawn only while the phone shows Finance (the owner, Finance on); elsewhere the words alone.
 */
import { useQueries } from '@tanstack/react-query';
import { useWhombat } from '@whombat/client/react';
import { api, type FinanceQuestionCard } from '@whombat/core';
import { useMemo, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useBurrowBase } from '../../data/BurrowProvider';
import {
  chatQuestionState,
  documentsShown,
  listShownBelow,
  type QuestionDocumentRow,
  questionDocumentRow,
} from '../../data/financeChatQuestion';
import type { AnswerButton, QuestionCard } from '../../data/financeQuestions';
import { usePhoneFinance } from '../../data/usePhoneFinance';
import { useI18n, useMobileT } from '../../i18n';
import { reviewWebPath } from '../../navigation/financeLinks';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Check, ChevronDown, FileText } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { Touchable } from '../../ui/Touchable';
import { openFinanceWeb } from './FinanceScreen';
import { QuestionFrame, QuestionView } from './QuestionView';
import { useFinanceAnswer, useFinanceQuestionCards, useQuickAnswers } from './useFinanceAnswer';
import { useOpenFinanceDocument } from './useOpenFinanceDocument';

const f = api.finance;

export function FinanceQuestionChatCard({ card }: { card: FinanceQuestionCard }) {
  const on = usePhoneFinance();
  return on ? <ChatQuestion card={card} /> : null;
}

function ChatQuestion({ card }: { card: FinanceQuestionCard }) {
  const theme = useTheme();
  const { t } = useMobileT();
  // A question asked in a thread kept to a business or VAT period is read as To do shows that selection.
  const { todo, cards, paymentGroups, loading, failed, retry } = useFinanceQuestionCards({
    admin: card.scope?.administrationId,
    needs: card.scope?.period,
  });
  const state = useMemo(
    () =>
      loading || failed || !todo.data ? null : chatQuestionState(card.entry, todo.data, cards, paymentGroups),
    [loading, failed, todo.data, card.entry, cards, paymentGroups],
  );
  /** The box's offer to answer the others the same way, after an answer here: asked in place of the question. */
  const [offer, setOffer] = useState<QuestionCard | null>(null);
  const [more, setMore] = useState(false);
  const [remember, setRemember] = useState(false);
  /** The button last answered here: held while To do is read again, so the question isn't pressed twice. */
  const [pressed, setPressed] = useState<string | null>(null);
  const live = state?.state === 'live' ? state.card : null;
  const shown = useQuickAnswers(offer ?? live);
  const answer = useFinanceAnswer({ items: todo.data?.items ?? [], paymentGroups });
  const busy = answer.busy ?? (pressed && todo.isFetching && !offer ? pressed : null);

  const webTarget = (path: string) => reviewWebPath(path, card.scope?.administrationId, card.scope?.period);
  const press = (asked: QuestionCard, button: AnswerButton) =>
    answer.press(
      asked,
      button.answer.kind === 'web'
        ? { ...button, answer: { kind: 'web', path: webTarget(button.answer.path) } }
        : button,
      remember,
      (next) => {
        setMore(false);
        setRemember(false);
        setOffer(
          card.scope?.period && (next?.kind === 'same_way' || next?.kind === 'same_supplier') ? null : next,
        );
        setPressed(button.id);
      },
    );

  const documents = <QuestionDocuments dossierIds={card.dossierIds} />;

  if (shown)
    return (
      <View style={{ gap: 8 }}>
        <QuestionView
          card={shown}
          busy={busy}
          more={more}
          remember={remember}
          onRemember={setRemember}
          onMore={() => setMore((m) => !m)}
          onPress={(button) => void press(shown, button)}
          // An offer is about the supplier's other invoices, not these.
          about={offer ? null : documents}
          showList={!!offer || !listShownBelow(shown, card.dossierIds)}
        />
        {/* What the buttons don't answer (a form) is on the web; an offer is answered here or not at all. */}
        {shown.native && !offer ? (
          <Button
            label={shown.webLabel ?? t('finance.q.openWeb')}
            variant="quiet"
            wrap
            onPress={() => openFinanceWeb(webTarget(shown.web))}
            accessibilityHint={shown.title}
          />
        ) : null}
      </View>
    );

  return (
    <QuestionFrame>
      {state?.state === 'answered' ? (
        <View
          accessible
          accessibilityRole="header"
          style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 24 }}
        >
          <Check size={18} color={theme.colors.ok} strokeWidth={2} />
          <Text size={15.5} weight={600}>
            {t('finance.chat.answered')}
          </Text>
        </View>
      ) : state?.state === 'web' ? (
        <Text size={14} lh={1.45} color={theme.colors.mut}>
          {t('finance.chat.web')}
        </Text>
      ) : failed ? (
        <RetryLine text={t('finance.chat.failed')} onRetry={retry} />
      ) : (
        <Text size={14} lh={1.45} color={theme.colors.mut}>
          {t('finance.chat.loading')}
        </Text>
      )}
      {documents}
      {state?.state === 'web' ? (
        <Button
          label={t('finance.q.openWeb')}
          variant="secondary"
          wrap
          onPress={() => openFinanceWeb(webTarget(state.path))}
        />
      ) : null}
    </QuestionFrame>
  );
}

/** One quiet line saying what didn't load, with *Try again* beside it. */
function RetryLine({ text, onRetry }: { text: string; onRetry: () => void }) {
  const theme = useTheme();
  const { tClient } = useI18n();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <Text size={14} lh={1.45} color={theme.colors.mut} style={{ flex: 1 }}>
        {text}
      </Text>
      <Touchable
        onPress={onRetry}
        feedback="wash"
        ringRadius={10}
        accessibilityLabel={tClient('settings.retry')}
        accessibilityHint={text}
        style={{
          minHeight: 44,
          minWidth: 44,
          justifyContent: 'center',
          paddingHorizontal: 8,
          borderRadius: 10,
        }}
      >
        <Text size={14} weight={600} color={theme.colors.ink}>
          {tClient('settings.retry')}
        </Text>
      </Touchable>
    </View>
  );
}

/**
 * The documents the question is about, read with Finance's dossier read: who it is from, its day and number, its
 * amount, each opening its original. The first five, then “Show all {n}”.
 */
function QuestionDocuments({ dossierIds }: { dossierIds: readonly string[] }) {
  const theme = useTheme();
  const { slug } = useBurrowBase();
  const { queries } = useWhombat();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const [all, setAll] = useState(false);
  const { ids, more } = documentsShown(dossierIds, all);
  const reads = useQueries({
    queries: ids.map((dossierId) => ({
      ...queries.endpoint(f.dossiersGet, { params: { burrow: slug, dossierId } }),
      retry: false,
      staleTime: 30_000,
    })),
  });
  const { opening, open } = useOpenFinanceDocument();
  if (!dossierIds.length) return null;
  const rows = reads.flatMap((r) => (r.data ? [questionDocumentRow(r.data.dossier, rawLocale)] : []));
  const waiting = reads.some((r) => r.isLoading);
  const failed = reads.filter((r) => r.error && !r.data);
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line }}>
      {rows.map((row) => (
        <DocumentRow
          key={row.dossierId}
          row={row}
          busy={!!row.original && opening === row.original.id}
          onOpen={() => {
            if (row.original) open(row.original);
          }}
        />
      ))}
      {waiting && !rows.length ? (
        <Text size={13.5} color={theme.colors.mut} style={{ paddingVertical: 12 }}>
          {t('finance.chat.documentsLoading')}
        </Text>
      ) : null}
      {failed.length ? (
        <RetryLine
          text={t('finance.chat.documentsFailed')}
          onRetry={() => {
            for (const read of failed) void read.refetch();
          }}
        />
      ) : null}
      {more ? (
        <Touchable
          onPress={() => setAll(true)}
          feedback="wash"
          accessibilityLabel={t('finance.chat.showAll', { n: dossierIds.length })}
          accessibilityState={{ expanded: false }}
          style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6 }}
        >
          <Text size={13.5} weight={500} color={theme.colors.ink2}>
            {t('finance.chat.showAll', { n: dossierIds.length })}
          </Text>
          <ChevronDown size={14} color={theme.colors.ink2} strokeWidth={1.75} />
        </Touchable>
      ) : null}
    </View>
  );
}

/** A document: who it is from, its day and number, its amount; a tap opens its original through the share sheet. */
function DocumentRow({ row, busy, onOpen }: { row: QuestionDocumentRow; busy: boolean; onOpen: () => void }) {
  const theme = useTheme();
  const { t } = useMobileT();
  return (
    <Touchable
      onPress={onOpen}
      disabled={!row.original}
      feedback="wash"
      accessibilityLabel={row.label}
      {...(row.original ? { accessibilityHint: t('screens.opens-the-share-sheet') } : {})}
      accessibilityState={{ busy, disabled: !row.original }}
      style={{
        minHeight: 44,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingVertical: 8,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.line,
      }}
    >
      <FileText size={16} color={theme.colors.mut} strokeWidth={1.75} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text size={14} weight={500} numberOfLines={1}>
          {row.name}
        </Text>
        {row.note ? (
          <Text size={12.5} color={theme.colors.mut} numberOfLines={1}>
            {row.note}
          </Text>
        ) : null}
      </View>
      {busy ? (
        <ActivityIndicator size="small" color={theme.colors.mut} />
      ) : row.amount ? (
        <Text size={14} mono>
          {row.amount}
        </Text>
      ) : null}
    </Touchable>
  );
}
