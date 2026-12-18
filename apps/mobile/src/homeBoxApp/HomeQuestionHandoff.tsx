/**
 * What the person reads before Whombat Home opens the website for something only their Whombat can do
 * (docs/decisions/product-apps.md): where it opens, what they do there, that the link carries nothing of theirs, and how
 * they come back. The browser opens only on Open the browser, once the sheet is down.
 */
import { View } from 'react-native';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Button } from '../ui/primitives';
import { Sheet, SheetScrollView, useAfterSheet } from '../ui/sheet';
import type { HomeWebHandoffState } from './questionHost';

export function HomeWebHandoffSheet({ web }: { web: HomeWebHandoffState }) {
  const theme = useTheme();
  const after = useAfterSheet();
  const h = web.handoff;
  if (!h) return null;
  const failed = web.stage === 'failed';
  return (
    <Sheet
      visible={web.stage === 'asking' || failed}
      onClose={web.cancel}
      onDismissed={after.onDismissed}
      label={h.title}
      title={h.title}
    >
      <SheetScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 24 }}
      >
        <View style={{ gap: 10 }} testID="home-web-handoff">
          {h.lines.map((line) => (
            <Text key={line} size={15} lh={1.5}>
              {line}
            </Text>
          ))}
        </View>
        <Text size={14} lh={1.5} color={theme.colors.mut}>
          {h.private}
        </Text>
        <Text size={14} lh={1.5} color={theme.colors.mut}>
          {h.back}
        </Text>
        {failed ? (
          <Text accessibilityLiveRegion="polite" color={theme.colors.warnText}>
            {h.failed}
          </Text>
        ) : null}
        <Button
          label={h.open}
          onPress={() => {
            web.leave();
            after.later(() => void web.open());
          }}
        />
        <Button variant="secondary" label={h.cancel} onPress={web.cancel} />
      </SheetScrollView>
    </Sheet>
  );
}
