/**
 * What a file added in Finance itself goes up as (Whombat finance.md, “Documents in Files”): a photo as a receipt once
 * the box knows receipts, told by its media type or, when the browser gives none, its name; anything else as an invoice.
 */
import { describe, expect, it } from 'vitest';
import { addedFilePurpose } from './uploadPurpose';

describe('a file added on Finance’s Add menu or Documents’ drop zone', () => {
  it('goes as a receipt when it is a photo and the box knows receipts', () => {
    expect(addedFilePurpose({ name: 'bon.jpg', type: 'image/jpeg' }, true)).toBe('receipt');
    expect(addedFilePurpose({ name: 'IMG_0412.HEIC', type: '' }, true)).toBe('receipt');
  });

  it('goes as an invoice when it isn’t a photo, or the box doesn’t know receipts yet', () => {
    expect(addedFilePurpose({ name: 'factuur.pdf', type: 'application/pdf' }, true)).toBe('dossier');
    expect(addedFilePurpose({ name: 'bon.jpg', type: 'image/jpeg' }, false)).toBe('dossier');
  });
});
