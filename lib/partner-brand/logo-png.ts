/**
 * The partner logo is always stored as PNG (#1620): the database path check and the bucket MIME list only take
 * PNG. A JPEG is converted, and a PNG goes through the same decode and encode, which drops bytes after the end of
 * the image (a PNG that is also another file type) and every metadata block. Server only (`sharp`).
 */
import sharp from 'sharp'

/** The PNG bytes, or `null` when the file does not decode. */
export async function logoToPng(input: Uint8Array): Promise<Uint8Array | null> {
  try {
    return await sharp(Buffer.from(input), { failOn: 'error' }).rotate().png().toBuffer()
  } catch {
    return null
  }
}
