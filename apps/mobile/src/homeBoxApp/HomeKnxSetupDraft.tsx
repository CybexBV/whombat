/** Manual and ETS rows share one draft. Only the deliberate selections below become light addresses. */
import type {
  EtsProjectCandidate,
  KnxSetupDraft,
  KnxSetupRow,
  KnxSetupWords,
} from '@whombat/client/home-box-app';
import type { KnxSetup } from '@whombat/client/home-box-app/react';
import { type ReactNode, useState } from 'react';
import { FlatList, View } from 'react-native';
import { useMobileT } from '../i18n';
import { HomeCard, HomeCardHead, HomeHeading } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { FormField, FormMessage } from '../ui/formField';
import { Check, ChevronDown, Lightbulb, Plus } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Sheet, SheetScrollView } from '../ui/sheet';
import { Touchable } from '../ui/Touchable';
import { Choices, FieldLabel, Hint, NoteBox } from './parts';

interface DraftProps {
  k: KnxSetup;
  w: KnxSetupWords;
  draft: KnxSetupDraft;
}

function roomTitle(room: KnxSetup['rooms'][number]) {
  return [room.name, room.floor].filter(Boolean).join(' · ');
}

export function knxRoomName(rooms: KnxSetup['rooms'], id: string | null, w: KnxSetupWords) {
  const found = rooms.find((room) => room.id === id);
  return found ? roomTitle(found) : (id ?? w.noRoom);
}

export function knxDataType(dpt: string | null, w: KnxSetupWords) {
  return dpt === '1.001' ? w.switch : dpt === '5.001' ? w.brightness : (dpt ?? '—');
}

export function HomeKnxSetupDraft({ k, w, draft }: DraftProps) {
  return (
    <View style={{ gap: 12 }}>
      <HomeHeading title={w.source[draft.source]} />
      {draft.source === 'ets' ? (
        <>
          <NoteBox>{w.ets.guide}</NoteBox>
          <Hint>{`${w.ets.groups} · ${draft.candidates.length} · ${w.ets.skipped(draft.skipped)}`}</Hint>
        </>
      ) : (
        <Hint>{w.addressHint}</Hint>
      )}
      <Hint>{w.listen}</Hint>
      {draft.rows.map((row, index) => {
        const title = `${w.light} ${index + 1}`;
        return <LightRow key={title} k={k} w={w} draft={draft} row={row} index={index} title={title} />;
      })}
      {k.canAddRow ? (
        <Button
          wrap
          variant="secondary"
          icon={Plus}
          label={w.addRow}
          disabled={!!k.busy}
          onPress={() => k.addRow()}
        />
      ) : null}
      <Button wrap label={w.reviewAdd} disabled={!!k.busy || !k.canMap} onPress={() => void k.previewAdd()} />
      <Button wrap variant="secondary" label={w.cancel} disabled={!!k.busy} onPress={() => k.cancelDraft()} />
    </View>
  );
}

function LightRow({
  k,
  w,
  draft,
  row,
  index,
  title,
}: DraftProps & { row: KnxSetupRow; index: number; title: string }) {
  const busy = !!k.busy;
  const manual = draft.source === 'manual';
  const edit = (patch: Partial<KnxSetupRow>) => k.editRow(index, patch);
  const input = {
    editable: !busy,
    autoComplete: 'off',
    autoCorrect: false,
    importantForAutofill: 'no',
  } as const;

  function address(field: 'feedback' | 'command') {
    const label = w[field];
    const value = row[field];
    const onChange = (next: string) => edit({ [field]: next });
    if (manual) {
      return (
        <FormField
          {...input}
          label={label}
          accessibilityLabel={`${title} · ${label}`}
          value={value}
          onChangeText={onChange}
          placeholder={field === 'command' ? w.noCommand : undefined}
          autoCapitalize="none"
          keyboardType="numbers-and-punctuation"
          mono
        />
      );
    }
    const selected = draft.candidates.find((group) => group.address === value);
    const empty = field === 'command' ? w.noCommand : w.choose;
    return (
      <Choice
        title={title}
        label={label}
        value={selected ? [selected.address, selected.name].filter(Boolean).join(' · ') : empty}
        disabled={busy || (field === 'command' && !row.feedback)}
        cancel={w.cancel}
      >
        {(close) => (
          <Groups
            w={w}
            groups={draft.candidates}
            row={row}
            field={field}
            onPick={(next) => {
              onChange(next);
              close();
            }}
          />
        )}
      </Choice>
    );
  }

  return (
    <HomeCard>
      <HomeCardHead icon={Lightbulb} title={title} />
      <View style={{ padding: 16, paddingTop: 4, gap: 12 }}>
        <FormField
          {...input}
          label={w.name}
          accessibilityLabel={`${title} · ${w.name}`}
          value={row.name}
          onChangeText={(name) => edit({ name })}
        />
        <Choice
          title={title}
          label={w.room}
          value={knxRoomName(k.rooms, row.room, w)}
          disabled={busy}
          cancel={w.cancel}
        >
          {(close) => (
            <SheetScrollView>
              <Choices
                label={w.room}
                options={[
                  { value: '', label: w.noRoom },
                  ...k.rooms.map((room) => ({ value: room.id, label: roomTitle(room) })),
                ]}
                value={row.room ?? ''}
                onChange={(room) => {
                  edit({ room: room || null });
                  close();
                }}
              />
            </SheetScrollView>
          )}
        </Choice>
        {manual ? (
          <Choice
            title={title}
            label={w.dpt}
            value={row.dpt ? knxDataType(row.dpt, w) : w.choose}
            disabled={busy}
            cancel={w.cancel}
          >
            {(close) => (
              <Choices<NonNullable<KnxSetupRow['dpt']> | ''>
                label={w.dpt}
                value={row.dpt ?? ''}
                options={[
                  { value: '1.001', label: w.switch },
                  { value: '5.001', label: w.brightness },
                ]}
                onChange={(dpt) => {
                  edit({ dpt: dpt || null });
                  close();
                }}
              />
            )}
          </Choice>
        ) : null}
        {address('feedback')}
        {!manual ? <Hint>{`${w.dpt} · ${row.dpt ? knxDataType(row.dpt, w) : w.choose}`}</Hint> : null}
        {address('command')}
        {k.issues
          .filter((issue) => issue.index === index)
          .map((issue) => {
            const device = k.status?.lights.find((light) => light.device === issue.device);
            const text = [w.issue[issue.why], issue.address, device?.name ?? issue.device]
              .filter(Boolean)
              .join(' · ');
            return <FormMessage key={text} text={text} />;
          })}
        <Button
          wrap
          variant="quiet"
          label={w.removeRow}
          accessibilityLabel={`${w.removeRow} · ${title}`}
          disabled={busy}
          onPress={() => k.removeRow(index)}
        />
      </View>
    </HomeCard>
  );
}

