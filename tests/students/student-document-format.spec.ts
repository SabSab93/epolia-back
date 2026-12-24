import { crc32 } from 'node:zlib';
import { validateStudentDocument } from '@/modules/students/verifications/student-verification-storage';
import { jpeg, png, schoolPdf } from './document-fixtures';

const pdf = schoolPdf();

it('bounds the number of PNG chunks and JPEG segments', () => {
  const empty = Buffer.alloc(12);
  empty.write('IDAT', 4);
  empty.writeUInt32BE(crc32(empty.subarray(4, 8)), 8);
  const chunks = Buffer.concat(Array(4096).fill(empty));
  const segments = Buffer.concat(
    Array(4096).fill(Buffer.from('fffe0002', 'hex')),
  );
  const fragmentedPng = Buffer.concat([
    png.subarray(0, 33),
    chunks,
    png.subarray(33),
  ]);
  const fragmentedJpeg = Buffer.concat([
    jpeg.subarray(0, 2),
    segments,
    jpeg.subarray(2),
  ]);
  expect(() => validateStudentDocument('image/png', fragmentedPng)).toThrow(
    expect.objectContaining({ status: 415 }),
  );
  expect(() => validateStudentDocument('image/jpeg', fragmentedJpeg)).toThrow(
    expect.objectContaining({ status: 415 }),
  );
});
const files = [
  ['application/pdf', pdf, 'pdf'],
  ['image/jpeg', jpeg, 'jpg'],
  ['image/png', png, 'png'],
] as const;

describe.each(files)('%s', (type, input, extension) => {
  it('passes the exact bytes through to the scanner', () => {
    const result = validateStudentDocument(type, input);
    expect(result.body).toBe(input);
    expect(result.extension).toBe(extension);
  });

  it('rejects truncation, appended content and a different declared type', () => {
    for (const bad of [
      input.subarray(0, -3),
      Buffer.concat([input, Buffer.from('extra')]),
      type === 'image/png' ? pdf : png,
    ]) {
      expect(() => validateStudentDocument(type, bad)).toThrow(
        expect.objectContaining({ status: 415 }),
      );
    }
  });
});

it('accepts a PDF cross-reference stream and refuses a missing or incorrect offset', () => {
  const stream = Buffer.from(
    '%PDF-1.7\n1 0 obj\n<</Type/XRef/Size 1>>\nstream\nabc\nendstream\nendobj\nstartxref\n9\n%%EOF',
  );
  expect(validateStudentDocument('application/pdf', stream).body).toBe(stream);
  for (const bad of [
    '%PDF-1.7\n%%EOF',
    pdf.toString().replace(/startxref\n\d+/, 'startxref\n9999999'),
  ]) {
    expect(() =>
      validateStudentDocument('application/pdf', Buffer.from(bad)),
    ).toThrow(expect.objectContaining({ status: 415 }));
  }
});

it('rejects damaged PNG checksums, invalid JPEG lengths and excessive pixel counts', () => {
  const corrupt = Buffer.from(png);
  corrupt[30] ^= 1;
  const hugePng = Buffer.from(png);
  hugePng.writeUInt32BE(10_000, 16);
  hugePng.writeUInt32BE(10_000, 20);
  hugePng.writeUInt32BE(crc32(hugePng.subarray(12, 29)), 29);
  const invalid = Buffer.from(jpeg);
  invalid.writeUInt16BE(0, 4);
  const hugeJpeg = Buffer.from(jpeg);
  const frame = hugeJpeg.indexOf(Buffer.from([0xff, 0xc2]));
  expect(frame).toBeGreaterThan(0);
  hugeJpeg.fill(255, frame + 5, frame + 9);
  for (const bad of [corrupt, hugePng]) {
    expect(() => validateStudentDocument('image/png', bad)).toThrow(
      expect.objectContaining({ status: 415 }),
    );
  }
  for (const bad of [invalid, hugeJpeg]) {
    expect(() => validateStudentDocument('image/jpeg', bad)).toThrow(
      expect.objectContaining({ status: 415 }),
    );
  }
});
