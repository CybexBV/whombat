/** The last look before Home saves something, in a sheet of its own so it always starts at its first detail. Only what
 * the box itself sent back can be confirmed here. */
import {
  fillWords,
  type KnxMappedDevice,
  knxPointNames,
  knxReadingText,
  knxSetupWords,
  knxSharedLines,
  knxUnseenBlind,
  type KnxDevicesReview as Review,
} from '@whombat/client/home-box-app';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { HomeCard, HomeCardHead, HomeHeading } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { Cable } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Sheet, SheetScrollView } from '../ui/sheet';
import { Tick } from './HomeChoices';
import { KNX_KIND_ICONS, KnxFacts, type KnxForm } from './HomeKnxSetupDevices';
import { Hint, NoteBox } from './parts';
import { Note } from './setupParts';

function DeviceCard({
  k,
  w,
  device,
  children,
}: KnxForm & { device: Pick<KnxMappedDevice, 'kind' | 'name' | 'room'>; children?: ReactNode }) {
  const room = k.rooms.find((one) => one.id === device.room);
  return (
    <HomeCard>
      <HomeCardHead
        icon={KNX_KIND_ICONS[device.kind]}
        title={device.name}
        sub={`${w.kind[device.kind]} · ${room ? `${room.name} · ${room.floor}` : w.noRoom}`}
      />
      <View style={{ padding: 16, paddingTop: 4, gap: 10 }}>{children}</View>
    </HomeCard>
  );
}

function useWordsOf({ w }: KnxForm, review: Review): { title: string; confirm: string } {
  const { rawLocale } = useI18n();
  const sw = knxSetupWords(rawLocale);
  switch (review.kind) {
    case 'interface':
      return { title: sw.reviewInterface, confirm: sw.saveInterface };
    case 'add':
      return { title: w.review.add, confirm: w.review.confirmAdd(review.devices.length) };
    case 'change':
      return { title: w.review.change, confirm: w.review.confirmChange };
    case 'enable':
      return { title: w.review.enable, confirm: w.review.confirmEnable };
    case 'disable':
      return { title: w.review.disable, confirm: w.review.confirmDisable };
    case 'remove':
      return {
        title: fillWords(w.review.remove, { name: review.device.name }),
        confirm: w.review.confirmRemove,
      };
  }
}

export function KnxDevicesReview({ k, w, review }: KnxForm & { review: Review }) {
  const { title, confirm } = useWordsOf({ k, w }, review);
  const back = () => k.cancelReview();
  const used = 'used' in review ? review.used : 0;
  const nothing = review.kind === 'enable' && !review.points.length;
  return (
    <Sheet visible label={title} onClose={back} dismissible={!k.busy}>
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingVertical: 12, gap: 12 }}>
        <HomeHeading title={title} />
        <Body k={k} w={w} review={review} />
        {used > 0 ? <Note warn>{w.review.used(used)}</Note> : null}
        <Hint>{w.review.expiry}</Hint>
        <Button wrap label={confirm} disabled={!!k.busy || nothing} onPress={() => void k.confirm()} />
        <Button
          wrap
          variant="secondary"
          label={k.draft ? w.back : w.cancel}
          disabled={!!k.busy}
          onPress={back}
        />
      </SheetScrollView>
    </Sheet>
  );
}

function Body({ k, w, review }: KnxForm & { review: Review }) {
  const { rawLocale } = useI18n();
  const form = { k, w };
  const lines = 'shared' in review ? knxSharedLines(review.shared, k.status, w, k.draft?.base?.device) : [];
  const shared = (index: number) =>
    lines.filter((line) => line.index === index).map((line) => <NoteBox key={line.key}>{line.text}</NoteBox>);
  switch (review.kind) {
    case 'interface': {
      const sw = knxSetupWords(rawLocale);
      return (
        <>
          <HomeCard>
            <HomeCardHead icon={Cable} title={sw.chosen} sub={review.name} />
            <View style={{ padding: 16, paddingTop: 4, gap: 10 }}>
              <Text size={15} weight={600}>
                {review.address}
              </Text>
              <Hint>{sw.interfaceReview}</Hint>
            </View>
          </HomeCard>
          {review.previous && review.previous !== review.address ? (
            <>
              <Hint>{`${sw.previous} · ${review.previous}`}</Hint>
              <Note warn>{w.replace}</Note>
            </>
          ) : null}
        </>
      );
    }
    case 'add':
      return (
        <>
          {review.devices.map((device, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a new device has no id yet, and the review never reorders.
            <DeviceCard key={index} {...form} device={device}>
              <KnxFacts w={w} device={device} />
              {shared(index)}
            </DeviceCard>
          ))}
          <Hint>{w.review.addHint}</Hint>
        </>
      );
    case 'change':
      return (
        <>
          <DeviceCard {...form} device={review.to}>
            <KnxFacts w={w} device={review.to} />
            {shared(0)}
          </DeviceCard>
          <Hint>
            {review.again.length
              ? `${w.review.changeHint} ${fillWords(w.review.changeAgain, { points: knxPointNames(review.again, w) })}`
              : w.review.changeNone}
          </Hint>
        </>
      );
    case 'enable': {
      const { device } = review;
      const points = device.kind === 'button' ? [] : device.points;
      return (
        <>
          <DeviceCard {...form} device={device}>
            <Text size={13.5} weight={600}>
              {w.review.enablePoints}
            </Text>
            {points
              .filter((p) => review.offered.includes(p.point))
              .map((p) => (
                <View key={p.point}>
                  <Tick
                    label={w.point[p.point]}
                    checked={review.points.includes(p.point)}
                    disabled={!!k.busy}
                    onChange={(on) => void k.choosePoint(p.point, on)}
                  />
                  <Hint>
                    {[
                      `${w.form.command} ${p.command}`,
                      p.feedback ? `${w.form.feedback} ${p.feedback}` : null,
                      p.reading ? `${w.reading}: ${knxReadingText(p, rawLocale)}` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Hint>
                </View>
              ))}
          </DeviceCard>
          {knxUnseenBlind(device.kind, points) ? <NoteBox>{w.review.blindNote}</NoteBox> : null}
          <Note warn>{w.review.enableHint}</Note>
        </>
      );
    }
    case 'disable':
    case 'remove':
      return (
        <>
          <DeviceCard {...form} device={review.device}>
            <KnxFacts w={w} device={review.device} />
          </DeviceCard>
          <Hint>{review.kind === 'disable' ? w.review.disableHint : w.review.removeHint}</Hint>
        </>
      );
  }
}
