/**
 * *Add to Finance* on the share screen: a photo or PDF shared from another app goes to Finance as a receipt or invoice,
 * the business asked as *Snap receipt* asks it, photos made clean JPEGs first. Shown only while the phone shows Finance
 * and the share has a file Finance takes; when it's done the share screen closes.
 */
import { useState } from 'react';
import { View } from 'react-native';
import type { PickedFile } from '../../data/attachments';
import { financeShareFiles } from '../../data/financePhone';
import { prepareFinancePhotos } from '../../data/photoUpload';
import { usePhoneFinance } from '../../data/usePhoneFinance';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { ReceiptEuro } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { showFailure } from '../feedback';
import { useAddToFinance } from './snap';

export function ShareToFinance({ files, onDone }: { files: readonly PickedFile[]; onDone: () => void }) {
  const on = usePhoneFinance();
  const taken = financeShareFiles(files);
  if (!on || taken.photos.length + taken.pdfs.length === 0) return null;
  return <AddShare photos={taken.photos} pdfs={taken.pdfs} left={taken.left} onDone={onDone} />;
}

function AddShare({
  photos,
  pdfs,
  left,
  onDone,
}: {
  photos: PickedFile[];
  pdfs: PickedFile[];
  left: number;
  onDone: () => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const adding = useAddToFinance({ onDone });
  const [preparing, setPreparing] = useState(false);

  const add = async () => {
    setPreparing(true);
    try {
      const now = new Date();
      const clean = await prepareFinancePhotos(
        photos.map((f) => ({ uri: f.uri, fileName: f.name, mimeType: f.type, fileSize: f.size })),
        now,
        rawLocale,
      );
      if (clean.failed.length) showFailure(t('finance.snap.unreadable'), rawLocale);
      adding.add([...clean.files, ...pdfs]);
    } finally {
      setPreparing(false);
    }
  };

  return (
    <View style={{ paddingHorizontal: 16, paddingTop: 10, gap: 6 }}>
      <Button
        label={t('finance.share.add')}
        icon={ReceiptEuro}
        variant="secondary"
        busy={preparing || adding.busy}
        disabled={!adding.ready}
        onPress={() => void add()}
        accessibilityHint={t('finance.share.line')}
      />
      <Text size={12.5} color={theme.colors.mut} style={{ paddingHorizontal: 6 }}>
        {left > 0 ? t('finance.share.only') : t('finance.share.line')}
      </Text>
      {adding.sheet}
    </View>
  );
}
