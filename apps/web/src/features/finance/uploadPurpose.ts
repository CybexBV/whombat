/**
 * What a file added in Finance itself is for (Whombat finance.md, “Documents in Files”): the same rule as Files at the
 * top of a business (`shelfUploadPurpose`), so a photo goes as a receipt, with the receipt's flow, its HEIF check and
 * the early AI read, once the box knows receipts; anything else (a PDF, an e-invoice) is read as an invoice.
 */
import { shelfUploadPurpose } from '@whombat/client/finance/files';
import { financePhotoType } from '@whombat/client/finance/photo';

/** Whether a file is a photo, told as Files tells it: a picture's media type, or a photo's file name. */
export function isPhotoFile(file: { name: string; type: string }): boolean {
  return file.type.startsWith('image/') || financePhotoType(file.name, file.type) !== null;
}

/** The purpose a file added on Finance's Add menu or Documents' drop zone goes up with. */
export function addedFilePurpose(
  file: { name: string; type: string },
  receipts: boolean,
): 'receipt' | 'dossier' {
  return shelfUploadPurpose({}, { photo: isPhotoFile(file), receipts }) === 'receipt' ? 'receipt' : 'dossier';
}
