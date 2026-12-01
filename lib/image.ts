export interface ImageDimensions {
  width: number;
  height: number;
}

export const MAX_UPLOAD_IMAGE_PIXELS = 20_000_000;
export const MAX_UPLOAD_IMAGE_DIMENSION = 12_000;

export class ImageValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImageValidationError";
  }
}

function readPngDimensions(buffer: Buffer): ImageDimensions | null {
  if (
    buffer.length < 24 ||
    buffer.readUInt32BE(0) !== 0x89504e47 ||
    buffer.readUInt32BE(4) !== 0x0d0a1a0a ||
    buffer.toString("ascii", 12, 16) !== "IHDR"
  ) {
    return null;
  }
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  };
}

function readJpegDimensions(buffer: Buffer): ImageDimensions | null {
  if (buffer.length < 4 || buffer.readUInt16BE(0) !== 0xffd8) return null;
  const startOfFrame = new Set([
    0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7,
    0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
  ]);

  let offset = 2;
  while (offset + 8 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < buffer.length && buffer[offset] === 0xff) offset += 1;
    if (offset >= buffer.length) break;
    const marker = buffer[offset];
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker >= 0xd0 && marker <= 0xd7) {
      offset += 1;
      continue;
    }
    if (offset + 2 >= buffer.length) break;
    const segmentLength = buffer.readUInt16BE(offset + 1);
    if (segmentLength < 2 || offset + segmentLength > buffer.length) return null;
    if (startOfFrame.has(marker)) {
      if (segmentLength < 7 || offset + 8 >= buffer.length) return null;
      return {
        height: buffer.readUInt16BE(offset + 4),
        width: buffer.readUInt16BE(offset + 6),
      };
    }
    offset += segmentLength + 1;
  }
  return null;
}

export function readImageDimensions(
  buffer: Buffer,
  contentType: string
): ImageDimensions | null {
  if (contentType === "image/png") return readPngDimensions(buffer);
  if (contentType === "image/jpeg") return readJpegDimensions(buffer);
  return null;
}

export function assertSafeImageDimensions(
  buffer: Buffer,
  contentType: string,
  maxPixels = MAX_UPLOAD_IMAGE_PIXELS
): ImageDimensions {
  const dimensions = readImageDimensions(buffer, contentType);
  if (
    !dimensions ||
    dimensions.width <= 0 ||
    dimensions.height <= 0 ||
    dimensions.width > MAX_UPLOAD_IMAGE_DIMENSION ||
    dimensions.height > MAX_UPLOAD_IMAGE_DIMENSION ||
    dimensions.width * dimensions.height > maxPixels
  ) {
    throw new ImageValidationError("图片尺寸无效或超过 2000 万像素限制");
  }
  return dimensions;
}
