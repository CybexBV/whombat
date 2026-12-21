/** Only the paired Home session sees the draft. The phone renders the terms and example Home shares with web. */
import type { HomeEnergyProviderField } from '@whombat/client/home-box-app';
import type { HomeEnergyProviderState } from '@whombat/client/home-box-app/react';
import { Linking, View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormField, FormMessage } from '../../ui/formField';
import { ExternalLink } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { RadioCards } from '../../ui/radioCards';
import { Touchable } from '../../ui/Touchable';
import { Choice, ContractRow, Note } from './EnergyContractParts';
import { HomeCard, HomeCardHead } from './parts';

type Props = { provider: HomeEnergyProviderState };

export function EnergyProviderHeader({ provider: p, title }: Props & { title: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16 }}>
      <Text
        size={18}
        weight={700}
        accessibilityRole="header"
        accessibilityLiveRegion="polite"
        style={{ flex: 1 }}
      >
        {title}
      </Text>
      <Button wrap variant="quiet" label={p.words.cancel} disabled={p.saving} onPress={p.cancel} />
    </View>
  );
}

export function EnergyProviderEditor({ provider: p, replace }: Props & { replace: string }) {
  const theme = useTheme();
  const w = p.words;
  return (
    <>
      {p.current ? <Note text={p.current} /> : null}
      {p.status ? <Note text={p.status} /> : null}
      {p.loading ? (
        <Text size={13.5} color={theme.colors.mut} accessibilityLiveRegion="polite">
          {w.loading}
        </Text>
      ) : null}
      {p.error ? (
        <>
          <Text accessibilityRole="alert" accessibilityLiveRegion="polite" color={theme.colors.bad}>
            {p.error}
          </Text>
          <Button
            wrap
            variant="secondary"
            label={w.refresh}
            disabled={p.saving || p.loading}
            onPress={p.refresh}
          />
        </>
      ) : null}
      {!p.reviewing ? (
        <FormField
          label={w.dateHint}
          mono
          value={p.date}
          keyboardType="numbers-and-punctuation"
          autoCorrect={false}
          editable={!p.saving}
          selectTextOnFocus
          onChangeText={p.setDate}
          error={p.dateError}
        />
      ) : null}
      {p.replaces ? (
        <Text size={13.5} lh={1.45} color={theme.colors.warnText} accessibilityLiveRegion="polite">
          {replace}
        </Text>
      ) : null}
      {p.selected ? <Plan provider={p} /> : !p.reviewing ? <Suppliers provider={p} /> : null}
    </>
  );
}

function Suppliers({ provider: p }: Props) {
  const w = p.words;
  return (
    <>
      <Button wrap variant="secondary" label={w.manual} disabled={!p.canManual} onPress={p.manual} />
      <FormField
        label={w.search}
        value={p.search}
        onChangeText={p.setSearch}
        editable={!p.saving}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        clearButtonMode="while-editing"
        returnKeyType="search"
      />
      {p.empty ? <Text accessibilityLiveRegion="polite">{p.empty}</Text> : null}
      {p.results.length ? (
        <HomeCard>
          {p.results.map(({ id, title, subtitle }, i) => (
            <ContractRow
              key={id}
              first={i === 0}
              title={title}
              subtitle={subtitle}
              disabled={p.saving || p.loading}
              onPress={() => p.select(id)}
            />
          ))}
        </HomeCard>
      ) : null}
    </>
  );
}

