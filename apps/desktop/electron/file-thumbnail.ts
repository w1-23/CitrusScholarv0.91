import * as electron from "electron";

export const THUMBNAIL_SOURCE_BYTES = 2_000_000;
const INLINE_THUMBNAIL_BYTES = 160_000;
const PNG_MAGIC = Buffer.from("89504e470d0a1a0a", "hex");
const JPEG_SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function rasterDimensions(data: Buffer, mime: string): [number, number] | undefined {
  if (mime === "image/png") {
    if (data.length >= 24 && data.subarray(0, 8).equals(PNG_MAGIC) && data.toString("ascii", 12, 16) === "IHDR") {
      return [data.readUInt32BE(16), data.readUInt32BE(20)];
    }
  } else if (data[0] === 255 && data[1] === 216) {
    // Read marker segments only, not the JPEG pixel stream.
    for (let i = 2; i + 4 <= data.length && data[i] === 255;) {
      const marker = data[++i];
      if (marker === 255) continue;
      i++;
      const length = data.readUInt16BE(i);
      if (length < 2 || i + length > data.length || marker === 0xda || marker === 0xd9) return undefined;
      if (JPEG_SOF.has(marker) && length >= 8) return [data.readUInt16BE(i + 5), data.readUInt16BE(i + 3)];
      i += length;
    }
  }
  return undefined;
}

export function thumbnailImage(data: Buffer, mime: string): { mime: string; dataUrl: string } | undefined {
  if (mime === "image/png" || mime === "image/jpeg") {
    const size = rasterDimensions(data, mime);
    if (!size || !size[0] || !size[1] || size[0] * size[1] > 12_000_000) return undefined;
    try {
      const image = electron.nativeImage?.createFromBuffer(data);
      if (!image || image.isEmpty()) return undefined;
      const { width, height } = image.getSize();
      const bound = 144;
      const resized = Math.max(width, height) > bound ? image.resize(width >= height ? { width: bound } : { height: bound }) : image;
      return { mime: "image/png", dataUrl: `data:image/png;base64,${resized.toPNG().toString("base64")}` };
    } catch { return undefined; }
  }
  if (data.length > INLINE_THUMBNAIL_BYTES) return undefined;
  // SVG and other browser formats are only embedded in an ordinary <img>.
  return { mime, dataUrl: `data:${mime};base64,${data.toString("base64")}` };
}
