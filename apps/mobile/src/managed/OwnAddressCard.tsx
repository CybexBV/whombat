/**
 * Network and access → ADDRESS (own-address.md): the box's own address, whether it works, its certificate and the
 * watch's last check, with Copy and Change, which opens the name field in place (the same check and words as the web).
 */

import {
  ownAddressCloudflareLine,
  ownAddressLeavingView,
  ownAddressRenameErrorText,
  ownAddressView,
  ownAddressWords,
  ownNameChosen,
  ownNameLine,
  ownNameText,
  ownNameZoneOf,
} from '@whombat/client/managed';
import { useOwnNameCheck } from '@whombat/client/managed/react';
import { type ApplianceStatus, sessionOps } from '@whombat/client/session';
import { ownAddressLabelOf } from '@whombat/protocol';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { showNotice } from '../screens/feedback';
import { Text } from '../theme/Text';
import { TextInput } from '../theme/TextInput';
import { useTheme } from '../theme/theme';
import { copyToClipboard } from '../ui/clipboard';
import { Button } from '../ui/primitives';
import { useManagedOrThrow } from './context';
import { Card, ErrorLine, Note, Row } from './ui';

/**
 * ADDRESS: the box's own address, whether it works, its certificate and the watch's last check; Cloudflare's
 * certificates for `*.whombat.app` while they last; the old address while it still works after a change; and Change,
 * which opens the name field in place (the same check and words as the web).
 */
export function OwnAddressCard({
  own,
  onChanged,
}: {
  own: NonNullable<ApplianceStatus['ownAddress']>;
  onChanged: () => void;
}) {
  const { rawLocale } = useI18n();
  const ownAddressWordsHere = ownAddressWords(rawLocale);

  const managed = useManagedOrThrow();
  const theme = useTheme();
  const v = ownAddressView(own, undefined, rawLocale);
  const t = ownAddressWordsHere.settings;
  const leaving = ownAddressLeavingView(own, undefined, undefined, rawLocale);
  const cloudflare = ownAddressCloudflareLine(own.host, undefined, rawLocale);
  const [changing, setChanging] = useState(false);
  // What the box says now is what the next connection dials (a change made elsewhere included).
  const seen = managed.ownAddressSeen;
  useEffect(() => seen?.(own), [seen, own]);
  return (
    <Card label={t.section}>
      <Row
        first
        dot={v.tone}
        dotLabel={v.state}
        title={v.address}
        body={v.state}
        meta={[v.certificate, v.lastCheck, ...v.missed].filter(Boolean).join('\n')}
        action={
          <Button
            variant="secondary"
            label={t.copy}
            onPress={() => void copyToClipboard(v.url, t.copied, rawLocale)}
          />
        }
      >
        {cloudflare ? (
          <Text size={13} lh={1.4} color={theme.colors.mut}>
            {cloudflare}
          </Text>
        ) : null}
      </Row>
      {leaving ? <Row dot="mut" title={leaving.host} body={leaving.line} /> : null}
      <View style={{ padding: 16, gap: 10, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
        {changing ? (
          <ChangeAddress
            own={own}
            onCancel={() => setChanging(false)}
            onDone={(next) => {
              setChanging(false);
              seen?.(next);
              showNotice(ownNameText(rawLocale).changed(next.host));
              onChanged();
            }}
          />
        ) : (
          <Button
            variant="secondary"
            label={ownNameText(rawLocale).change}
            onPress={() => setChanging(true)}
          />
        )}
      </View>
    </Card>
  );
}

/** The name field `[ name ].whombat.app` with its live check, what happens to the old address, and Change address. */
function ChangeAddress({
  own,
  onCancel,
  onDone,
}: {
  own: NonNullable<ApplianceStatus['ownAddress']>;
  onCancel: () => void;
  onDone: (own: NonNullable<ApplianceStatus['ownAddress']>) => void;
}) {
  const { rawLocale } = useI18n();
  const { session } = useManagedOrThrow();
  const theme = useTheme();
  const N = ownNameText(rawLocale);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { check, type } = useOwnNameCheck(
    (label) => sessionOps.ownAddressCheck(session, label),
    ownAddressLabelOf(own.host),
  );
  const label = ownNameChosen(check);
  const zone = ownNameZoneOf(check.kind === 'done' && check.host ? check.host : own.host);
  const line = ownNameLine(check, zone, rawLocale);
  const lineColor =
    line?.tone === 'ok' ? theme.colors.ok : line?.tone === 'bad' ? theme.colors.bad : theme.colors.mut;
  const submit = async () => {
    if (!label) return;
    setBusy(true);
    setProblem(null);
    try {
      onDone((await sessionOps.ownAddressRename(session, label)).ownAddress);
    } catch (error) {
      setProblem(ownAddressRenameErrorText(error, rawLocale));
      setBusy(false);
    }
  };
  return (
    <>
      <Text size={11.5} mono color={theme.colors.mut}>
        {N.label.toUpperCase()}
      </Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <TextInput
          value={typed}
          onChangeText={(next) => {
            const name = next.toLowerCase().replace(/\s/g, '');
            setTyped(name);
            setProblem(null);
            type(name);
          }}
          accessibilityLabel={N.label}
          placeholder={N.placeholder}
          placeholderTextColor={theme.colors.placeholder}
          selectionColor={theme.colors.brand}
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          maxLength={64}
          style={{
            flex: 1,
            minHeight: 48,
            paddingHorizontal: 14,
            borderRadius: 14,
            borderWidth: 1,
            borderColor: line?.tone === 'bad' ? theme.colors.bad : theme.colors.line2,
            backgroundColor: theme.colors.sf,
            color: theme.colors.ink,
            fontSize: 16,
          }}
        />
        <Text size={16} color={theme.colors.ink2}>
          {`.${zone}`}
        </Text>
      </View>
      {line ? (
        <Text size={13} lh={1.4} color={lineColor} accessibilityLiveRegion="polite">
          {line.text}
        </Text>
      ) : null}
      <Text size={13} lh={1.4} color={theme.colors.mut}>
        {N.privacy}
      </Text>
      <Note text={N.explain} />
      <ErrorLine text={problem} />
      <Button
        label={busy ? N.changing : N.changeAddress}
        busy={busy}
        disabled={!label}
        onPress={() => void submit()}
      />
      <Button label={N.cancel} variant="quiet" disabled={busy} onPress={onCancel} />
    </>
  );
}
