import { crc32 } from 'node:zlib';

// Bound synchronous work even if a small file contains thousands of tiny chunks.
const maxImageSections = 4096;
// Inspect the container without rendering a PDF or expanding image data in the API.
// These are preflight checks. Every accepted file still goes through ClamAV.
function validDimensions(width: number, height: number) {
  return width > 0 && height > 0 && width * height <= 50_000_000;
}

export function hasPdfStructure(body: Buffer) {
  if (!/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(body.toString('latin1', 0, 9)))
    return false;
  const tail = body.toString('latin1', Math.max(0, body.length - 1024));
  const reference = /startxref\s+([0-9]{1,10})\s+%%EOF\s*$/.exec(tail);
  if (!reference) return false;
  const offset = Number(reference[1]);
  if (offset < 9 || offset >= body.length) return false;
  // Both classic cross-reference tables and PDF 1.5+ cross-reference streams.
  const section = body.toString('latin1', offset, offset + 1024);
  if (/^xref\s+\d+\s+\d+\s/.test(section)) return true;
  return (
    /^\d+\s+\d+\s+obj\s*<</.test(section) &&
    /\/Type\s*\/XRef\b/.test(section.split('stream', 1)[0])
  );
}

export function hasPngStructure(body: Buffer) {
  if (!body.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    return false;
  let hasPixels = false;
  let offset = 8;
  for (
    let count = 0;
    count < maxImageSections && offset + 12 <= body.length;
    count++
  ) {
    const length = body.readUInt32BE(offset);
    const end = offset + 8 + length;
    if (end + 4 > body.length) return false;
    const tag = body.toString('latin1', offset + 4, offset + 8);
    if (offset === 8) {
      if (tag !== 'IHDR' || length !== 13) return false;
      if (!validDimensions(body.readUInt32BE(16), body.readUInt32BE(20)))
        return false;
    } else if (tag === 'IHDR' || tag === 'acTL') return false;
    if (crc32(body.subarray(offset + 4, end)) !== body.readUInt32BE(end))
      return false;
    if (tag === 'IDAT' && length > 0) hasPixels = true;
    if (tag === 'IEND')
      return hasPixels && length === 0 && end + 4 === body.length;
    offset = end + 4;
  }
  return false;
}

export function hasJpegStructure(body: Buffer) {
  if (
    body.length < 4 ||
    body.readUInt16BE(0) !== 0xffd8 ||
    body.readUInt16BE(body.length - 2) !== 0xffd9
  )
    return false;
  let offset = 2;
  let frame = false;
  for (
    let count = 0;
    count < maxImageSections && offset < body.length - 2;
    count++
  ) {
    if (body[offset] !== 0xff) return false;
    while (body[offset] === 0xff) offset++;
    const marker = body[offset++];
    if (offset + 2 > body.length - 2) return false;
    const length = body.readUInt16BE(offset);
    if (length < 2 || offset + length > body.length - 2) return false;
    if (marker === 0xda)
      return frame && length >= 8 && offset + length < body.length - 2;
    if (marker >= 0xc0 && marker <= 0xc3) {
      if (frame || length < 11) return false;
      const height = body.readUInt16BE(offset + 3);
      const width = body.readUInt16BE(offset + 5);
      if (!validDimensions(width, height)) return false;
      frame = true;
    }
    offset += length;
  }
  return false;
}
