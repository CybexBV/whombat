/**
 * A device's setting in a room sheet or More detail on the phone: a choice picked like the thermostat's Mode (Change,
 * then the options), or a number typed within its range and put on its step. Only the owner gets settings from the
 * box, and a press-only button never shows here. A refusal is said on the row itself.
 */
import {
  checkHouseSettingNumber,
  formatHouseSettingRange,
  formatHouseSettingValue,
  houseControlsWords,
  houseSettingDraft,
  houseSettingNeedsMinus,
} from '@whombat/client/house';
import { useHouseSettingChange } from '@whombat/client/house/react';
import type { ProjectedHouseCapability } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { useState } from 'react';
import { TextInput, View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';

export function HouseSettingRow({
  burrow,
  deviceId,
  cap,
  label,
  locale,
  first = false,
  disabled = false,
}: {
  burrow: string;
  deviceId: string;
  cap: ProjectedHouseCapability;
  label: string;
  locale: string;
  /** The first row of its list draws no line above it. */
  first?: boolean;
  /** The room's source isn't answering: the value shows, nothing changes. */
  disabled?: boolean;
}) {
  const theme = useTheme();
  const w = houseControlsWords(locale);
  const change = useHouseSettingChange(burrow, deviceId, cap, locale);
  const { setting, shown, problem, setProblem, send } = change;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  if (!setting || !shown) return null;
  const canChange = cap.canAct && cap.available && !cap.state.stale && !disabled;
  const busy = change.sending;
  const range = setting.kind === 'number' ? formatHouseSettingRange(setting, locale) : null;

  const submitNumber = () => {
    if (setting.kind !== 'number') return;
    const checked = checkHouseSettingNumber(draft, setting, locale);
    if (!checked.ok) {
      setProblem(checked.problem);
      return;
    }
    setEditing(false);
    void send(checked.value);
  };

  return (
    <View
      style={{
        gap: 10,
        paddingVertical: 10,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text size={15} weight={600}>
            {label}
          </Text>
          <Text size={12.5} color={theme.colors.mut} accessibilityLiveRegion="polite">
            {[change.sendingLine ?? formatHouseSettingValue(shown, locale), range]
              .filter(Boolean)
              .join(' · ')}
          </Text>
          {problem ? (
            <Text size={12.5} color={theme.colors.bad} accessibilityLiveRegion="polite">
              {problem}
            </Text>
          ) : null}
        </View>
        {canChange ? (
          <Button
            label={w.change}
            accessibilityLabel={`${w.change}: ${label}`}
            variant="secondary"
            disabled={busy}
            accessibilityState={{ expanded: editing }}
            onPress={() => {
              setProblem(null);
              if (!editing && setting.kind === 'number') setDraft(houseSettingDraft(setting, locale));
              setEditing((cur) => !cur);
            }}
          />
        ) : null}
      </View>
      {editing && canChange && setting.kind === 'select' ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {setting.options.map((option) => (
            <Button
              key={option}
              label={option}
              variant={setting.value === option ? 'primary' : 'secondary'}
              disabled={busy}
              accessibilityState={{ selected: setting.value === option }}
              onPress={() => {
                setEditing(false);
                if (option !== setting.value) void send(option);
              }}
            />
          ))}
        </View>
      ) : null}
      {editing && canChange && setting.kind === 'number' ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <TextInput
            style={{
              minHeight: 44,
              minWidth: 96,
              paddingHorizontal: 12,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: problem ? theme.colors.bad : theme.colors.line2,
              backgroundColor: theme.colors.sf,
              color: theme.colors.ink,
              fontSize: 15,
            }}
            accessibilityLabel={interpolate(w.numberLabel, { name: label })}
            // A range below zero needs a keyboard with a minus; the iPhone's number pad has none.
            keyboardType={houseSettingNeedsMinus(setting) ? 'numbers-and-punctuation' : 'decimal-pad'}
            returnKeyType="done"
            autoFocus
            value={draft}
            onChangeText={(next) => {
              setDraft(next);
              if (problem) setProblem(null);
            }}
            onSubmitEditing={submitNumber}
          />
          {setting.unit ? (
            <Text mono size={14} color={theme.colors.mut}>
              {setting.unit}
            </Text>
          ) : null}
          <Button label={w.set} variant="primary" onPress={submitNumber} />
          <Button
            label={w.cancel}
            variant="secondary"
            onPress={() => {
              setEditing(false);
              setProblem(null);
            }}
          />
        </View>
      ) : null}
    </View>
  );
}
