/** The owner's private suggestions, beside New routine. Saving always goes through Home's draft review. */
import type { HomeViewOptions } from '@whombat/client/home-box';
import { type HomeSuggestionsCard, useHomeSuggestions } from '@whombat/client/home-box-app/react';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  History,
  Lightbulb,
  LockKeyhole,
  RefreshCw,
} from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import { HouseholdActions, HouseholdButton, HouseholdSheet, HouseholdText } from './householdParts';
import { HomeDraftOperationsCard } from './operationReview';
import { HomeCard, HomeIconTile } from './parts';
import type { HomeRulesHere } from './rulesHere';

type Open = (rule: string) => void;

export function HomeSuggestions({
  rules,
  o,
  open,
}: {
  rules: HomeRulesHere;
  o: HomeViewOptions;
  open: Open;
}) {
  const { colors } = useTheme();
  const card = useHomeSuggestions(rules.scope, o);
  if (!card) return null;
  const { w, expanded, lead, busy, enabled, preview, saved } = card;
  const Chevron = expanded ? ChevronUp : ChevronDown;
  return (
    <HomeCard>
      <Touchable
        accessibilityLabel={[w.title, lead].join('. ')}
        accessibilityState={{ expanded }}
        onPress={card.toggle}
        feedback="wash"
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          paddingVertical: 14,
          paddingHorizontal: 16,
          minHeight: 48,
        }}
      >
        <HomeIconTile icon={Lightbulb} size={34} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text size={14.5} weight={600}>
            {w.title}
          </Text>
          <Text size={13} lh={1.4} color={colors.mut}>
            {lead}
          </Text>
        </View>
        <Chevron size={18} color={colors.mut} />
      </Touchable>
      {expanded ? (
        <>
          <View style={{ gap: 10, paddingHorizontal: 16, paddingBottom: 14 }}>
            {enabled === false ? (
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <LockKeyhole size={16} color={colors.mut} style={{ marginTop: 2 }} />
                <Text size={14} lh={1.45} color={colors.ink2} style={{ flex: 1 }}>
                  {w.privacy}
                </Text>
              </View>
            ) : null}
            {enabled !== undefined ? (
              <Text size={14} lh={1.45} color={colors.ink2}>
                {w.control}
              </Text>
            ) : null}
            {enabled !== undefined || card.error ? (
              <HouseholdActions top={0}>
                {enabled !== undefined ? (
                  <HouseholdButton
                    grow
                    kind={enabled ? 'plain' : 'primary'}
                    label={enabled ? w.disable : w.enable}
                    disabled={busy}
                    onPress={card.setEnabled}
                  />
                ) : null}
                {enabled || card.error ? (
                  <HouseholdButton
                    grow
                    icon={RefreshCw}
                    label={card.refreshLabel}
                    disabled={busy}
                    onPress={card.refresh}
                  />
                ) : null}
              </HouseholdActions>
            ) : null}
            <View accessibilityLiveRegion="polite" style={{ gap: 6 }}>
              {card.error ? (
                <Text size={14} lh={1.45} color={colors.warnText}>
                  {card.error}
                </Text>
              ) : null}
              {card.notice ? (
                <Text size={14} lh={1.45} color={colors.ink2}>
                  {card.notice}
                </Text>
              ) : null}
              {saved ? (
                <HouseholdButton label={w.open} icon={ArrowRight} after onPress={() => open(saved)} />
              ) : null}
              {enabled && !card.rows.length && !card.notice && !card.partial ? (
                <Text size={14} lh={1.45} color={colors.mut}>
                  {w.none}
                </Text>
              ) : null}
              {card.partial ? (
                <Text size={14} lh={1.45} color={colors.warnText}>
                  {w.partial}
                </Text>
              ) : null}
            </View>
          </View>
          {card.rows.map((row) => (
            <Suggestion key={row.id} card={card} row={row} open={open} />
          ))}
        </>
      ) : null}
      {preview ? (
        <HouseholdSheet
          visible
          icon={Lightbulb}
          title={preview.draft.name}
          close={w.cancel}
          onClose={card.cancel}
          actions={
            <>
              <HouseholdButton grow label={w.cancel} disabled={busy} onPress={card.cancel} />
              {card.save ? (
                <HouseholdButton
                  grow
                  kind="primary"
                  label={busy ? w.saving : w.save}
                  disabled={busy}
                  onPress={card.save}
                />
              ) : null}
            </>
          }
        >
          <View style={{ gap: 12, marginTop: 14 }}>
            <HouseholdText text={preview.draft.says} />
            <HomeDraftOperationsCard
              rules={rules}
              state={preview.review}
              again={() => card.review(preview.id)}
              locale={o.locale ?? null}
            />
            {card.save ? <HouseholdText text={w.confirm} /> : null}
          </View>
        </HouseholdSheet>
      ) : null}
    </HomeCard>
  );
}

function Suggestion({
  row,
  card,
  open,
}: {
  row: HomeSuggestionsCard['rows'][number];
  card: HomeSuggestionsCard;
  open: Open;
}) {
  const { colors, radii } = useTheme();
  const { w, busy } = card;
  const { replay, rule } = row;
  return (
    <View style={{ padding: 16, gap: 8, borderTopColor: colors.line, borderTopWidth: 1 }}>
      <Text size={13} lh={1.4} color={colors.mut}>
        {row.kind} · {row.evidence}
      </Text>
      <Text size={17} lh={1.3} weight={700} accessibilityRole="header">
        {row.title}
      </Text>
      <Text size={14.5} lh={1.45} color={colors.ink2}>
        {row.explanation}
      </Text>
      <Text size={14.5} lh={1.45} weight={600}>
        {row.change}
      </Text>
      {replay ? (
        <View style={{ padding: 12, gap: 6, backgroundColor: colors.sf2, borderRadius: radii.button }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <History size={16} color={colors.ink2} />
            <Text size={14} lh={1.4} weight={600} style={{ flex: 1 }}>
              {replay.title}
            </Text>
          </View>
          <Text size={14} lh={1.45} color={colors.ink2}>
            {replay.result}
          </Text>
          {replay.caution ? (
            <Text size={14} lh={1.45} color={colors.warnText}>
              {replay.caution}
            </Text>
          ) : null}
        </View>
      ) : null}
      <HouseholdActions top={4}>
        {row.canDraft ? (
          <HouseholdButton
            grow
            kind="primary"
            label={w.review}
            spoken={`${w.review} · ${row.title}`}
            disabled={busy}
            onPress={() => card.review(row.id)}
          />
        ) : null}
        {rule ? (
          <HouseholdButton
            grow
            label={w.open}
            spoken={`${w.open} · ${row.title}`}
            icon={ArrowRight}
            after
            onPress={() => open(rule)}
          />
        ) : null}
        <HouseholdButton
          grow
          label={w.dismiss}
          spoken={`${w.dismiss} · ${row.title}`}
          disabled={busy}
          onPress={() => card.dismiss(row.id)}
        />
      </HouseholdActions>
    </View>
  );
}
