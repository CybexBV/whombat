/**
 * “When to update” on the phone (Whombat update-window.md): the web's choice, in This Whombat → About's UPDATES card,
 * only where the box's manager keeps hours. Any time, or the hours from one whole hour to another, in the Whombat's own
 * time zone (named only when it isn't the phone's). Saved at once, with a note; shows the choice until the box's next
 * status agrees.
 */

import { UPDATE_WINDOW_HOURS, updateText, updateWindowView } from '@whombat/client/managed';
import { useSessionProtocol } from '@whombat/client/react';
import { type ApplianceStatus, OperationError, sessionOps } from '@whombat/client/session';
import { useEffect, useState } from 'react';
import { Alert, View } from 'react-native';
import { useI18n, useMobileT } from '../i18n';
import { showNotice } from '../screens/feedback';
import { PickerRow } from '../ui/pickerRow';
import { Segmented } from '../ui/Segmented';
import { useManagedOrThrow } from './context';
import { Row } from './ui';

type Choice = { anyTime: boolean; start: string; end: string };

export function UpdateWindowRow({ status, onChanged }: { status: ApplianceStatus; onChanged: () => void }) {
  const { rawLocale } = useI18n();
  const words = updateText(rawLocale);
  const { t: tMobile } = useMobileT();
  const { session } = useManagedOrThrow();
  const view = updateWindowView(status, useSessionProtocol(), { locale: rawLocale });
  const [wanted, setWanted] = useState<Choice | null>(null);
  const [busy, setBusy] = useState(false);
  const shownKey = view ? `${view.anyTime}|${view.start}|${view.end}` : null;
  useEffect(() => {
    if (wanted && shownKey === `${wanted.anyTime}|${wanted.start}|${wanted.end}`) setWanted(null);
  }, [shownKey, wanted]);
  if (!view) return null;
  const shown: Choice = wanted ?? { anyTime: view.anyTime, start: view.start, end: view.end };
  const save = (next: Choice) => {
    if (!next.anyTime && next.start === next.end) {
      showNotice(words.windowSameHour);
      return;
    }
    setBusy(true);
    setWanted(next);
    sessionOps
      .applianceUpdateWindow(session, next)
      .then(
        (r) => {
          setWanted({ anyTime: r.window.anyTime, start: r.window.start, end: r.window.end });
          showNotice(words.windowSaved(r.window));
          onChanged();
        },
        (e) => {
          setWanted(null);
          Alert.alert(
            tMobile('managed.that-didnt-go-through'),
            e instanceof OperationError ? e.message : words.failed,
          );
        },
      )
      .finally(() => setBusy(false));
  };
  const meta = [shown.anyTime ? words.windowAnyTimeMeta : words.windowHoursMeta, view.zone]
    .filter(Boolean)
    .join(' · ');
  const hourPicker = (which: 'start' | 'end', label: string, last: boolean) => (
    <PickerRow
      label={label}
      value={shown[which]}
      enabled={!busy}
      spoken={`${label}: ${shown[which]}`}
      menu={{
        title: label,
        reactions: null,
        more: null,
        sections: [UPDATE_WINDOW_HOURS.map((h) => ({ id: h, title: h, checked: h === shown[which] }))],
      }}
      onPick={(h) => save({ ...shown, anyTime: false, [which]: h })}
      last={last}
    />
  );
  return (
    <>
      <Row title={view.title} meta={meta} />
      <View style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
        <Segmented
          label={words.windowLabel}
          disabled={busy}
          value={shown.anyTime ? 'any' : 'hours'}
          // Hours turned on for the first time start with the quiet of the night (the box's default); ones chosen
          // before come back.
          onChange={(next) => {
            if ((next === 'any') === shown.anyTime) return;
            save({ ...shown, anyTime: next === 'any' });
          }}
          options={[
            { value: 'any', label: words.windowAnyTime },
            { value: 'hours', label: words.windowHours },
          ]}
        />
      </View>
      {shown.anyTime ? null : (
        <>
          {hourPicker('start', words.windowStart, false)}
          {hourPicker('end', words.windowEnd, true)}
        </>
      )}
    </>
  );
}
