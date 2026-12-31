import { utf8Encode } from '@portalgems/core';
import { create } from 'qrcode/lib/core/qrcode.js';

/** The rows of a QR code, a "1" for each dark square; ui/QrCode.qml draws them. */
export function qrRows(text: string): string[] {
  // As bytes: from a text the library would make them with TextEncoder.
  const { modules } = create([{ data: utf8Encode(text), mode: 'byte' }]);
  const rows: string[] = [];
  for (let y = 0; y < modules.size; y++) {
    let row = '';
    for (let x = 0; x < modules.size; x++) row += modules.get(y, x) ? '1' : '0';
    rows.push(row);
  }
  return rows;
}
