// An image's width and height from its header bytes: PNG, GIF, WebP (lossy, lossless, extended),
// JPEG, AVIF and SVG. Lets the server tell the page an image's shape before the image loads, so its
// box is reserved and nothing moves when it arrives. Pure; null when the header does not say.

export type ImageSize = { w: number; h: number };

const ascii = (b: Uint8Array, from: number, len: number) => String.fromCharCode(...b.subarray(from, from + len));
const be16 = (b: Uint8Array, i: number) => (b[i]! << 8) | b[i + 1]!;
const be32 = (b: Uint8Array, i: number) => ((b[i]! << 24) >>> 0) + (b[i + 1]! << 16) + (b[i + 2]! << 8) + b[i + 3]!;
const le16 = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8);
const le24 = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16);
const ok = (w: number, h: number): ImageSize | null => (w > 0 && h > 0 && Number.isFinite(w) && Number.isFinite(h) ? { w, h } : null);

function svgSize(b: Uint8Array): ImageSize | null {
  const head = new TextDecoder().decode(b.subarray(0, 2048));
  const tag = /<svg\b[^>]*>/i.exec(head)?.[0];
  if (!tag) return null;
  const vb = /\bviewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/i.exec(tag);
  if (vb) return ok(Number(vb[1]), Number(vb[2]));
  const w = /\bwidth\s*=\s*["']\s*([\d.]+)\s*(px)?\s*["']/i.exec(tag);
  const h = /\bheight\s*=\s*["']\s*([\d.]+)\s*(px)?\s*["']/i.exec(tag);
  return w && h ? ok(Number(w[1]), Number(h[1])) : null;
}

function jpegSize(b: Uint8Array): ImageSize | null {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1]!;
    if (marker === 0xff) { i++; continue; }
    const len = be16(b, i + 2);
    // SOF0–SOF15 carry the frame size; C4 (DHT), C8 (JPG) and CC (DAC) share the range but do not.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return ok(be16(b, i + 7), be16(b, i + 5));
    }
    i += 2 + len;
  }
  return null;
}

function avifSize(b: Uint8Array): ImageSize | null {
  const end = Math.min(b.length - 12, 4096);
  for (let i = 4; i < end; i++) {
    if (b[i] === 0x69 && ascii(b, i, 4) === "ispe") return ok(be32(b, i + 8), be32(b, i + 12));
  }
  return null;
}

export function imageSize(b: Uint8Array): ImageSize | null {
  if (b.length >= 24 && b[0] === 0x89 && ascii(b, 1, 3) === "PNG" && ascii(b, 12, 4) === "IHDR") return ok(be32(b, 16), be32(b, 20));
  if (b.length >= 10 && ascii(b, 0, 4) === "GIF8") return ok(le16(b, 6), le16(b, 8));
  if (b.length >= 16 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") {
    const chunk = ascii(b, 12, 4);
    if (chunk === "VP8 " && b.length >= 30) return ok(le16(b, 26) & 0x3fff, le16(b, 28) & 0x3fff);
    if (chunk === "VP8L" && b.length >= 25 && b[20] === 0x2f) {
      const bits = b[21]! | (b[22]! << 8) | (b[23]! << 16) | (b[24]! << 24);
      return ok((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    if (chunk === "VP8X" && b.length >= 30) return ok(le24(b, 24) + 1, le24(b, 27) + 1);
    return null;
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return jpegSize(b);
  if (b.length >= 12 && ascii(b, 4, 4) === "ftyp" && /^avi[fs]$/.test(ascii(b, 8, 4))) return avifSize(b);
  if (b.length > 0 && b[0] === 0x3c) return svgSize(b); // "<"
  return null;
}
