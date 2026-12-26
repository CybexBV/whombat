/** The private part of Energy settings. Opening it never grants permission to fetch prices or control devices. */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  HOME_ENERGY_EXPORT_FIELDS,
  HOME_ENERGY_IMPORT_FIELDS,
  type HomeEnergyContractField,
  homeEnergyPricesWords,
  homeEnergyWords,
} from '@whombat/client/home-box-app';
import type { HomeEnergyContractState } from '@whombat/client/home-box-app/react';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormField, FormMessage } from '../../ui/formField';
import { Button, SectionLabel } from '../../ui/primitives';
import { Segmented } from '../../ui/Segmented';
import { ContractAdvisor } from './ContractAdvisor';
import { Choice, ContractRow, Note } from './EnergyContractParts';
import { EnergyProviderEditor } from './EnergyProviderEditor';
import { HomeCard } from './parts';

export function EnergyContractSettings({
  state,
  o,
  openFixed,
}: {
  state: HomeEnergyContractState;
  o: HomeViewOptions;
  openFixed: () => void;
}) {
  const theme = useTheme();
  const settings = homeEnergyWords(o.locale).settings;
  const { words: w, form, edit, saving, field, provider: p } = state;
  // The field may be a whole screen above Save. Name it beside the action as well.
  const problem =
    field && field !== 'mode' && field !== 'enabled' && field !== 'useForControl'
      ? `${w[field]} · ${state.error}`
      : state.error;
  if (!state.allowed) return null;
  if (state.advisor.open) return <ContractAdvisor state={state.advisor} />;
  if (p.open) return <EnergyProviderEditor provider={p} replace={w.replace} />;
  return (
    <>
      <Text size={18} weight={700} accessibilityRole="header">
        {w.title}
      </Text>
      {state.advisor.supported ? (
        <Button
          size="lg"
          wrap
          variant="secondary"
          label={state.advisor.words.title}
          onPress={state.advisor.begin}
        />
      ) : null}
      {state.loading ? <Note text={w.load} /> : null}
      {p.supported && form?.mode === 'switches' ? (
        <>
          {p.saved ? (
            <Text color={theme.colors.okText} accessibilityLiveRegion="polite">
              {p.words.saved}
            </Text>
          ) : null}
          {p.current ? <Note text={p.current} /> : null}
          {p.nextPlan ? (
            <Button
              wrap
              size="lg"
              variant="secondary"
              label={p.nextPlan}
              disabled={!p.canBegin}
              onPress={p.beginNext}
            />
          ) : null}
          <Button wrap size="lg" label={p.words.choose} disabled={!p.canBegin} onPress={() => p.begin()} />
          <Button
            wrap
            variant="secondary"
            label={p.words.manual}
            disabled={saving}
            onPress={() => state.begin('set')}
          />
        </>
      ) : null}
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
  const { words: w, versions, begin, saving, provider: p } = state;
  return (
    <>
      <SectionLabel>{w.versions}</SectionLabel>
      {versions.length ? (
        <HomeCard>
          {versions.map((v, i) => (
            <ContractRow
              key={v.effectiveFrom}
              first={i === 0}
              title={v.label}
              subtitle={v.from}
              active={v.active ? w.active : null}
              label={[w.change, v.from, v.label, v.active && w.active].filter(Boolean).join(' · ')}
              disabled={saving || (v.provider && !p.canBegin)}
              onPress={() => (v.provider ? p.begin(v.effectiveFrom) : begin('set', v.effectiveFrom))}
            />
          ))}
        </HomeCard>
      ) : (
        <Note text={w.none} />
      )}
      {!p.supported ? (
        <Button wrap variant="secondary" label={w.add} disabled={saving} onPress={() => begin('set')} />
      ) : null}
      {state.canEnd ? (
        <Button wrap variant="quiet" label={w.end} disabled={saving} onPress={() => begin('end')} />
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
