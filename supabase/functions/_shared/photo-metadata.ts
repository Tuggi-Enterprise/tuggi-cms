/**
 * The server copy of the metadata check the app runs before it keeps a photo (BR-ROTA-010 item
 * 2.b, BR-ROTA-008 item 4). The suggestion photo is the first private photo the CMS copies with
 * its bytes intact to a public bucket (security review of #1331), and react-native-image-picker
 * 8.3.0 hands back the original, EXIF and GPS included, when its re-encode fails on Android. So the
 * Edge Function reads the bytes again and refuses, fail closed, a file that says where, when or
 * with what it was taken.
 *
 * TWIN: `tuggi-drive-v2/src/modules/diary/services/diaryPhotoMetadata.ts`, the same walk and the
 * same deny and allow lists, whose header explains each choice (what ImageIO and androidx write,
 * why APP13 is an allow list). Change both in the same card; the fixtures of
 * `_tests/fixtures/photo-metadata` are the app's, so both suites read the same files. Two runtimes
 * (Hermes and Deno) and two repos, so the duplication is a contract with a test on each side,
 * not a shared import.
 *
 * Deno module with no imports.
 */

/** Why a photo is refused; logged as is (no path, no value). */
export type PhotoMetadataProblem =
  | 'not_jpeg'
  | 'unreadable'
  | 'gps'
  | 'date'
  | 'device'
  | 'iptc';

const GPS_IFD_POINTER = 0x8825;
const EXIF_IFD_POINTER = 0x8769;

/** IFD0 and IFD1 (TIFF 6.0 and EXIF 2.32 tag numbers). */
const PRIMARY_DENIED: Record<number, PhotoMetadataProblem> = {
  [GPS_IFD_POINTER]: 'gps',
  0x0132: 'date', // DateTime
  0x010f: 'device', // Make
  0x0110: 'device', // Model
  0x0131: 'device', // Software
  0x013b: 'device', // Artist
  0x013c: 'device', // HostComputer
  0x8298: 'device', // Copyright
};

/** The EXIF sub-IFD. */
const EXIF_DENIED: Record<number, PhotoMetadataProblem> = {
  0x9003: 'date', // DateTimeOriginal
  0x9004: 'date', // DateTimeDigitized
  0x9010: 'date', // OffsetTime
  0x9011: 'date', // OffsetTimeOriginal
  0x9012: 'date', // OffsetTimeDigitized
  0x9290: 'date', // SubSecTime
  0x9291: 'date', // SubSecTimeOriginal
  0x9292: 'date', // SubSecTimeDigitized
  0x927c: 'device', // MakerNote
  0x9286: 'device', // UserComment
  0xa420: 'device', // ImageUniqueID
  0xa430: 'device', // CameraOwnerName
  0xa431: 'device', // BodySerialNumber
  0xa432: 'device', // LensSpecification
  0xa433: 'device', // LensMake
  0xa434: 'device', // LensModel
  0xa435: 'device', // LensSerialNumber
};

/**
 * XMP is text; these names carry place, date or device in it (Adobe XMP
 * spec, namespaces exif, tiff, xmp and photoshop). A gain-map XMP (`hdrgm`)
 * has none of them and passes.
 */
const XMP_DENIED: Array<[RegExp, PhotoMetadataProblem]> = [
  [/GPS[A-Z]/, 'gps'],
  [/DateTime|CreateDate|ModifyDate|DateCreated|MetadataDate/, 'date'],
  [/tiff:Make|tiff:Model|exifEX:|aux:|SerialNumber|CreatorTool/, 'device'],
];

type Bytes = ArrayLike<number>;

