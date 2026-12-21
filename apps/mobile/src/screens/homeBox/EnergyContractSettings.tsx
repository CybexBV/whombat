/** The private part of Energy settings. Opening it never grants permission to fetch prices or control devices. */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  HOME_ENERGY_EXPORT_FIELDS,
  HOME_ENERGY_IMPORT_FIELDS,
  type HomeEnergyContractField,
  homeEnergyPricesWords,
  homeEnergyWords,
} from '@whombat/client/home-box-app';
import { type HomeEnergyContractState, useHomeEnergyContract } from '@whombat/client/home-box-app/react';
import { Switch, View } from 'react-native';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormField, FormMessage } from '../../ui/formField';
import { ChevronRight } from '../../ui/icons';
import { Button, SectionLabel } from '../../ui/primitives';
import { Segmented } from '../../ui/Segmented';
import { switchColors } from '../../ui/switchColors';
import { Touchable } from '../../ui/Touchable';
import { HomeCard } from './parts';

export function EnergyContractSettings({
  scope,
  today,
  o,
  openFixed,
}: {
  scope: HomeBoxHere;
  today: string;
  o: HomeViewOptions;
  openFixed: () => void;
}) {
  const theme = useTheme();
  const settings = homeEnergyWords(o.locale).settings;
  const state = useHomeEnergyContract(scope.app, {
    box: scope.box,
    role: scope.role,
    version: scope.state.phase === 'open' ? scope.state.api : scope.version,
    connected: scope.state.phase === 'open',
    today,
    locale: o.locale,
  });
  const { words: w, form, edit, saving, field } = state;
  // The field may be a whole screen above Save. Name it beside the action as well.
  const problem =
    field && field !== 'mode' && field !== 'enabled' && field !== 'useForControl'
      ? `${w[field]} · ${state.error}`
      : state.error;
  if (!state.allowed) return null;
  return (
    <>
      <Text size={18} weight={700} accessibilityRole="header">
        {w.title}
      </Text>
      {state.loading ? <Note text={w.load} /> : null}
      {form ? (
        <>
          <Choice
            label={w.downloads}
            note={w.downloadsNote}
            value={form.enabled}
            disabled={saving}
            onChange={(enabled) => edit({ enabled })}
          />
          <Choice
            label={w.control}
            note={w.controlNote}
            value={form.useForControl}
            disabled={saving || !form.enabled}
            onChange={(useForControl) => edit({ useForControl })}
          />
          {form.mode !== 'switches' ? (
            <>
              <SectionLabel>{form.mode === 'end' ? w.end : state.replaces ? w.change : w.add}</SectionLabel>
              <FormField
                label={w.effectiveFrom}
                value={form.effectiveFrom}
                autoCorrect={false}
                mono
                keyboardType="numbers-and-punctuation"
                editable={!saving}
                selectTextOnFocus
                onChangeText={(effectiveFrom) => edit({ effectiveFrom })}
                error={state.field === 'effectiveFrom' ? state.error : null}
              />
              {state.replaces ? (
                <Text size={13.5} lh={1.45} color={theme.colors.warnText} accessibilityLiveRegion="polite">
                  {w.replace}
                </Text>
              ) : null}
              {form.mode === 'end' ? <Note text={w.ending} /> : <Rates state={state} />}
            </>
          ) : null}
        </>
      ) : null}
      <FormMessage text={problem} />
      {state.saved ? (
        <Text color={theme.colors.okText} accessibilityLiveRegion="polite">
          {w.saved}
        </Text>
      ) : null}
      {state.dirty ? (
        <>
          <Button
            size="lg"
            label={saving ? w.saving : w.save}
            disabled={!state.canSave}
            onPress={() => void state.save()}
          />
          <Button variant="quiet" label={w.cancel} disabled={saving} onPress={state.cancel} />
        </>
      ) : (
        <>
          {state.error ? (
            <Button
              label={homeEnergyPricesWords(o.locale).refresh}
              variant="secondary"
              onPress={state.refresh}
            />
          ) : null}
          <Button
            wrap
            variant="secondary"
            label={`${settings.meters} · ${settings.tariff}`}
            onPress={openFixed}
          />
        </>
      )}
      {form?.mode === 'switches' ? (
        <>
          <Note text={w.fixed} />
          <Dates state={state} />
        </>
      ) : null}
    </>
  );
}

