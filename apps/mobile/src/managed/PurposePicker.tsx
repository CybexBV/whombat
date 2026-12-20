/**
 * The purpose and colour picker (`MobilePurposePicker`), shared by the first start and Settings → Help & about
 * (`MobilePurposeSection`): what a Whombat is for and its default colour. The personal icon and colour are
 * saved separately on this phone.
 */
import { useMyRole, useSessionProtocol, useSetBurrowPurpose } from '@whombat/client/react';
import { purposeCards, unifiedWords, whombatIdentityWords } from '@whombat/client/unified';
import {
  BURROW_ACCENTS,
  type BurrowAccent,
  type BurrowPurpose,
  burrowAccentOf,
  purposePreset,
} from '@whombat/core';
import { protocolAtLeast, UNIFIED_APP_MINOR } from '@whombat/protocol/session';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useBurrow } from '../data/BurrowProvider';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Button, SectionLabel } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { WhombatMark, whombatAccentColor } from '../ui/WhombatMark';
import { useManaged } from './context';
import { Card } from './ui';
import { WhombatIdentityEditor } from './WhombatIdentityEditor';

/** Native compact purpose and accent picker used in onboarding and Settings → Help & about. */
export function MobilePurposePicker({
  value,
  accent,
  onChange,
  applyDefaults,
  onApplyDefaultsChange,
  disabled = false,
}: {
  value: BurrowPurpose | null;
  accent: BurrowAccent | null;
  onChange: (next: { purpose: BurrowPurpose; accent: BurrowAccent }) => void;
  applyDefaults?: boolean;
  onApplyDefaultsChange?: (apply: boolean) => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = unifiedWords(rawLocale);
  const cards = purposeCards(rawLocale);
  const effectiveAccent = accent ?? (value ? purposePreset(value).defaultAccent : 'slate');

  return (
    <View style={{ gap: 12 }}>
      <View style={{ gap: 4 }}>
        <Text size={15} weight={600} color={theme.colors.ink}>
          {w.purpose.pickerTitle}
        </Text>
        <Text size={13} color={theme.colors.mut}>
          {w.purpose.pickerSubtitle}
        </Text>
      </View>

      <View style={{ gap: 8 }}>
        {cards.map((card) => {
          const selected = value === card.purpose;
          const color = whombatAccentColor(card.accent, theme);
          return (
            <Touchable
              key={card.purpose}
              disabled={disabled}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              onPress={() => onChange({ purpose: card.purpose, accent: card.accent })}
              style={{
                minHeight: 44,
                padding: 12,
                borderRadius: 12,
                borderWidth: selected ? 2 : 1,
                borderColor: selected ? color : theme.colors.line,
                backgroundColor: theme.colors.sf,
                gap: 4,
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: color }} />
                <Text size={15} weight={600} color={theme.colors.ink}>
                  {card.label}
                </Text>
              </View>
              <Text size={13} color={theme.colors.ink2}>
                {card.summary}
              </Text>
              <Text size={12} color={theme.colors.mut}>
                {card.defaults}
              </Text>
            </Touchable>
          );
        })}
      </View>

      <View style={{ gap: 6 }}>
        <Text size={12} weight={600} color={theme.colors.mut}>
          {onApplyDefaultsChange ? whombatIdentityWords(rawLocale).defaultColour : w.purpose.accentLabel}
        </Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
          {BURROW_ACCENTS.map((c) => {
            const selected = effectiveAccent === c;
            const fill = whombatAccentColor(c, theme);
            return (
              <Touchable
                key={c}
                disabled={disabled}
                accessibilityRole="button"
                accessibilityLabel={w.accents[c]}
                accessibilityState={{ selected }}
                onPress={() => onChange({ purpose: value ?? 'general', accent: c })}
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 22,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderWidth: selected ? 2 : 0,
                  borderColor: theme.colors.ink,
                }}
              >
                <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: fill }} />
              </Touchable>
            );
          })}
        </View>
      </View>

      {onApplyDefaultsChange ? (
        <Touchable
          disabled={disabled}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: applyDefaults === true }}
          onPress={() => onApplyDefaultsChange(!applyDefaults)}
          style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10 }}
        >
          <View
            style={{
              width: 20,
              height: 20,
              borderRadius: 5,
              borderWidth: 1.5,
              borderColor: applyDefaults ? theme.colors.btn : theme.colors.line2,
              backgroundColor: applyDefaults ? theme.colors.btn : 'transparent',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {applyDefaults ? (
              <Text size={12} weight={700} color={theme.colors.btnfg}>
                ✓
              </Text>
            ) : null}
          </View>
          <Text size={13.5} color={theme.colors.ink2} style={{ flex: 1 }}>
            {w.purpose.applyDefaults}
          </Text>
        </Touchable>
      ) : null}
    </View>
  );
}

