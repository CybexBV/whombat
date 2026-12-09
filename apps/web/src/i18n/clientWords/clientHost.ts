/**
 * The words of this Whombat's own Tailscale, network, Bluetooth, hardware and mail,
 * read in the page's language (`../clientWords.ts`).
 */
import { bluetoothText, hardwareText, mailText, networkText, tailscaleText } from '@whombat/client';
import { liveText } from './liveText';

export const BLUETOOTH_TEXT = /*#__PURE__*/ liveText(bluetoothText);
export const HARDWARE_TEXT = /*#__PURE__*/ liveText(hardwareText);
export const MAIL_TEXT = /*#__PURE__*/ liveText(mailText);
export const NETWORK_TEXT = /*#__PURE__*/ liveText(networkText);
export const TAILSCALE_TEXT = /*#__PURE__*/ liveText(tailscaleText);