function Dates({ state }: { state: HomeEnergyContractState }) {
  const theme = useTheme();
  const { words: w, versions, begin } = state;
  return (
    <>
      <SectionLabel>{w.versions}</SectionLabel>
      {versions.length ? (
        <HomeCard>
          {versions.map((v, i) => (
            <Touchable
              key={v.effectiveFrom}
              feedback="wash"
              accessibilityLabel={[v.contract ? w.change : w.end, v.from, v.label, v.active && w.active]
                .filter(Boolean)
                .join(' · ')}
              onPress={() => begin(v.contract ? 'set' : 'end', v.effectiveFrom)}
              style={{
                minHeight: 48,
                padding: 14,
                gap: 8,
                flexDirection: 'row',
                alignItems: 'center',
                borderTopColor: theme.colors.line,
                borderTopWidth: i ? 1 : 0,
              }}
            >
              <View style={{ flex: 1, gap: 4 }}>
                <Text weight={600}>{v.label}</Text>
                <Note text={v.from} />
                {v.active ? (
                  <Text size={13} weight={600} color={theme.colors.okText}>
                    {w.active}
                  </Text>
                ) : null}
              </View>
              <ChevronRight size={18} color={theme.colors.mut} />
            </Touchable>
          ))}
        </HomeCard>
      ) : (
        <Note text={w.none} />
      )}
      <Button wrap variant="secondary" label={w.add} onPress={() => begin('set')} />
      {versions.some((v) => v.contract) ? (
        <Button wrap variant="quiet" label={w.end} onPress={() => begin('end')} />
      ) : null}
    </>
  );
}

function Rates({ state }: { state: HomeEnergyContractState }) {
  const { words: w, form, saving, edit } = state;
  if (!form) return null;
  const field = (name: HomeEnergyContractField) => (
    <FormField
      key={name}
      mono
      label={w[name]}
      value={form[name]}
      editable={!saving}
      selectTextOnFocus
      autoCorrect={false}
      keyboardType={
        name === 'importMarkupPerKwh' || name === 'exportMarkupPerKwh'
          ? 'numbers-and-punctuation'
          : 'decimal-pad'
      }
      onChangeText={(value) => edit({ [name]: value })}
      hint={name === 'exportMarketFactor' ? w.factorNote : null}
      error={state.field === name ? state.error : null}
    />
  );
  return (
    <>
      <FormField
        label={w.supplier}
        value={form.supplier}
        editable={!saving}
        onChangeText={(supplier) => edit({ supplier })}
        error={state.field === 'supplier' ? state.error : null}
      />
      <SectionLabel>{w.settlement}</SectionLabel>
      <Segmented
        label={w.settlement}
        value={form.settlement}
        disabled={saving}
        lines={2}
        options={[
          { value: 'quarter', label: w.quarter },
          { value: 'hour', label: w.hour },
        ]}
        onChange={(settlement) => edit({ settlement })}
      />
      <Note text={w.beforeVat} />
      <SectionLabel>{w.importTitle}</SectionLabel>
      <Note text={w.importNote} />
      {HOME_ENERGY_IMPORT_FIELDS.map(field)}
      <SectionLabel>{w.exportTitle}</SectionLabel>
      <Note text={w.exportNote} />
      {HOME_ENERGY_EXPORT_FIELDS.map(field)}
      <Choice
        label={w.exportVat}
        value={form.exportVat === 'apply'}
        disabled={saving}
        onChange={(apply) => edit({ exportVat: apply ? 'apply' : 'none' })}
      />
    </>
  );
}

function Choice({
  label,
  note,
  value,
  disabled,
  onChange,
}: {
  label: string;
  note?: string;
  value: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: 2 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48 }}>
        <Text weight={600} style={{ flex: 1 }}>
          {label}
        </Text>
        <Switch
          value={value}
          onValueChange={onChange}
          disabled={disabled}
          accessibilityLabel={label}
          accessibilityHint={note}
          {...switchColors(theme, value)}
          style={{ minHeight: 44 }}
        />
      </View>
      {note ? <Note text={note} /> : null}
    </View>
  );
}

function Note({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <Text size={13.5} lh={1.45} color={theme.colors.mut}>
      {text}
    </Text>
  );
}