function ascii(bytes: Bytes, from: number, length: number): string {
  let out = '';
  const end = Math.min(bytes.length, from + length);
  for (let i = from; i < end; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

/** Reads one IFD; null when it does not fit in the bytes. */
function readIfdTags(
  bytes: Bytes,
  tiff: number,
  end: number,
  offset: number,
  u16: (at: number) => number,
  u32: (at: number) => number
): { tags: Array<{ tag: number; value: number }>; next: number } | null {
  const start = tiff + offset;
  if (offset < 8 || start + 2 > end) return null;
  const count = u16(start);
  const after = start + 2 + count * 12;
  if (after + 4 > end) return null;
  const tags: Array<{ tag: number; value: number }> = [];
  for (let i = 0; i < count; i++) {
    const entry = start + 2 + i * 12;
    tags.push({ tag: u16(entry), value: u32(entry + 8) });
  }
  return { tags, next: u32(after) };
}

/** The problem in one EXIF payload (after "Exif\0\0"), or null. */
function checkExif(
  bytes: Bytes,
  tiff: number,
  end: number
): PhotoMetadataProblem | null {
  const order = ascii(bytes, tiff, 2);
  if (order !== 'II' && order !== 'MM') return 'unreadable';
  const little = order === 'II';
  const u16 = (at: number) =>
    little
      ? bytes[at] | (bytes[at + 1] << 8)
      : (bytes[at] << 8) | bytes[at + 1];
  const u32 = (at: number) =>
    little
      ? (u16(at) + u16(at + 2) * 0x10000) >>> 0
      : (u16(at) * 0x10000 + u16(at + 2)) >>> 0;
  if (tiff + 8 > end || u16(tiff + 2) !== 42) return 'unreadable';

  const ifd0 = readIfdTags(bytes, tiff, end, u32(tiff + 4), u16, u32);
  if (!ifd0) return 'unreadable';
  const primary = [ifd0];
  if (ifd0.next !== 0) {
    const ifd1 = readIfdTags(bytes, tiff, end, ifd0.next, u16, u32);
    if (!ifd1) return 'unreadable';
    primary.push(ifd1);
  }
  for (const ifd of primary) {
    for (const { tag, value } of ifd.tags) {
      const denied = PRIMARY_DENIED[tag];
      if (denied) return denied;
      if (tag === EXIF_IFD_POINTER) {
        const exif = readIfdTags(bytes, tiff, end, value, u16, u32);
        if (!exif) return 'unreadable';
        for (const sub of exif.tags) {
          const subDenied = EXIF_DENIED[sub.tag];
          if (subDenied) return subDenied;
        }
      }
    }
  }
  return null;
}

function checkXmp(text: string): PhotoMetadataProblem | null {
  for (const [pattern, problem] of XMP_DENIED) {
    if (pattern.test(text)) return problem;
  }
  return null;
}

const PHOTOSHOP_SIGNATURE = 'Photoshop 3.0\0';
const IRB_IPTC = 0x0404;
const IRB_IPTC_DIGEST = 0x0425;

/**
 * The problem in one APP13 (Photoshop image resource blocks), or null. Each
 * block: "8BIM", a 2-byte id, a Pascal name padded to even, a 4-byte size,
 * the data padded to even. An allow list: only what ImageIO writes passes,
 * the IPTC resource EMPTY and the IPTC digest. IPTC with data (place, date,
 * creator) and every other resource id are refused as `iptc`. A block that
 * does not fit is a file we cannot vouch for.
 */
function checkPhotoshop(
  bytes: Bytes,
  payload: number,
  end: number
): PhotoMetadataProblem | null {
  if (ascii(bytes, payload, PHOTOSHOP_SIGNATURE.length) !== PHOTOSHOP_SIGNATURE)
    return 'iptc';
  let at = payload + PHOTOSHOP_SIGNATURE.length;
  while (at < end) {
    if (at + 7 > end || ascii(bytes, at, 4) !== '8BIM') return 'unreadable';
    const id = (bytes[at + 4] << 8) | bytes[at + 5];
    const nameLength = bytes[at + 6];
    const sizeAt = at + 6 + nameLength + 1 + ((nameLength + 1) % 2);
    if (sizeAt + 4 > end) return 'unreadable';
    const size =
      ((bytes[sizeAt] << 24) |
        (bytes[sizeAt + 1] << 16) |
        (bytes[sizeAt + 2] << 8) |
        bytes[sizeAt + 3]) >>>
      0;
    const data = sizeAt + 4;
    if (data + size > end) return 'unreadable';
    const allowed = (id === IRB_IPTC && size === 0) || id === IRB_IPTC_DIGEST;
    if (!allowed) return 'iptc';
    at = data + size + (size % 2);
  }
  return null;
}

/**
 * The first problem in the header of a JPEG, or null when it carries no
 * place, date or device. `bytes` is the start of the file (at least up to the
 * first scan); anything that cannot be walked to the scan is refused.
 */
export function findPhotoMetadataProblem(
  bytes: Bytes
): PhotoMetadataProblem | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return 'not_jpeg';
  }
  let at = 2;
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) return 'unreadable';
    while (at < bytes.length && bytes[at] === 0xff) at++;
    if (at >= bytes.length) return 'unreadable';
    const marker = bytes[at];
    at++;
    if (marker === 0xda) return null; // SOS: the image data starts here.
    if (marker === 0xd9) return 'unreadable'; // EOI before any scan.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (at + 2 > bytes.length) return 'unreadable';
    const length = (bytes[at] << 8) | bytes[at + 1];
    const payload = at + 2;
    const end = at + length;
    if (length < 2 || end > bytes.length) return 'unreadable';

    if (marker === 0xe1) {
      if (ascii(bytes, payload, 6) === 'Exif\0\0') {
        const problem = checkExif(bytes, payload + 6, end);
        if (problem) return problem;
      } else {
        const problem = checkXmp(ascii(bytes, payload, end - payload));
        if (problem) return problem;
      }
    } else if (marker === 0xed) {
      const problem = checkPhotoshop(bytes, payload, end);
      if (problem) return problem;
    }
    at = end;
  }
  return 'unreadable';
}
