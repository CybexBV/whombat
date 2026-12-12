/** Keep an inspected batch to the versions the owner saw, including each payment following a draft. */
import type { FinanceTodoItem } from '@whombat/core';
import { useState } from 'react';
import { Switch, View } from 'react-native';
import { bookAllCount, bookAllSteps, type QuestionCard } from '../../data/financeQuestions';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';
import { switchColors } from '../../ui/switchColors';

export function useReadySelection(
  active: QuestionCard | null,
  cards: QuestionCard[],
  items: readonly FinanceTodoItem[],
) {
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const theme = useTheme();
  const [chosen, setChosen] = useState<ReadonlySet<string> | null>(null);
  const [expanded, setExpanded] = useState(false);
  if (!active?.answers.some((b) => b.answer.kind === 'book_all'))
    return { card: active, items, picker: () => null };
  const steps = bookAllSteps(items, rawLocale);
  const signatures = new Map(steps.map((step) => [step.key, JSON.stringify([step.proposal, step.after])]));
  const included = (key: string) => !chosen || chosen.has(signatures.get(key) ?? '');
  const selected = steps.filter((s) => included(s.key));
  const count = bookAllCount(selected);
  const card = {
    ...active,
    // While choosing a batch, leave one clear action. The single Book button acts on the
    // current invoice, which the owner may just have left out.
    answers: active.answers
      .filter((b) => !expanded || b.answer.kind === 'book_all')
      .map((b) =>
        b.answer.kind === 'book_all'
          ? {
              ...b,
              disabled: count === 0,
              label: t(
                selected.length === steps.length ? 'finance.ready.bookAll' : 'finance.ready.bookSome',
                {
                  n: count,
                },
              ),
            }
          : b,
      ),
  };
  const picker = (busy: boolean) => (
    <View style={{ gap: 6 }}>
      <Button
        label={t(expanded ? 'finance.ready.close' : 'finance.ready.choose')}
        variant="quiet"
        accessibilityState={{ expanded }}
        disabled={busy}
        onPress={() => {
          if (!chosen) setChosen(new Set(signatures.values()));
          setExpanded(!expanded);
        }}
      />
      {expanded
        ? steps.map((s) => {
            const row = cards.find((c) => c.key === s.key);
            const id = signatures.get(s.key) ?? '';
            const label = [s.name, row?.amount, s.after.length ? t('finance.ready.payment') : null]
              .filter(Boolean)
              .join(' · ');
            const on = included(s.key);
            return (
              <View
                key={s.key}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 }}
              >
                <Text size={14} style={{ flex: 1 }}>
                  {label}
                </Text>
                <Switch
                  value={on}
                  accessibilityLabel={label}
                  accessibilityRole="switch"
                  disabled={busy}
                  style={{ minHeight: 44 }}
                  {...switchColors(theme, on)}
                  onValueChange={(value) =>
                    setChosen((current) => {
                      const next = new Set(current);
                      if (value) next.add(id);
                      else next.delete(id);
                      return next;
                    })
                  }
                />
              </View>
            );
          })
        : null}
    </View>
  );
  return { card, items: items.filter((i) => included(i.key)), picker };
}