/** Settings → Help and about. Everyone can choose a local mark, only the owner can change shared defaults. */
export function MobilePurposeSection() {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const words = whombatIdentityWords(rawLocale);
  const managed = useManaged();
  const { bootstrap } = useBurrow();
  const [editing, setEditing] = useState(false);
  const name = bootstrap.burrow.name;
  const accent = burrowAccentOf(bootstrap.burrow);
  const peerId = managed?.appliancePeerId;
  return (
    <>
      {peerId ? (
        <Card label={words.title}>
          <View style={{ padding: 14, gap: 12, flexDirection: 'row', alignItems: 'center' }}>
            <WhombatMark name={name} peerId={peerId} accent={accent} size={30} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text size={15} weight={600}>
                {name}
              </Text>
              <Text size={13} color={theme.colors.mut} lh={1.4}>
                {words.here}
              </Text>
            </View>
            <Button label={words.change} variant="secondary" onPress={() => setEditing(true)} />
          </View>
          <WhombatIdentityEditor
            box={editing ? { peerId, name, accent } : null}
            onClose={() => setEditing(false)}
          />
        </Card>
      ) : null}
      <PurposeDefaults />
    </>
  );
}

function PurposeDefaults() {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = unifiedWords(rawLocale);
  const managed = useManaged();
  const { bootstrap, slug } = useBurrow();
  const myRole = useMyRole(slug);
  const protocol = useSessionProtocol();
  const setPurposeMut = useSetBurrowPurpose(slug);

  const currentPurpose = bootstrap.burrow.purpose ?? null;
  const currentAccent = burrowAccentOf(bootstrap.burrow);
  const [editing, setEditing] = useState(false);
  const [purpose, setPurpose] = useState<BurrowPurpose | null>(currentPurpose);
  const [accent, setAccent] = useState<BurrowAccent>(currentAccent);
  const [applyDefaults, setApplyDefaults] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPurpose(currentPurpose);
    setAccent(currentAccent);
  }, [currentPurpose, currentAccent]);

  const isOwner = !myRole.known || myRole.role === 'owner';
  const supported = !managed || protocolAtLeast(protocol, UNIFIED_APP_MINOR);
  if (!isOwner || !supported) return null;

  const save = async () => {
    setError(null);
    const chosenPurpose = purpose ?? 'general';
    try {
      await setPurposeMut.mutateAsync({
        params: { burrow: slug },
        body: { purpose: chosenPurpose, accent, applyDefaults },
      });
      managed?.purposeSeen?.({ purpose: chosenPurpose, accent });
      setEditing(false);
    } catch {
      setError(w.purpose.saveFailed);
    }
  };

  return (
    <View style={{ gap: 8 }}>
      <SectionLabel>{w.purpose.sectionTitle}</SectionLabel>
      <Card>
        <View style={{ padding: 14, gap: 12 }}>
          <View
            style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}
          >
            <View style={{ flex: 1, gap: 2 }}>
              <Text size={15} weight={600} color={theme.colors.ink}>
                {currentPurpose ? w.purposes[currentPurpose].label : bootstrap.burrow.name}
              </Text>
              <Text size={13} color={theme.colors.mut}>
                {w.purpose.sectionSubtitle}
              </Text>
            </View>
            <Button
              label={editing ? w.purpose.cancel : w.purpose.promptAction}
              variant="secondary"
              size="md"
              onPress={() => setEditing((o) => !o)}
            />
          </View>
          {editing ? (
            <View style={{ gap: 12, paddingTop: 8, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
              {error ? (
                <Text size={13} color={theme.colors.bad}>
                  {error}
                </Text>
              ) : null}
              <MobilePurposePicker
                value={purpose}
                accent={accent}
                onChange={(next) => {
                  setPurpose(next.purpose);
                  setAccent(next.accent);
                }}
                applyDefaults={applyDefaults}
                onApplyDefaultsChange={setApplyDefaults}
                disabled={setPurposeMut.isPending}
              />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Button
                  label={setPurposeMut.isPending ? w.purpose.saving : w.purpose.save}
                  size="md"
                  busy={setPurposeMut.isPending}
                  onPress={() => void save()}
                />
                <Button
                  label={w.purpose.cancel}
                  variant="quiet"
                  size="md"
                  onPress={() => setEditing(false)}
                />
              </View>
            </View>
          ) : null}
        </View>
      </Card>
    </View>
  );
}
