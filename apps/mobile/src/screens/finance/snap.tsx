/**
 * *Snap receipt* and *Add to Finance* (docs/decisions/finance.md, “Finance on the phone”): a photo from the camera or
 * the library is turned into a JPEG first, as Files does, so no location or other metadata leaves the phone; then the
 * business it is for (asked only when more than one trades today, with *Not sure* for Finance to work out), and it goes
 * up as a receipt, ending in a short “Added to …”. Shared photos and PDFs take the same way.
 */

import { invoiceFileAllowed } from '@whombat/client/finance/photo';
import { useFinanceAdministrations, useFinanceUpload } from '@whombat/client/finance/react';
import { useSessionProtocol } from '@whombat/client/react';
import { FINANCE_RECEIPTS_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { useCallback, useMemo, useRef, useState } from 'react';
import { Alert, Linking, View } from 'react-native';
import { fromDocumentAsset, type PickedFile } from '../../data/attachments';
import { useBurrowBase } from '../../data/BurrowProvider';
import { chosenFileHead, prepareChosenFiles } from '../../data/financeFiles';
import { type PhoneBusiness, phoneToday, snapChoice, snapDone } from '../../data/financePhone';
import { prepareFinancePhoto, prepareFinancePhotos } from '../../data/photoUpload';
import { releasePrepared } from '../../data/uploadCopies';
import { usePhoneFinance } from '../../data/usePhoneFinance';
import { useI18n, useMobileT } from '../../i18n';
import { expoFileApi } from '../../managed/expoFiles';
import { fileChunkSource } from '../../managed/files';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Sheet, useAfterSheet } from '../../ui/sheet';
import { Touchable } from '../../ui/Touchable';
import { showFailure, showNotice } from '../feedback';

/** A photo is a receipt; a PDF is read as an invoice or receipt, as Files sends them. */
function purposeOf(file: PickedFile, receipts: boolean): 'receipt' | 'dossier' {
  return receipts && file.type.startsWith('image/') ? 'receipt' : 'dossier';
}

/**
 * Sending files to Finance, with the business asked first when it must be: `add(files)` sends them (or opens the
 * sheet), `sheet` is the business sheet to render, `busy` while files go up.
 */
export function useAddToFinance(options: { onDone?: (note: string) => void } = {}) {
  const { slug } = useBurrowBase();
  const { rawLocale } = useI18n();
  const { t, tp } = useMobileT();
  const theme = useTheme();
  const finance = useFinanceUpload(slug);
  const receipts = protocolAtLeast(useSessionProtocol(), FINANCE_RECEIPTS_MINOR);
  // The businesses are read only while the phone shows Finance: nobody else may ask for them.
  const admins = useFinanceAdministrations(usePhoneFinance() ? { params: { burrow: slug } } : null);
  const businesses = useMemo<PhoneBusiness[]>(() => admins.data?.administrations ?? [], [admins.data]);
  const [waiting, setWaiting] = useState<readonly PickedFile[] | null>(null);
  const [busy, setBusy] = useState(false);
  // One batch at a time: a second tap while one goes up would end the first one's busy state early.
  const going = useRef(false);
  const after = useAfterSheet();
  const onDone = useRef(options.onDone);
  onDone.current = options.onDone;

  const send = useCallback(
    async (files: readonly PickedFile[], business: PhoneBusiness | null) => {
      if (!files.length) return;
      if (going.current) {
        releasePrepared(files);
        return;
      }
      going.current = true;
      setBusy(true);
      let added = 0;
      // Bytes the box already has come back as the document that is there: said as such, not as added.
      let already = 0;
      try {
        for (const file of files) {
          // Read by offset from the file, one chunk at a time, as every other upload from the phone.
          const source = fileChunkSource(expoFileApi, file, rawLocale);
          try {
            const sent = await finance.upload(source, {
              purpose: purposeOf(file, receipts),
              ...(business ? { administrationId: business.id } : {}),
            });
            if (sent.duplicate) already += 1;
            else added += 1;
          } finally {
            source.close();
          }
        }
      } catch {
        showFailure(t('finance.snap.failed'), rawLocale);
      } finally {
        going.current = false;
        setBusy(false);
        // Sent or not, the JPEGs made for these photos aren't needed any more.
        releasePrepared(files);
      }
      if (added > 0 || already > 0) {
        const note = added > 0 ? snapDone(business, added, rawLocale) : tp('finance.snap.already', already);
        showNotice(note);
        onDone.current?.(note);
      }
    },
    [finance, rawLocale, receipts, t, tp],
  );

  const add = useCallback(
    (files: readonly PickedFile[]) => {
      if (!files.length) return;
      if (going.current) {
        releasePrepared(files);
        return;
      }
      const choice = snapChoice(businesses, phoneToday());
      if (choice.kind === 'pick') setWaiting(files);
      else void send(files, choice.kind === 'one' ? choice.business : null);
    },
    [businesses, send],
  );

  const choices = snapChoice(businesses, phoneToday());
  const pick = (business: PhoneBusiness | null) => {
    const files = waiting;
    setWaiting(null);
    if (files) after.later(() => void send(files, business));
  };
  const rows: { key: string; label: string; line?: string; business: PhoneBusiness | null }[] = [
    ...(choices.kind === 'pick' ? choices.businesses : []).map((b) => ({
      key: b.id,
      label: b.name,
      business: b,
    })),
    { key: 'unsure', label: t('finance.snap.notSure'), line: t('finance.snap.notSureLine'), business: null },
  ];
  const sheet = (
    <Sheet
      visible={waiting !== null}
      onClose={() => {
        // Closed without a business: nothing goes up, and the JPEGs made for it go.
        if (waiting) releasePrepared(waiting);
        setWaiting(null);
      }}
      onDismissed={after.onDismissed}
      label={t('finance.snap.which')}
    >
      <Text
        size={17}
        weight={600}
        accessibilityRole="header"
        style={{ paddingHorizontal: 22, paddingBottom: 8 }}
      >
        {t('finance.snap.which')}
      </Text>
      {rows.map((row) => (
        <Touchable
          key={row.key}
          onPress={() => pick(row.business)}
          feedback="wash"
          accessibilityRole="button"
          accessibilityLabel={row.line ? `${row.label}. ${row.line}` : row.label}
          style={{
            minHeight: 52,
            justifyContent: 'center',
            paddingHorizontal: 22,
            paddingVertical: 10,
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
          }}
        >
          <Text size={16} weight={500}>
            {row.label}
          </Text>
          {row.line ? (
            <Text size={13} color={theme.colors.mut} style={{ marginTop: 2 }}>
              {row.line}
            </Text>
          ) : null}
        </Touchable>
      ))}
      <View style={{ height: 8 }} />
    </Sheet>
  );
  return { add, sheet, busy, ready: admins.data !== undefined };
}

