/**
 * What a button does, on its device's page (Home API 2.54): each button of the device with the automations it starts, a
 * new automation that starts on it, and its name; a scene key also names its scene numbers. Only for owners and admins
 * of a Home box that speaks it; every other device's page stays as it was.
 */
import {
  type HomeButtonRow,
  type HomeViewOptions,
  homeButtonKey,
  homeButtonStart,
  homePressText,
  homeRuleEditorWords,
  homeSince,
} from '@whombat/client/home-box';
import { fillWords } from '@whombat/client/home-box-app';
import {
  useHomeButtonName,
  useHomeButtonStartGive,
  useHomeDeviceButtons,
  useHomeRules,
} from '@whombat/client/home-box-app/react';
import { useState } from 'react';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormField } from '../../ui/formField';
import { CircleDot, Pencil, Plus } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { Sheet, SheetScrollView } from '../../ui/sheet';
import type { EW } from './HomeRuleEditorInputs';
import { HomeCard, HomeCardHead, HomeRow, HomeSmallButton } from './parts';
import { HomeEditorButton } from './rules';
import { type HomeRulesHere, type HomeRulesNavigation, useHomeRulesHere } from './rulesHere';

type Naming = { row: HomeButtonRow; scene: number | null; name: string };

export function HomeButtonCard({
  device,
  back,
  navigation,
  o,
}: {
  device: string;
  back: string;
  navigation: HomeRulesNavigation;
  o: HomeViewOptions;
}) {
  const r = useHomeRulesHere();
  const theme = useTheme();
  const w = homeRuleEditorWords(o.locale);
  const give = useHomeButtonStartGive(r?.scope.box);
  const rows = useHomeDeviceButtons(r?.app ?? null, r?.minor, !!r?.may, device);
  const rules = useHomeRules(r?.app ?? null, { enabled: !!r?.may && !!rows?.length });
  const [naming, setNaming] = useState<Naming | null>(null);
  if (!r?.may || !rows?.length) return null;
  const homeBox = r.scope.box;
  const ruleName = (rule: string) => rules.data?.rules.find((x) => x.rule === rule)?.name ?? '…';
  return (
    <HomeCard>
      <HomeCardHead icon={CircleDot} title={w.page.title} sub={w.page.sub} />
      {rows.map((row) => (
        <View
          key={homeButtonKey(row.button)}
          style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, paddingBottom: 6 }}
          testID={`home-button-${row.button.value}`}
        >
          <HomeRow
            first
            name={row.name}
            note={
              row.last
                ? fillWords(w.page.last, {
                    when: homeSince(row.last.at, o),
                    how: homePressText(row.last.press, w, row),
                  })
                : w.page.never
            }
          />
          {row.rules.length ? (
            row.rules.map((rule) => (
              <HomeRow
                key={rule}
                first
                plainName
                name={ruleName(rule)}
                onPress={() => navigation.push('HomeRule', { rule, back, homeBox })}
              />
            ))
          ) : (
            <Text size={13.5} color={theme.colors.mut} style={{ paddingHorizontal: 16, paddingVertical: 6 }}>
              {w.page.none}
            </Text>
          )}
          {row.scenes?.map((s) => (
            <View
              key={s.number}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                minHeight: 48,
                paddingHorizontal: 16,
              }}
            >
              <Text size={14.5} style={{ flex: 1 }}>
                {homePressText({ is: 'scene', number: s.number }, w, row)}
              </Text>
              <HomeSmallButton
                label={w.page.rename}
                accessibilityLabel={fillWords(w.page.renameScene, { number: String(s.number) })}
                onPress={() => setNaming({ row, scene: s.number, name: s.name ?? '' })}
              />
            </View>
          ))}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, paddingHorizontal: 6 }}>
            <HomeEditorButton
              label={w.page.make}
              spoken={fillWords(w.page.makeFor, { name: row.name })}
              icon={Plus}
              onPress={() => {
                give(homeButtonStart(row));
                navigation.push('HomeRuleEdit', { back, homeBox });
              }}
            />
            <HomeEditorButton
              label={w.page.rename}
              spoken={fillWords(w.page.renameFor, { name: row.name })}
              icon={Pencil}
              onPress={() => setNaming({ row, scene: null, name: '' })}
            />
          </View>
        </View>
      ))}
      <Sheet
        visible={naming !== null}
        onClose={() => setNaming(null)}
        label={w.page.rename}
        title={w.page.rename}
      >
        {naming ? <NameForm rules={r} naming={naming} w={w} onClose={() => setNaming(null)} /> : null}
      </Sheet>
    </HomeCard>
  );
}

function NameForm({
  rules,
  naming,
  w,
  onClose,
}: {
  rules: HomeRulesHere;
  naming: Naming;
  w: EW;
  onClose: () => void;
}) {
  const theme = useTheme();
  const save = useHomeButtonName(rules.app);
  const [name, setName] = useState(naming.name);
  return (
    <SheetScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 24 }}>
      <Text size={16} weight={700} accessibilityRole="header">
        {naming.scene === null
          ? fillWords(w.page.renameFor, { name: naming.row.name })
          : fillWords(w.page.renameScene, { number: String(naming.scene) })}
      </Text>
      <FormField
        label={w.page.name}
        value={name}
        onChangeText={setName}
        maxLength={80}
        testID="home-button-name"
      />
      {naming.scene === null ? (
        <Text size={13} color={theme.colors.mut}>
          {w.page.nameHint}
        </Text>
      ) : null}
      {save.isError ? (
        <Text size={13} color={theme.colors.warnText} accessibilityLiveRegion="polite">
          {w.page.saveFailed}
        </Text>
      ) : null}
      <Button
        variant="primary"
        size="lg"
        label={w.page.save}
        busy={save.isPending}
        onPress={() =>
          save.mutate(
            {
              button: naming.row.button,
              ...(naming.scene === null ? {} : { scene: naming.scene }),
              name: name.trim() || null,
            },
            { onSuccess: onClose },
          )
        }
      />
    </SheetScrollView>
  );
}
