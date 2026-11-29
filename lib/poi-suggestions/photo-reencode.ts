/**
 * The approved photo of a suggestion is decoded and encoded again before it goes to the public
 * bucket (#1336, BR-ROTA-010 item 2.b): the app already strips the EXIF before the upload, and this
 * is the second fence, on the server, so no location, camera or author data reaches the public file
 * whatever the app version sent. sharp drops every metadata block on output unless asked to keep it
 * (`withMetadata`/`keepMetadata`, never called here); `rotate()` with no angle applies the EXIF
 * orientation first, so the photo keeps its orientation once the tag is gone.
 *
 * Server only. `sharp` is the one Next.js already installs for its image optimizer.
 */
import sharp from 'sharp'

/** JPEG and WebP quality of the copy: high, because the photo is shown in full in the app. */
const OUTPUT_QUALITY = 88

export async function reencodeWithoutMetadata(
  input: ArrayBuffer | Uint8Array,
  format: 'jpeg' | 'webp',
): Promise<{ body: Buffer; contentType: string }> {
  const image = sharp(Buffer.from(input instanceof Uint8Array ? input : new Uint8Array(input)), { failOn: 'error' }).rotate()
  const body = format === 'webp'
    ? await image.webp({ quality: OUTPUT_QUALITY }).toBuffer()
    : await image.jpeg({ quality: OUTPUT_QUALITY, mozjpeg: true }).toBuffer()
  return { body, contentType: format === 'webp' ? 'image/webp' : 'image/jpeg' }
}
