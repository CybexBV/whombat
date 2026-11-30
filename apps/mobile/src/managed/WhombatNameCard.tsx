/**
 * Help and about → NAME on the phone (docs/decisions/settings-pages.md STP-09), as on the web: the Whombat's own name,
 * the one in the side bar, with Rename. The box renames its burrow and gives the new name to its screen and its account
 * by itself; where the phone has the organization's list, it renames it there too.
 */
import { WHOMBAT_NAME_MAX, whombatNameError, whombatNameText } from '@whombat/client/managed';
import { useRenameBurrow } from '@whombat/client/react';
import { useState } from 'react';
import { View } from 'react-native';
import { useBurrow } from '../data/BurrowProvider';
import { useI18n } from '../i18n';
import { showNotice } from '../screens/feedback';
import { Button } from '../ui/primitives';
import { useManagedOrThrow } from './context';
import { Card, ErrorLine, Field, Row } from './ui';

export function WhombatNameCard() {
  const { rawLocale } = useI18n();
  const T = whombatNameText(rawLocale);
  const { slug, bootstrap } = useBurrow();
  const managed = useManagedOrThrow();
  const rename = useRenameBurrow(slug);
  const name = bootstrap.burrow.name;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    const next = value.trim();
    const invalid = whombatNameError(next);
    if (invalid) return setError(invalid);
    if (next === name) return setEditing(false);
    setBusy(true);
    try {
      await rename.mutateAsync({ params: { burrow: slug }, body: { name: next } });
      // The organization's list takes it too, where the phone has one; the box has it either way.
      if (managed.control && !managed.community)
        await managed.control
          .renameAppliance({ orgId: managed.orgId, device: managed.applianceId, name: next })
          .catch(() => {});
      setEditing(false);
      showNotice(T.done(next));
    } catch {
      setError(T.failed);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card label={T.section}>
      {editing ? (
        <View style={{ gap: 12, padding: 16 }}>
          <Field
            label={T.field}
            value={value}
            onChangeText={(v) => {
              setValue(v);
              setError(null);
            }}
            placeholder={T.placeholder}
            maxLength={WHOMBAT_NAME_MAX}
            autoCapitalize="words"
            autoFocus
            returnKeyType="done"
            onSubmitEditing={() => void save()}
          />
          <ErrorLine text={error} />
          <Button label={busy ? T.saving : T.save} busy={busy} onPress={() => void save()} />
          <Button label={T.cancel} variant="quiet" onPress={() => setEditing(false)} />
        </View>
      ) : (
        <Row
          first
          title={name}
          body={T.meta}
          action={
            <Button
              variant="secondary"
              label={T.rename}
              accessibilityLabel={T.renameLabel(name)}
              onPress={() => {
                setValue(name);
                setError(null);
                setEditing(true);
              }}
            />
          }
        />
      )}
    </Card>
  );
}
