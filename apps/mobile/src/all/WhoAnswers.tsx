/**
 * Who answers a new chat in All Whombats: a chip over the box, “Dusty on Home ▾”, the assistant of the Whombat the phone
 * has open (the one used last) until the person picks another in its sheet, WHO ANSWERS, with every Whombat's assistant
 * where they have a Chat of their own, each its head in its own look on its Whombat's mark. Picking another makes that Whombat the open one and opens its new chat, with what
 * was typed carried into its box, so the message is only ever sent from that Whombat's own Chat.
 */
import { unifiedWords } from '@whombat/client/unified';
import { agentLookOf, burrowAccentOf } from '@whombat/core';
import { useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useAgentWords, useTheAgentHere } from '../data/useAgent';
import { useI18n, useMobileT } from '../i18n';
import { useManaged } from '../managed/context';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Check, ChevronDown } from '../ui/icons';
import { Sheet } from '../ui/sheet';
import { Touchable } from '../ui/Touchable';
import { useDisplayBoxes } from '../ui/useWhombatNames';
import { Mark, useWhombatName } from '../ui/whombatButton';
import { useAllSnapshots, useAllWhombats } from './host';
import { type Answerer, answerers, newChatHop } from './model';

export function WhoAnswers({ typed }: { typed: () => string }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const w = unifiedWords(rawLocale).switcher;
  const all = useAllWhombats();
  const boxes = useDisplayBoxes(useAllSnapshots());
  const managed = useManaged();
  const name = useWhombatName();
  const words = useAgentWords();
  const agentHere = useTheAgentHere();
  const look = agentHere ? agentLookOf(agentHere) : undefined;
  const [open, setOpen] = useState(false);
  const device = managed?.applianceId ?? '';
  const known = managed?.whombats.known(device);
  const tint = known?.purpose || known?.accent ? burrowAccentOf(known) : null;
  const list = useMemo(
    () =>
      answerers({
        boxes,
        mounted: { device, agent: words.Name, ...(look ? { look } : {}), name: name ?? device, tint },
        locale: rawLocale,
      }),
    [boxes, device, words.Name, look, name, tint, rawLocale],
  );
  const here = list.find((a) => a.here);
  if (!all?.on || !here) return null;
  const pick = (a: Answerer) => {
    setOpen(false);
    if (a.here || !a.online) return;
    all.hop(a.device, newChatHop(), typed().trim() ? typed() : null);
  };
  return (
    <>
      <View style={{ flexDirection: 'row', paddingHorizontal: 12, paddingTop: 6 }}>
        <Touchable
          onPress={() => setOpen(true)}
          feedback="wash"
          ringRadius={18}
          accessibilityRole="button"
          accessibilityLabel={t('all.whoAnswers', { who: here.label })}
          accessibilityState={{ expanded: open }}
          style={{ minHeight: 44, maxWidth: '100%', justifyContent: 'center' }}
        >
          <View
            style={{
              height: 34,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 7,
              paddingLeft: 5,
              paddingRight: 10,
              borderRadius: 17,
              backgroundColor: theme.colors.sf2,
            }}
          >
            <Mark
              device={here.device}
              name={here.whombat}
              accent={here.tint}
              size={24}
              soft
              agent={{ name: here.agent, look: here.look }}
              ring={theme.colors.sf2}
            />
            <Text
              size={14}
              weight={600}
              numberOfLines={1}
              maxFontSizeMultiplier={1.4}
              style={{ flexShrink: 1 }}
            >
              {here.label}
            </Text>
            <ChevronDown size={14} color={theme.colors.mut} strokeWidth={2.25} />
          </View>
        </Touchable>
      </View>
      <Sheet
        visible={open}
        onClose={() => setOpen(false)}
        title={w.whoAnswers}
        label={t('all.whoAnswersTitle')}
        maxHeight="70%"
      >
        <ScrollView>
          {list.map((a) => (
            <Touchable
              key={a.device}
              disabled={!a.online}
              onPress={() => pick(a)}
              feedback="wash"
              accessibilityRole="button"
              accessibilityState={{ selected: a.here }}
              accessibilityLabel={a.label}
              style={{
                minHeight: 44,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                paddingVertical: 10,
                paddingHorizontal: 22,
                borderTopWidth: 1,
                borderTopColor: theme.colors.line,
              }}
            >
              <Mark
                device={a.device}
                name={a.whombat}
                accent={a.tint}
                size={38}
                soft
                online={a.online}
                agent={{ name: a.agent, look: a.look }}
              />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text size={15.5} weight={600} numberOfLines={1}>
                  {a.agent}
                </Text>
                <Text size={13} lh={1.4} color={theme.colors.mut} numberOfLines={1}>
                  {a.line}
                </Text>
              </View>
              {a.here ? <Check size={20} color={theme.colors.ink} strokeWidth={2.25} /> : null}
            </Touchable>
          ))}
          <View style={{ height: 1, backgroundColor: theme.colors.line }} />
        </ScrollView>
      </Sheet>
    </>
  );
}