/** *Snap receipt*: the camera (or the library), the photo made a clean JPEG, then `useAddToFinance`. */
export function useSnapReceipt() {
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const adding = useAddToFinance();
  const { add } = adding;

  const take = useCallback(
    async (from: 'camera' | 'library') => {
      if (from === 'camera') {
        const permission = await ImagePicker.requestCameraPermissionsAsync();
        if (!permission.granted) {
          Alert.alert(
            t('screens.camera-is-off-for-whombat'),
            t('screens.allow-the-camera-in-your-phones-settings-to'),
            permission.canAskAgain
              ? [{ text: 'OK' }]
              : [
                  { text: t('screens2.common.cancel'), style: 'cancel' },
                  { text: t('screens2.chat.openSettings'), onPress: () => void Linking.openSettings() },
                ],
          );
          return;
        }
      }
      const result =
        from === 'camera'
          ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], exif: false, quality: 1 })
          : await ImagePicker.launchImageLibraryAsync({
              mediaTypes: ['images'],
              allowsMultipleSelection: true,
              selectionLimit: 10,
              exif: false,
              quality: 1,
            });
      if (result.canceled) return;
      const photos = await prepareFinancePhotos(result.assets, new Date(), rawLocale);
      if (photos.failed.length) showFailure(t('finance.snap.unreadable'), rawLocale);
      add(photos.files);
    },
    [add, rawLocale, t],
  );

  return { ...adding, take };
}

/**
 * One file for a payment's missing invoice (*Add the invoice*): a photo from the camera or the photos, made a clean JPEG
 * as every Finance photo is, or a file (an e-invoice, a PDF, or a photo chosen as a file, converted the same). Null when
 * nothing was chosen, the camera is off (the owner is told how to turn it on) or the file can't be used (said).
 */
export async function pickInvoiceFile(
  from: 'camera' | 'photos' | 'files',
  locale: string,
  t: ReturnType<typeof useMobileT>['t'],
): Promise<{ file: PickedFile; photo: boolean } | null> {
  if (from === 'files') {
    const result = await DocumentPicker.getDocumentAsync({ multiple: false, copyToCacheDirectory: true });
    if (result.canceled) return null;
    const now = new Date();
    const picked = await prepareChosenFiles(
      result.assets.slice(0, 1),
      (file, index) =>
        prepareFinancePhoto(
          {
            uri: file.uri,
            fileName: file.name,
            mimeType: file.mimeType ?? null,
            fileSize: file.size ?? null,
          },
          index,
          now,
          locale,
        ),
      fromDocumentAsset,
      // The bytes say what a file is: a photo named `scan.bin` is converted all the same.
      (file) => chosenFileHead(expoFileApi, file),
    );
    const photo = picked.photos[0];
    if (photo) return { file: photo, photo: true };
    const file = picked.files[0];
    if (file && invoiceFileAllowed(file.name, file.type)) return { file, photo: false };
    if (file) releasePrepared([file]);
    showFailure(t(picked.failed.length ? 'finance.snap.unreadable' : 'finance.inv.fileWrong'), locale);
    return null;
  }
  if (from === 'camera') {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      Alert.alert(
        t('screens.camera-is-off-for-whombat'),
        t('screens.allow-the-camera-in-your-phones-settings-to'),
        permission.canAskAgain
          ? [{ text: 'OK' }]
          : [
              { text: t('screens2.common.cancel'), style: 'cancel' },
              { text: t('screens2.chat.openSettings'), onPress: () => void Linking.openSettings() },
            ],
      );
      return null;
    }
  }
  const result =
    from === 'camera'
      ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], exif: false, quality: 1 })
      : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], exif: false, quality: 1 });
  if (result.canceled) return null;
  const photos = await prepareFinancePhotos(result.assets.slice(0, 1), new Date(), locale);
  const photo = photos.files[0];
  if (!photo) {
    showFailure(t('finance.snap.unreadable'), locale);
    return null;
  }
  return { file: photo, photo: true };
}
