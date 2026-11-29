import { QrCode } from '../../components/QrCode';
import tw from './ThisWhombat.module.css';

/** A link the box made as a QR code on its light plate, for adding a device or inviting someone. */
export function LinkQr({ link, label }: { link: string; label: string }) {
  return (
    <span className={tw.qrPlate} data-local-link={link}>
      <QrCode value={link} size={184} label={label} />
    </span>
  );
}
