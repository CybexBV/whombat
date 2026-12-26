/** The owner's private check on Rooms, independent of the count of offline devices. */
import type { HomeViewOptions } from '@whombat/client/home-box';
import { type HomeDoctorCard, useHomeDoctor } from '@whombat/client/home-box-app/react';
import { View } from 'react-native';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  Clock3,
  RefreshCw,
} from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import { HomeCard, HomeIconTile } from './parts';

const button = {
  flexDirection: 'row',
  alignItems: 'center',
  gap: 12,
  paddingVertical: 14,
  paddingHorizontal: 16,
  minHeight: 48,
} as const;

export function HomeDoctor({ o }: { o: HomeViewOptions }) {
  const card = useHomeDoctor(useHomeBoxScope(), o);
  const { colors } = useTheme();
  if (!card) return null;
  const { w, expanded, lead, view } = card;
  const Chevron = expanded ? ChevronUp : ChevronDown;
  return (
    <HomeCard>
      <Touchable
        accessibilityLabel={[w.title, lead].join('. ')}
        accessibilityState={{ expanded }}
        feedback="wash"
        onPress={card.toggle}
        style={button}
      >
        <HomeIconTile icon={Activity} size={34} />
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
          <View accessibilityLiveRegion="polite" style={{ paddingHorizontal: 16 }}>
            {view?.warnings.map((line) => (
              <Text key={line} size={13.5} lh={1.45} color={colors.warnText} style={{ marginBottom: 10 }}>
                {line}
              </Text>
            ))}
            {card.progress && !card.selected ? (
              <Text size={14} color={colors.ink2} style={{ marginBottom: 10 }}>
                {card.progress}
              </Text>
            ) : null}
            {view?.clear && !card.progress ? (
              <Text size={14} color={colors.okText} style={{ marginBottom: 10 }}>
                {w.none}
              </Text>
            ) : null}
          </View>
          {card.refreshHere ? (
            <View style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
              <Refresh card={card} />
            </View>
          ) : null}
          {view?.rows.map((row) => (
            <Incident key={row.id} row={row} card={card} />
          ))}
        </>
      ) : null}
    </HomeCard>
  );
}

function Refresh({ card }: { card: HomeDoctorCard }) {
  const { colors } = useTheme();
  return (
    <View style={{ alignItems: 'flex-start', gap: 6 }}>
      <Touchable
        accessibilityLabel={card.refreshLabel}
        disabled={card.reading}
        onPress={card.refresh}
        feedback="wash"
        ringRadius={10}
        style={{
          ...button,
          gap: 7,
          paddingVertical: 6,
          paddingHorizontal: 14,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: colors.line2,
        }}
      >
        <RefreshCw size={16} color={colors.ink2} />
        <Text size={14} weight={600} style={{ flexShrink: 1 }}>
          {card.refreshLabel}
        </Text>
      </Touchable>
      <Text size={13} lh={1.4} color={colors.mut} accessibilityLiveRegion="polite">
        {card.selected && card.progress ? card.progress : card.w.readOnly}
      </Text>
    </View>
  );
}

type Row = NonNullable<HomeDoctorCard['view']>['rows'][number];
const mark = { open: CircleAlert, watching: Clock3, recovered: CircleCheck };

function Incident({ row, card }: { row: Row; card: HomeDoctorCard }) {
  const { colors } = useTheme();
  const { w } = card;
  const expanded = card.selected === row.id;
  const Chevron = expanded ? ChevronUp : ChevronDown;
  const Status = mark[row.status];
  const color =
    row.status === 'open' ? colors.warnText : row.status === 'recovered' ? colors.okText : colors.ink2;
  return (
    <View style={{ borderTopWidth: 1, borderColor: colors.line }}>
      <Touchable
        accessibilityLabel={[row.title, row.label, row.detail].join('. ')}
        accessibilityState={{ expanded }}
        disabled={card.reading}
        onPress={() => card.select(row.id)}
        feedback="wash"
        style={button}
      >
        <View style={{ flex: 1, gap: 4 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
            <Status size={15} color={color} />
            <Text size={13} weight={600} color={color} style={{ flexShrink: 1 }}>
              {row.label}
            </Text>
          </View>
          <Text size={14.5} lh={1.35} weight={600}>
            {row.title}
          </Text>
          <Text size={13} lh={1.4} color={colors.mut}>
            {row.detail}
          </Text>
        </View>
        <Chevron size={18} color={colors.mut} />
      </Touchable>
      {expanded ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 12 }}>
          <Text size={14} lh={1.5} color={colors.ink2}>
            {row.explanation}
          </Text>
          <View style={{ gap: 4 }}>
            <Text size={14} weight={600} accessibilityRole="header">
              {w.evidence}
            </Text>
            <Text size={13} color={colors.mut}>
              {row.first}
            </Text>
            {row.evidence.length ? (
              row.evidence.map((line) => (
                <Text key={line} size={14} lh={1.5} color={colors.ink2}>{`• ${line}`}</Text>
              ))
            ) : (
              <Text size={14} color={colors.ink2}>
                {w.noEvidence}
              </Text>
            )}
          </View>
          <View style={{ gap: 4 }}>
            <Text size={14} weight={600} accessibilityRole="header">
              {w.impact}
            </Text>
            <Text size={14} lh={1.5} color={colors.ink2}>
              {row.impact}
            </Text>
          </View>
          <View style={{ padding: 14, gap: 12, borderRadius: 10, backgroundColor: colors.sf2 }}>
            {row.steps.length ? (
              <View style={{ gap: 4 }}>
                <Text size={14} weight={600} accessibilityRole="header">
                  {w.steps}
                </Text>
                {row.steps.map((line, index) => (
                  <Text key={line} size={14} lh={1.5} color={colors.ink2}>{`${index + 1}. ${line}`}</Text>
                ))}
              </View>
            ) : null}
            <View style={{ gap: 4 }}>
              <Text size={14} weight={600} accessibilityRole="header">
                {w.verify}
              </Text>
              <Text size={14} lh={1.5} color={colors.ink2}>
                {row.verification}
              </Text>
            </View>
            <Refresh card={card} />
          </View>
        </View>
      ) : null}
    </View>
  );
}
