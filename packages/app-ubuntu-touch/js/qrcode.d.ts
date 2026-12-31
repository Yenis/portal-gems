// The one part of the `qrcode` package that is used: the squares, without the
// drawing. The package brings no types for it.
declare module 'qrcode/lib/core/qrcode.js' {
  export function create(
    data: { data: Uint8Array; mode: 'byte' }[],
    options?: { errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H' }
  ): { modules: { size: number; get(row: number, column: number): number } };
}
