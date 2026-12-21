import type { DashPeople } from '@whombat/client/home-box-app/react';
import { Camera, Image as ImageIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { useWebI18n } from '../../i18n/provider';
import s from './DashboardPeople.module.css';
import type { DashCtx } from './dashboardSections';

type Props = {
  read: Pick<DashPeople, 'pending' | 'setPhoto'>;
  photo: string | undefined;
  w: DashCtx['w']['people'];
};
export function PeoplePhoto(props: Props) {
  const { t } = useWebI18n();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <Button
        size="sm"
        aria-haspopup="dialog"
        iconStart={<Icon icon={Camera} size={16} />}
        onClick={() => setOpen(true)}
      >
        {t(props.photo ? 'peopleWeb.changePhoto' : 'peopleWeb.addPhoto')}
      </Button>
      {open ? (
        <Modal open onOpenChange={setOpen} className={s.dialog}>
          <ModalTitle className={s.title}>{t('peopleWeb.photo')}</ModalTitle>
          <Crop {...props} close={close} />
        </Modal>
      ) : null}
    </>
  );
}

function Crop({ read, w, photo, close }: Props & { close: () => void }) {
  const { t } = useWebI18n();
  const [image, setImage] = useState<ImageBitmap | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [crop, setCrop] = useState({ zoom: 1, horizontal: 50, vertical: 50 });
  const preview = useRef<HTMLCanvasElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const touch = navigator.maxTouchPoints > 0;
  const pick = (input: HTMLInputElement) => {
    const file = input.files?.[0];
    if (file) void choose(file);
    input.value = '';
  };
  const current = () => preview.current?.isConnected && document.visibilityState === 'visible';
  useEffect(() => () => image?.close(), [image]);
  useEffect(() => {
    if (!image) return;
    const ctx = preview.current?.getContext('2d');
    if (!ctx) return;
    const side = Math.min(image.width, image.height) / crop.zoom;
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, 480, 480);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(
      image,
      ((image.width - side) * crop.horizontal) / 100,
      ((image.height - side) * crop.vertical) / 100,
      side,
      side,
      0,
      0,
      480,
      480,
    );
  }, [image, crop]);
  async function choose(file: File) {
    setError('');
    setBusy(true);
    setImage(null);
    try {
      if (file.size > 20 * 1024 * 1024) throw new Error();
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      if (!current()) {
        bitmap.close();
        return;
      }
      setCrop({ zoom: 1, horizontal: 50, vertical: 50 });
      setImage(bitmap);
    } catch {
      setError(t('peopleWeb.invalidPhoto'));
    } finally {
      setBusy(false);
    }
  }
  async function save(remove: boolean) {
    if (!current() || busy || read.pending || !preview.current) return;
    setBusy(true);
    try {
      let jpeg: string | null = null;
      // Re-encode only the reviewed pixels, stripping EXIF (including GPS) and the unused edges.
      if (!remove) {
        for (const size of [480, 360, 240]) {
          const out = document.createElement('canvas');
          out.width = size;
          out.height = size;
          const ctx = out.getContext('2d');
          if (!ctx) break;
          ctx.drawImage(preview.current, 0, 0, size, size);
          const value = out.toDataURL('image/jpeg', 0.82).split(',')[1];
          if (value && value.length <= 48000) {
            jpeg = value;
            break;
          }
        }
        if (!jpeg) throw new Error();
      }
      if (await read.setPhoto?.(jpeg)) close();
      else setError(w.failed);
    } catch {
      setError(t('peopleWeb.invalidPhoto'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <p>{t('peopleWeb.photoHint')}</p>
      {!image && photo ? <img className={s.crop} src={photo} alt={t('peopleWeb.photo')} /> : null}
      {touch ? (
        <>
          <Button
            iconStart={<Icon icon={Camera} size={17} />}
            disabled={busy || read.pending}
            onClick={() => camera.current?.click()}
          >
            {t('peopleWeb.takePhoto')}
          </Button>
          <input
            hidden
            ref={camera}
            type="file"
            capture="user"
            accept="image/*"
            disabled={busy || read.pending}
            aria-label={t('peopleWeb.takePhoto')}
            onChange={(e) => pick(e.target)}
          />
        </>
      ) : null}
      <Button
        variant={image ? 'secondary' : 'primary'}
        iconStart={<Icon icon={ImageIcon} size={17} />}
        disabled={busy || read.pending}
        onClick={() => fileInput.current?.click()}
      >
        {t(touch ? 'peopleWeb.gallery' : 'peopleWeb.choosePhoto')}
      </Button>
      <input
        ref={fileInput}
        hidden
        type="file"
        accept="image/*"
        disabled={busy || read.pending}
        aria-label={t('peopleWeb.choosePhoto')}
        onChange={(e) => pick(e.target)}
      />
      <canvas className={s.crop} hidden={!image} ref={preview} width={480} height={480} />
      {image
        ? (['zoom', 'horizontal', 'vertical'] as const).map((field) => (
            <label key={field} className={s.slider}>
              {t(`peopleWeb.${field}`)}
              <input
                type="range"
                min={field === 'zoom' ? 1 : 0}
                max={field === 'zoom' ? 4 : 100}
                step={field === 'zoom' ? 0.05 : 1}
                value={crop[field]}
                onChange={(e) => setCrop({ ...crop, [field]: Number(e.target.value) })}
              />
            </label>
          ))
        : null}
      {error ? <p role="alert">{error}</p> : null}
      <div className={s.actions}>
        <Button onClick={close}>{w.cancel}</Button>
        {photo ? (
          <Button disabled={busy || read.pending} onClick={() => void save(true)}>
            {t('peopleWeb.removePhoto')}
          </Button>
        ) : null}
        {image ? (
          <Button variant="primary" disabled={busy || read.pending} onClick={() => void save(false)}>
            {t('peopleWeb.savePhoto')}
          </Button>
        ) : null}
      </div>
    </>
  );
}
