// SPDX-License-Identifier: GPL-3.0-or-later
// TI container validation uses the format documented by ce-link and FlowCE.
const root = 'Graphite-Credits-Update-Calculator-Kit/SEND-TO-CALCULATOR/';
const fingerprint = 'eea330b3b4d1b74069b1c1af96403edebd79eb9b995f46f9721a84b24f17de8b';
const files = ['clibs.8xg', ...Array.from({ length: 7 }, (_, index) => `TC21W0${index}.8xv`), 'GRAPHITE.8xp'];
const libraryNames = ['LibLoad', 'GRAPHX', 'FONTLIBC', 'KEYPADC', 'FILEIOC',
  'USBDRVCE', 'SRLDRVCE', 'MSDDRVCE', 'FATDRVCE', 'LCDDRVCE'];
const decode = new TextDecoder();

export function parseVariables(bytes, file) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const word = offset => view.getUint16(offset, true);
  const invalid = () => new Error(`Invalid Graphite kit file: ${file}.`);
  if (bytes.length < 57 || decode.decode(bytes.subarray(0, 8)) !== '**TI83F*' ||
      bytes[8] !== 0x1a || bytes[9] !== 0x0a) throw invalid();
  const end = 55 + word(53);
  if (end + 2 !== bytes.length) throw invalid();
  const sum = bytes.subarray(55, end).reduce((total, byte) => (total + byte) & 0xffff, 0);
  if (sum !== word(end)) throw invalid();

  const library = file === files[0];
  const names = library ? libraryNames : [file.split('.')[0]];
  const type = file === 'GRAPHITE.8xp' ? 0x06 : 0x15;
  const entries = [];
  let offset = 55;
  for (const name of names) {
    if (offset + 17 > end || word(offset) !== 13) throw invalid();
    const size = word(offset + 2);
    const dataStart = offset + 17;
    const dataEnd = dataStart + size;
    if (size < 2 || dataEnd > end || word(offset + 15) !== size || word(dataStart) !== size - 2 ||
        bytes[offset + 4] !== type || bytes[offset + 14] !== 0x80 ||
        decode.decode(bytes.subarray(offset + 5, offset + 13)) !== name.padEnd(8, '\0')) throw invalid();
    entries.push({ name, type, version: bytes[offset + 13], library, data: bytes.subarray(dataStart, dataEnd) });
    offset = dataEnd;
  }
  if (offset !== end) throw invalid();
  return entries;
}

export async function readKit(buffer) {
  // Verify the entire distributed ZIP before trusting its directory or payload.
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
  if (Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') !== fingerprint) {
    throw new Error('The Graphite kit failed its integrity check. Reload the page and try again.');
  }
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const word = offset => view.getUint16(offset, true);
  const long = offset => view.getUint32(offset, true);
  const end = bytes.length - 22;
  const directory = new Map();
  for (let index = 0, offset = long(end + 16); index < word(end + 10); index++) {
    const length = word(offset + 28);
    const name = decode.decode(bytes.subarray(offset + 46, offset + 46 + length));
    directory.set(name, { offset: long(offset + 42), method: word(offset + 10), size: long(offset + 20) });
    offset += 46 + length + word(offset + 30) + word(offset + 32);
  }
  const entries = [];
  for (const file of files) {
    const { offset, method, size } = directory.get(root + file);
    const start = offset + 30 + word(offset + 26) + word(offset + 28);
    const packed = bytes.subarray(start, start + size);
    let unpacked = packed;
    if (method === 8) {
      const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      unpacked = new Uint8Array(await new Response(stream).arrayBuffer());
    } else if (method !== 0) {
      throw new Error('Unsupported Graphite kit compression.');
    }
    entries.push(...parseVariables(unpacked, file));
  }
  return entries;
}
