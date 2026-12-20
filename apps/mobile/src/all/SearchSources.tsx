/** The same sources as web Search. A home opens in its own app or browser page. */
import type { HomeSearchResult, SearchSource } from '@whombat/client/unified';
import { View } from 'react-native';
import { useMobileT } from '../i18n';
import { openHomeProduct } from '../managed/homeProductLink';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { HomeMark } from '../ui/HomeMark';
import { ChevronRight } from '../ui/icons';
import { SHELL_TARGET } from '../ui/places';
import { Touchable } from '../ui/Touchable';
import { Mark } from '../ui/whombatButton';
import type { HomeInbox } from './homes';

export function SearchSources({
  filters,
  source,
  onChoose,
}: {
  filters: readonly SearchSource[];
  source: string | null;
  onChoose: (filter: SearchSource) => void;
}) {
  const { colors, radii } = useTheme();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
      {filters.map((filter) => {
        const active = source === filter.key;
        return (
          <Touchable
            key={filter.key ?? 'all'}
            onPress={() => onChoose(filter)}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={filter.label}
            feedback={active ? 'fade' : 'wash'}
            ringRadius={radii.pill}
            style={{
              minWidth: SHELL_TARGET,
              minHeight: SHELL_TARGET,
              maxWidth: '100%',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              paddingHorizontal: 13,
              paddingVertical: 7,
              borderRadius: radii.pill,
              borderWidth: 1,
              borderColor: active ? colors.btn : colors.line2,
              backgroundColor: active ? colors.btn : 'transparent',
            }}
          >
            {filter.kind === 'home' ? (
              <HomeMark size={22} />
            ) : filter.kind === 'whombat' ? (
              <Mark device={filter.device} name={filter.name} accent={filter.accent ?? null} size={22} soft />
            ) : null}
            <Text
              size={14}
              weight={500}
              color={active ? colors.btnfg : colors.ink}
              numberOfLines={1}
              style={{ flexShrink: 1 }}
            >
              {filter.name}
            </Text>
          </Touchable>
        );
      })}
    </View>
  );
}

export function HomeSearchRow({
  result,
  first,
  openDoor,
}: {
  result: HomeSearchResult;
  first: boolean;
  openDoor: HomeInbox['openDoor'];
}) {
  const { t } = useMobileT();
  const { colors } = useTheme();
  const { box, page, title, line } = result;
  return (
    <Touchable
      onPress={() => (page === 'home' ? openHomeProduct({ screen: 'box', box }) : openDoor(box, page))}
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${line}`}
      accessibilityHint={t('homeInbox.doorHint')}
      feedback="wash"
      ringRadius={0}
      style={{
        minHeight: Math.max(60, SHELL_TARGET),
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
        paddingVertical: 12,
        paddingLeft: 16,
        paddingRight: 12,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: colors.line,
      }}
    >
      <HomeMark size={22} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text size={16} weight={600} lh={1.3}>
          {title}
        </Text>
        <Text size={13} lh={1.35} color={colors.mut}>
          {line}
        </Text>
      </View>
      <ChevronRight size={16} color={colors.mut} strokeWidth={1.75} />
    </Touchable>
  );
}