function Plan({ provider: p }: Props) {
  const w = p.words;
  const { selected, preview } = p;
  if (!selected) return null;
  return (
    <>
      <HomeCard>
        <HomeCardHead title={selected.title} sub={selected.subtitle} />
        <View style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
          {p.reviewing ? (
            <Text weight={600} lh={1.4}>
              {p.summary}
            </Text>
          ) : (
            <Button wrap variant="secondary" label={w.change} disabled={p.saving} onPress={p.clear} />
          )}
        </View>
      </HomeCard>
      {!p.reviewing ? (
        <>
          {p.fields.map((field) => (
            <Field key={field.key} provider={p} field={field} />
          ))}
          {p.hasAdvanced ? (
            <Button
              wrap
              variant="secondary"
              label={p.advanced ? w.hideAdvanced : w.advanced}
              accessibilityState={{ expanded: p.advanced }}
              disabled={p.saving}
              onPress={p.toggleAdvanced}
            />
          ) : null}
        </>
      ) : null}
      {preview ? (
        <HomeCard>
          <HomeCardHead title={preview.title} />
          <Lines rows={preview.rows} price />
          <View style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
            <Note text={preview.note} />
          </View>
        </HomeCard>
      ) : null}
      <HomeCard>
        <Lines rows={p.details} />
        <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 10 }}>
          {p.notes.map((note) => (
            <Note key={note} text={note} />
          ))}
          {p.sources.map((source) => (
            <Source key={source.label} source={source} disabled={p.saving} />
          ))}
        </View>
      </HomeCard>
      <FormMessage text={p.problem} />
      {p.reviewing ? (
        <>
          <Text size={14} lh={1.45}>
            {w.permission}
          </Text>
          <Button
            wrap
            size="lg"
            label={p.saving ? w.saving : w.confirm}
            accessibilityHint={`${selected.title} · ${p.summary}`}
            disabled={!p.canConfirm}
            onPress={() => void p.confirm()}
          />
          <Button wrap variant="secondary" label={w.back} disabled={p.saving} onPress={p.back} />
        </>
      ) : (
        <Button wrap size="lg" label={w.review} disabled={!p.canReview} onPress={p.review} />
      )}
    </>
  );
}

function Field({ provider: p, field }: Props & { field: HomeEnergyProviderField }) {
  const { label, note, error } = field;
  const change = (value: string | boolean) => p.change(field.key, value);
  if (field.kind === 'number') {
    return (
      <FormField
        mono
        label={label}
        value={field.value}
        editable={!p.saving}
        selectTextOnFocus
        autoCorrect={false}
        keyboardType={field.signed ? 'numbers-and-punctuation' : 'decimal-pad'}
        error={error}
        hint={note}
        onChangeText={change}
      />
    );
  }
  return (
    <View style={{ gap: 6 }}>
      {field.kind === 'switch' ? (
        <Choice label={label} note={note} value={field.value} disabled={p.saving} onChange={change} />
      ) : (
        <>
          <Text weight={600} lh={1.4}>
            {label}
          </Text>
          {note ? <Note text={note} /> : null}
          <RadioCards
            label={label}
            value={field.value}
            options={field.options.map((o) => ({ value: o.value, title: o.label }))}
            disabled={p.saving}
            onChange={change}
          />
        </>
      )}
      <FormMessage text={error} />
    </View>
  );
}

function Lines({ rows, price = false }: { rows: HomeEnergyProviderState['details']; price?: boolean }) {
  const theme = useTheme();
  return (
    <View style={{ paddingHorizontal: 16 }}>
      {rows.map(({ label, value }, i) => (
        <View
          key={label}
          accessible
          accessibilityLabel={`${label} · ${value}`}
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            alignItems: 'baseline',
            justifyContent: 'space-between',
            columnGap: 12,
            rowGap: 4,
            paddingVertical: 10,
            borderTopWidth: i > 0 || price ? 1 : 0,
            borderTopColor: theme.colors.line,
          }}
        >
          <Text size={14} color={theme.colors.ink2} style={{ maxWidth: '100%' }}>
            {label}
          </Text>
          <Text size={14} mono={price} weight={price ? 500 : 600} style={{ maxWidth: '100%' }}>
            {value}
          </Text>
        </View>
      ))}
    </View>
  );
}

function Source({
  source,
  disabled,
}: {
  source: HomeEnergyProviderState['sources'][number];
  disabled: boolean;
}) {
  const theme = useTheme();
  const { label, url, detail } = source;
  return (
    <Touchable
      accessibilityRole="link"
      accessibilityLabel={label}
      accessibilityHint={detail}
      feedback="wash"
      disabled={disabled || !url.startsWith('https://')}
      onPress={() => void Linking.openURL(url).catch(() => {})}
      style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 }}
    >
      <View style={{ flex: 1, gap: 4 }}>
        <Text weight={600} size={14} color={theme.colors.brand}>
          {label}
        </Text>
        <Note text={detail} />
      </View>
      <ExternalLink size={16} color={theme.colors.brand} />
    </Touchable>
  );
}
