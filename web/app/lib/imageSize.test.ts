// The width and height of an image, read from its header bytes, so a page can reserve the image's
// box before the image loads (task 65 follow-up: chat badges arrived at 0 px wide and pushed the
// row's text onto a second line). Synthetic headers only — no real file is needed to know the format.
import { test } from "node:test";
import assert from "node:assert/strict";
import { imageSize } from "./imageSize.ts";

const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const be16 = (n: number) => [(n >>> 8) & 255, n & 255];
const le16 = (n: number) => [n & 255, (n >>> 8) & 255];
const le24 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255];
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const u8 = (...parts: number[][]) => new Uint8Array(parts.flat());

test("PNG: the IHDR width and height", () => {
  const png = u8([0x89], ascii("PNG\r\n\x1a\n"), be32(13), ascii("IHDR"), be32(74), be32(64), [8, 6, 0, 0, 0]);
  assert.deepEqual(imageSize(png), { w: 74, h: 64 });
});

test("GIF: the logical screen size", () => {
  assert.deepEqual(imageSize(u8(ascii("GIF89a"), le16(150), le16(150), [0, 0, 0])), { w: 150, h: 150 });
});

test("WebP: lossy (VP8), lossless (VP8L) and extended (VP8X)", () => {
  const riff = (chunk: number[][]) => u8(ascii("RIFF"), [0, 0, 0, 0], ascii("WEBP"), ...chunk);
  const vp8 = riff([ascii("VP8 "), [0, 0, 0, 0], [0, 0, 0], [0x9d, 0x01, 0x2a], le16(64), le16(48)]);
  assert.deepEqual(imageSize(vp8), { w: 64, h: 48 });
  // VP8L: signature 0x2f, then 14 bits width-1, 14 bits height-1.
  const w = 64 - 1, h = 32 - 1;
  const bits = w | (h << 14);
  const vp8l = riff([ascii("VP8L"), [0, 0, 0, 0], [0x2f], [bits & 255, (bits >>> 8) & 255, (bits >>> 16) & 255, (bits >>> 24) & 255]]);
  assert.deepEqual(imageSize(vp8l), { w: 64, h: 32 });
  const vp8x = riff([ascii("VP8X"), [10, 0, 0, 0], [0, 0, 0, 0], le24(250 - 1), le24(200 - 1)]);
  assert.deepEqual(imageSize(vp8x), { w: 250, h: 200 });
});

test("JPEG: the first frame header, past other segments", () => {
  const app0 = [0xff, 0xe0, ...be16(16), ...ascii("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const sof = [0xff, 0xc0, ...be16(17), 8, ...be16(112), ...be16(80), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  assert.deepEqual(imageSize(u8([0xff, 0xd8], app0, sof)), { w: 80, h: 112 });
});

test("AVIF: the ispe property", () => {
  const avif = u8(be32(28), ascii("ftypavif"), [0, 0, 0, 0], ascii("mif1miaf"), be32(20), ascii("ispe"), [0, 0, 0, 0], be32(64), be32(64));
  assert.deepEqual(imageSize(avif), { w: 64, h: 64 });
});

test("SVG: the viewBox, else width and height", () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  assert.deepEqual(imageSize(enc('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 20"></svg>')), { w: 30, h: 20 });
  assert.deepEqual(imageSize(enc('<?xml version="1.0"?><svg width="16" height="32"></svg>')), { w: 16, h: 32 });
  assert.equal(imageSize(enc("<svg></svg>")), null, "no size stated");
});

test("anything else, a truncated header, or a zero size: null (nothing is reserved on a guess)", () => {
  assert.equal(imageSize(u8(ascii("BM"), [0, 0, 0, 0])), null);
  assert.equal(imageSize(u8([0x89], ascii("PNG"))), null);
  assert.equal(imageSize(u8(ascii("GIF89a"), le16(0), le16(10))), null);
  assert.equal(imageSize(new Uint8Array(0)), null);
});