/** Let long room and group names wrap. Only the open field builds its list of choices. */
export function Choice({
  title,
  label,
  value,
  disabled,
  cancel,
  children,
}: {
  title: string;
  label: string;
  value: string;
  disabled: boolean;
  cancel: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <View style={{ gap: 6 }}>
      <FieldLabel>{label}</FieldLabel>
      <Button
        wrap
        variant="secondary"
        icon={ChevronDown}
        label={value}
        disabled={disabled}
        accessibilityLabel={`${title} · ${label} · ${value}`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(true)}
      />
      {open && !disabled ? (
        <Sheet visible label={label} onClose={close}>
          <View style={{ flexShrink: 1, paddingHorizontal: 16, gap: 12 }}>
            <HomeHeading title={label} />
            {children(close)}
            <Button wrap variant="secondary" label={cancel} onPress={close} />
          </View>
        </Sheet>
      ) : null}
    </View>
  );
}

/** The project can have thousands of groups. Search locally and draw only the visible rows in this sheet. */
function Groups({
  w,
  groups,
  row,
  field,
  onPick,
}: {
  w: KnxSetupWords;
  groups: readonly EtsProjectCandidate[];
  row: KnxSetupRow;
  field: 'feedback' | 'command';
  onPick: (address: string) => void;
}) {
  const theme = useTheme();
  const { t } = useMobileT();
  const [query, setQuery] = useState('');
  const search = query.trim().toLowerCase();
  const shown = groups.filter(
    (group) =>
      (field === 'feedback' || (group.dpt === row.dpt && group.address !== row.feedback)) &&
      (!search || group.address.includes(search) || group.name?.toLowerCase().includes(search)),
  );
  return (
    <>
      <FormField
        label={w.ets.search}
        importantForAutofill="no"
        value={query}
        onChangeText={setQuery}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect={false}
      />
      {field === 'command' ? (
        <Button wrap variant="secondary" label={w.noCommand} onPress={() => onPick('')} />
      ) : null}
      <FlatList
        style={{ flexShrink: 1 }}
        data={shown}
        keyboardShouldPersistTaps="handled"
        keyExtractor={(item, index) => `${item.address}-${index}`}
        ListEmptyComponent={<Hint>{t('search.noResults')}</Hint>}
        renderItem={({ item }) => {
          const reason = item.alreadyMapped ? w.ets.mapped : item.duplicate ? w.ets.duplicate : null;
          const checked = row[field] === item.address;
          const title = [item.address, item.name].filter(Boolean).join(' · ');
          const dpt = knxDataType(item.dpt, w);
          return (
            <Touchable
              accessibilityRole="radio"
              accessibilityState={{ checked }}
              accessibilityLabel={[title, dpt, reason].filter(Boolean).join(' · ')}
              feedback="wash"
              disabled={!!reason}
              onPress={() => onPick(item.address)}
              style={{
                minHeight: 44,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                borderTopWidth: 1,
                borderTopColor: theme.colors.line,
                paddingVertical: 10,
              }}
            >
              <View style={{ flex: 1, gap: 3 }}>
                <Text size={15} weight={600} color={reason ? theme.colors.mut : theme.colors.ink}>
                  {title}
                </Text>
                <Hint>{dpt}</Hint>
                {reason ? (
                  <Text size={13.5} color={theme.colors.warnText}>
                    {reason}
                  </Text>
                ) : null}
              </View>
              {checked ? <Check size={18} color={theme.colors.ink} /> : null}
            </Touchable>
          );
        }}
      />
    </>
  );
}
