/**
 * One of Finance's questions as a card (docs/decisions/finance.md, “Finance on the phone”): what it is, its title and
 * amount, the facts, what it lists, the question and an answer button each. Drawn the same in Finance's questions one at
 * a time (`FinanceQuestionsScreen`) and under the assistant's message in Chat (`FinanceQuestionChatCard`), so a question
 * looks and answers alike in both places.
 */
import type { ReactNode } from 'react';
import { useState } from 'react';
import { Switch, View } from 'react-native';
import type { AnswerButton, ListedRow, QuestionCard } from '../../data/financeQuestions';
import { useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { ChevronDown } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { switchColors } from '../../ui/switchColors';
import { Touchable } from '../../ui/Touchable';

/** The frame every question card has: a quiet surface with a line around it. */
export function QuestionFrame({ children }: { children: ReactNode }) {
  const theme = useTheme();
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
      {children}
    </View>
  );
}

/** One card: what it is, its title and amount, the facts, the question, and an answer button each (44 tall or more). */
export function QuestionView({
  card,
  busy,
  more,
  remember,
  onRemember,
  onMore,
  onPress,
  about = null,
  showList = true,
}: {
  card: QuestionCard;
  busy: string | null;
  more: boolean;
  /** “Also for new payments from {party}” ticked on this card. */
  remember: boolean;
  onRemember: (on: boolean) => void;
  onMore: () => void;
  onPress: (button: AnswerButton) => void;
  /** What the question is about, drawn after the facts and before the question (Chat's documents). */
  about?: ReactNode;
  /** False where `about` already lists what the card would list. */
  showList?: boolean;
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
    <QuestionFrame>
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
      {showList && card.list?.length ? (
        <ListedRows key={card.key} list={card.list} more={card.listMore} all={card.listAll} />
      ) : null}
      {about}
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
    </QuestionFrame>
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
