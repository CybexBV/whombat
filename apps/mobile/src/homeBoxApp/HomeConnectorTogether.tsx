/** What came of adding several devices at once: a line for each, and the way on for one that still needs something. */
import type { ConnectorDirectoryFound } from '@whombat/client/home-box-app';
import { connectionsWords, connectorPageWords } from '@whombat/client/home-box-app';
import { ActivityIndicator, View } from 'react-native';
import { useI18n, useMobileT } from '../i18n';
import { HomeCard } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Check, CircleAlert } from '../ui/icons';
import { Button } from '../ui/primitives';
import type { AddTogether, Together } from './addTogether';
import type { DirectoryControls } from './connectorControls';
import { LogoTile } from './connectorLook';

export function TogetherCard({
  batch,
  together,
  controls,
  look = true,
}: {
  batch: Together;
  together: AddTogether;
  controls: DirectoryControls;
  /** The way to the connector's page, where this isn't that page. */
  look?: boolean;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t, tp } = useMobileT();
  const { d, choose, show } = controls;
  const family = d.families.find((f) => f.id === batch.family);
  const added = batch.rows.filter((row) => row.is === 'added').length;
  const all = batch.rows.length;
  const summary = batch.busy
    ? t('homeConnect.adding')
    : added === all
      ? tp('homeConnect.added', added)
      : added
        ? t('homeConnect.addedSome', { added: String(added), of: String(all) })
        : t('homeConnect.addedNone');
  // What Home knows of it now: the address or the need may have changed since the press.
  const again = (id: string): ConnectorDirectoryFound | undefined =>
    [...(family?.found ?? []), ...d.found].find((f) => f.item.id === id && f.action);
  return (
    <HomeCard>
      <View style={{ padding: 16, gap: 12 }} testID="connector-together">
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <LogoTile logo={batch.logo} size={44} />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text size={16} weight={600} lh={1.3}>
              {batch.name}
            </Text>
            <Text
              size={14}
              lh={1.4}
              color={!batch.busy && added === all ? theme.colors.okText : theme.colors.mut}
              accessibilityLiveRegion="polite"
            >
              {summary}
            </Text>
          </View>
          {batch.busy ? <ActivityIndicator color={theme.colors.brand} /> : null}
        </View>
        {batch.rows.map(({ item, is, text }) => {
          const next = is === 'needs' || is === 'failed' ? again(item.id) : undefined;
          const said = is === 'added' ? t('homeConnect.addedOne') : text;
          return (
            <View
              key={item.id}
              style={{
                flexDirection: 'row',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 10,
                borderTopWidth: 1,
                borderTopColor: theme.colors.line,
                paddingTop: 10,
              }}
            >
              <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                {is === 'added' ? (
                  <Check size={18} color={theme.colors.ok} strokeWidth={2.25} />
                ) : is === 'waiting' ? (
                  <View style={{ width: 18 }} />
                ) : (
                  <CircleAlert size={18} color={theme.colors.warnText} strokeWidth={1.9} />
                )}
              </View>
              <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 150, minWidth: 0, gap: 1 }}>
                <Text size={15} weight={500} lh={1.35}>
                  {item.name}
                </Text>
                {said ? (
                  <Text
                    size={13.5}
                    lh={1.4}
                    color={
                      is === 'added'
                        ? theme.colors.mut
                        : is === 'waiting'
                          ? theme.colors.mut
                          : theme.colors.warnText
                    }
                  >
                    {said}
                  </Text>
                ) : null}
              </View>
              {next?.action && !batch.busy ? (
                <Button
                  variant="secondary"
                  label={t('homeConnect.onItsOwn')}
                  accessibilityLabel={`${t('homeConnect.onItsOwn')}: ${item.name}`}
                  onPress={() => {
                    if (next.action) choose(next.action, family);
                  }}
                  style={{ paddingHorizontal: 14 }}
                />
              ) : null}
            </View>
          );
        })}
        {batch.busy ? null : (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {look && family ? (
              <Button
                label={connectorPageWords(rawLocale).button.look}
                accessibilityLabel={`${connectorPageWords(rawLocale).button.look}: ${batch.name}`}
                onPress={() => show(family)}
                style={{ flexGrow: 1 }}
              />
            ) : null}
            <Button
              variant="secondary"
              label={connectionsWords(rawLocale).next.done}
              onPress={together.clear}
              style={{ flexGrow: 1 }}
            />
          </View>
        )}
      </View>
    </HomeCard>
  );
}
