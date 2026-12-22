/** Two ways to an address without typing it: use the thing while Home listens, or pick it by name from ETS. */
import {
  fillWords,
  type KnxAddressField,
  knxDeviceName,
  knxFieldGroups,
  knxFieldName,
  knxFindAdvice,
  knxFirstSearch,
  knxHeardFits,
  knxHeardValue,
  knxUses,
  searchKnxGroups,
} from '@whombat/client/home-box-app';
import { useKnxSecondsLeft } from '@whombat/client/home-box-app/react';
import { useMemo, useState } from 'react';
import { FlatList, View } from 'react-native';
import { HomeHeading } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { FormField } from '../ui/formField';
import { RefreshCw } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Sheet, SheetScrollView } from '../ui/sheet';
import { Touchable } from '../ui/Touchable';
import type { KnxForm } from './HomeKnxSetupDevices';
import { Hint } from './parts';
import { Note } from './setupParts';

function Option({
  title,
  lines,
  disabled,
  onPress,
}: {
  title: string;
  lines: readonly (string | null)[];
  disabled: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  const said = lines.filter((line): line is string => !!line);
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={[title, ...said].join(' · ')}
      accessibilityState={{ disabled }}
      feedback="wash"
      disabled={disabled}
      onPress={onPress}
      style={{
        minHeight: 56,
        justifyContent: 'center',
        gap: 2,
        paddingVertical: 10,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <Text size={15} weight={600} color={disabled ? theme.colors.mut : theme.colors.ink}>
        {title}
      </Text>
      {said.map((line) => (
        <Hint key={line}>{line}</Hint>
      ))}
    </Touchable>
  );
}

export function KnxFindSheet({ k, w }: KnxForm) {
  const { finder } = k;
  const left = useKnxSecondsLeft(finder?.until ?? null);
  if (!finder) return null;
  const { target, state } = finder;
  const row = k.draft?.rows[target.index];
  const title = knxFieldName(k.draft, target, w);
  const over = state === 'ended' || state === 'failed';
  return (
    <Sheet visible label={title} onClose={() => k.endFinder()}>
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingVertical: 12, gap: 12 }}>
        <HomeHeading title={title} />
        <Text size={15} weight={600} lh={1.4}>
          {knxFindAdvice(target, w)}
        </Text>
        <Hint>{w.find.sub}</Hint>
        {state === 'failed' ? (
          <Note warn live>
            {w.find.failed}
          </Note>
        ) : (
          <Text size={14.5} weight={600}>
            {state === 'starting' ? w.find.starting : over ? w.find.ended : w.find.left(left)}
          </Text>
        )}
        {!finder.heard.length && state !== 'failed' ? <Hint>{w.find.none}</Hint> : null}
        <View accessibilityLiveRegion="polite">
          {finder.heard.map((heard) => {
            const fits = knxHeardFits(heard, row, target.at);
            const group = k.project?.groups.find((one) => one.address === heard.address);
            const user = knxDeviceName(k.status, heard.device);
            const value = fits ? knxHeardValue(heard, row, target.at, w) : w.find.unfit;
            const from = fillWords(w.find.from, { address: heard.from });
            return (
              <Option
                key={heard.address}
                title={[heard.address, group?.name].filter(Boolean).join(' · ')}
                lines={[
                  [from, w.find.times(heard.times), value].filter(Boolean).join(' · '),
                  user && fillWords(w.find.used, { name: user }),
                ]}
                disabled={!fits}
                onPress={() => k.pickHeard(heard, w)}
              />
            );
          })}
        </View>
        {over ? (
          <Button wrap icon={RefreshCw} label={w.find.again} onPress={() => void k.find(target)} />
        ) : null}
        <Button wrap variant="secondary" label={w.cancel} onPress={() => k.endFinder()} />
      </SheetScrollView>
    </Sheet>
  );
}

export function KnxProjectSheet({
  target,
  close,
  ...form
}: KnxForm & { target: KnxAddressField | null; close: () => void }) {
  if (!target || !form.k.project) return null;
  return <ProjectGroups {...form} target={target} close={close} />;
}

/** The project can have thousands of addresses. Search all of them and draw only the rows in view. */
function ProjectGroups({ k, w, target, close }: KnxForm & { target: KnxAddressField; close: () => void }) {
  const row = k.draft?.rows[target.index];
  const all = k.project?.groups;
  const fits = useMemo(() => knxFieldGroups(all ?? [], row, target.at), [all, row, target.at]);
  const [query, setQuery] = useState(() => knxFirstSearch(fits, row?.name ?? ''));
  const uses = useMemo(() => knxUses(k.status, k.draft?.base?.device), [k.status, k.draft?.base]);
  const found = searchKnxGroups(fits, query);
  const title = knxFieldName(k.draft, target, w);
  return (
    <Sheet visible label={title} onClose={close}>
      <View style={{ flexShrink: 1, paddingHorizontal: 16, paddingBottom: 12, gap: 12 }}>
        <HomeHeading title={title} />
        {fits.length ? (
          <>
            <FormField
              label={w.ets.search}
              value={query}
              onChangeText={setQuery}
              autoComplete="off"
              autoCorrect={false}
              autoCapitalize="none"
              importantForAutofill="no"
            />
            <Hint>{found.length ? w.ets.fits(found.length) : w.ets.noMatch}</Hint>
            <FlatList
              style={{ flexShrink: 1 }}
              data={found}
              keyboardShouldPersistTaps="handled"
              keyExtractor={(group, i) => `${group.address}-${i}`}
              renderItem={({ item: group }) => {
                const user = knxDeviceName(k.status, uses(group.address)[0]?.device ?? null);
                return (
                  <Option
                    title={group.name ?? w.ets.noName}
                    lines={[
                      [group.address, group.under.join(' › '), `DPT ${group.dpt}`]
                        .filter(Boolean)
                        .join(' · '),
                      group.repeated ? w.ets.repeated : user && fillWords(w.ets.used, { name: user }),
                    ]}
                    disabled={group.repeated}
                    onPress={() => {
                      k.pickGroup(target, group, w);
                      close();
                    }}
                  />
                );
              }}
            />
          </>
        ) : (
          <Hint>{w.ets.none}</Hint>
        )}
        <Button wrap variant="secondary" label={w.cancel} onPress={close} />
      </View>
    </Sheet>
  );
}
