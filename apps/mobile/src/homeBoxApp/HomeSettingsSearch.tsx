import { View } from 'react-native';
import { useMobileT } from '../i18n';
import { TextInput } from '../theme/TextInput';
import { useTheme } from '../theme/theme';
import { textMetrics } from '../theme/type';
import { Search, X } from '../ui/icons';
import { Touchable } from '../ui/Touchable';
import { textWidth, useTextRoom } from '../ui/textRoom';

/** The page's sides, the field's own, and the glass with its gap. */
const BESIDE = 32 + 2 + 18 + 29;

/** In-memory filters shared by Home Settings and Connectors. */
export function HomeSettingsSearch({
  query,
  setQuery,
  label,
}: {
  query: string;
  setQuery: (value: string) => void;
  label: string;
}) {
  const { t } = useMobileT();
  const theme = useTheme();
  const room = useTextRoom();
  // A field doesn't wrap its placeholder. Its full name stays what a screen reader says.
  const fits = textWidth(label, 16) * room.scale <= room.width - BESIDE;
  const field = textMetrics({ size: 16, family: 'sans', lineHeight: 1.3 });
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingLeft: 14,
        paddingRight: 4,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.sf,
      }}
    >
      <Search size={19} color={theme.colors.mut} />
      <TextInput
        value={query}
        onChangeText={setQuery}
        accessibilityLabel={label}
        placeholder={fits ? label : t('homeConnect.search')}
        placeholderTextColor={theme.colors.placeholder}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        autoComplete="off"
        importantForAutofill="no"
        returnKeyType="search"
        style={{
          flex: 1,
          minHeight: 48,
          paddingVertical: 10,
          color: theme.colors.ink,
          fontFamily: field.fontFamily,
          fontSize: field.fontSize,
          includeFontPadding: false,
        }}
      />
      {query ? (
        <Touchable
          accessibilityRole="button"
          accessibilityLabel={t('search.searchCopy.clear')}
          onPress={() => setQuery('')}
          feedback="wash"
          style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
        >
          <X size={18} color={theme.colors.mut} />
        </Touchable>
      ) : null}
    </View>
  );
}
