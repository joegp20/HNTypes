/**
 * pdfReport.ts — generic PDF REPORT RENDERING toolkit (pdf-lib, Supabase Edge Functions).
 *
 * Companion to pdfUtils.ts (document PIPELINE helpers). This file holds no domain/schema
 * knowledge: no table names, no app config. Report-specific settings are passed in.
 *
 * Usage (function deno.json):
 *   "pdfReport": "https://raw.githubusercontent.com/joegp20/HNTypes/main/pdfReport.ts"
 *   "@supabase/supabase-js": "jsr:@supabase/supabase-js@2"
 * Keep this entry WITHOUT a "?v=" query: realestate.ts imports ./pdfReport.ts relatively, and both must
 * resolve to the same URL so the function loads ONE copy of this module.
 *
 * Import pdf-lib ONLY through this module (see §0) so every caller shares one pdf-lib instance.
 *
 * Sections
 *   §0  Re-exports (pdf-lib)
 *   §1  Theme        PAGE, CONTENT_W, C
 *   §2  Format       usd, fmtDate, fmtDateTime, signedPct, fmtDays
 *   §3  Draw         fonts, sanitize/fit/wrap/fitLines/align, shapes, stars, links, radar
 *   §4  Rich text    Seg, wrapRich, drawSegs
 *   §5  Chrome       BAND_H, BOTTOM, CONTENT_TOP, PAGE_AVAIL, drawBand, addRunningPage (+background), drawFooters
 *   §6  JSON doc     createJsonDoc, humanize, Block types
 *   §7  Flow         Flow pagination engine, NORMAL/COMPACT, severityColor
 *   §8  Cover        drawCover, page backgrounds (embedPageBackground, drawEmbeddedBackground, drawOverlay,
 *                    drawPageBackground), fillTemplate
 *   §9  Assets       sniffAsset/sniffImage, loadAsset (cached), downloadImage, fetchImage, embedImage
 *   §10 Storage      parseStorageUrl, refFromBucketLocation, storeAndSign
 *   §11 HTTP         checkSecret, readParams, parseOutputOptions, serviceClient, respondWithPdf, slug, fileStamp
 *
 * Conventions
 *   - Standard fonts (Helvetica) → WinAnsi only: all text goes through sanitize().
 *   - Coordinates are pdf-lib points (origin bottom-left). drawRoundedRect/drawStars take the TOP edge.
 *   - Date-only values format in UTC; timestamps in a display time zone (default America/New_York).
 *
 * Changes
 *   1.4.0  CoverBlock { size?, maxLines? } — per-line overrides of the style's font size and line cap
 *          (default = the style's values; unchanged behavior when omitted).
 *          fitLines(text, font, size, maxW, maxLines, ellipsis = "...") — fits text into ≤ maxLines
 *          word-wrapped lines (same wrapping as wrapText); a cut last line ends with the ellipsis.
 *   1.3.0  drawRadar({ showValues }) — false draws axis labels without the numeric values
 *          (default true = unchanged). Label block re-centers for one line.
 *   1.2.0  Watermark overlays: drawOverlay (final pass, Multiply blend), BackgroundLayer type,
 *          drawEmbeddedBackground/drawImageCover take { opacity, blendMode }, BlendMode re-export.
 *   1.1.0  Page backgrounds embedded once and reused: embedPageBackground, drawEmbeddedBackground,
 *          addRunningPage({ background, backgroundOpacity }).
 */

import {
  BlendMode, clip, type Color, endPath, PDFDocument, type PDFEmbeddedPage, type PDFFont, type PDFImage,
  type PDFPage, type PDFPageDrawSVGOptions, PDFString, popGraphicsState, pushGraphicsState, rectangle,
  type RGB, rgb, StandardFonts,
} from "npm:pdf-lib@1.17.1";
import { createClient, type SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { safeUrlFetch, streamToBuffer, ultrasafeBase64Encode } from "./pdfUtils.ts";

export const PDF_REPORT_VERSION = "1.4.0";

// =====================================================================================
// §0 Re-exports — callers import pdf-lib from here (single pdf-lib instance/types)
// =====================================================================================
export { BlendMode, PDFDocument, rgb, StandardFonts };
export type { Color, PDFEmbeddedPage, PDFFont, PDFImage, PDFPage, RGB };

// =====================================================================================
// §1 Theme — page geometry and palette
// =====================================================================================
export const PAGE = { w: 612, h: 792, m: 36 }; // US Letter, 0.5" margins

/** Usable width between the left and right margins. */
export const CONTENT_W = PAGE.w - 2 * PAGE.m;

export const C = {
  ink:       rgb(0.11, 0.12, 0.14),
  muted:     rgb(0.42, 0.45, 0.50),
  brand:     rgb(0.18, 0.42, 0.80),  // UI blue
  brandDark: rgb(0.10, 0.29, 0.62),
  bar:       rgb(0.60, 0.73, 0.91),
  link:      rgb(0.16, 0.40, 0.85),
  panel:     rgb(0.96, 0.97, 0.98),
  rule:      rgb(0.86, 0.88, 0.91),
  grid:      rgb(0.74, 0.77, 0.82),
  radarBg:   rgb(0.985, 0.985, 0.99),
  good:      rgb(0.11, 0.55, 0.32),
  warn:      rgb(0.78, 0.18, 0.16),
  amber:     rgb(0.80, 0.52, 0.10),  // medium severity / "CHANGE" badges
  star:      rgb(0.70, 0.64, 0.28),  // olive-gold like the UI star outlines
  white:     rgb(1, 1, 1),
};

export type ThemeColor = keyof typeof C;

// =====================================================================================
// §2 Format — currency / dates
// =====================================================================================
export const DEFAULT_TIME_ZONE = "America/New_York";

const USD_FMT = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", maximumFractionDigits: 0,
});

export const usd = (n: number | null | undefined) =>
  n == null || !Number.isFinite(n) ? "—" : USD_FMT.format(n);

/**
 * Date-only values (settlement, listing end) are formatted in UTC on purpose.
 * They're stored as midnight/noon UTC; rendering in ET could shift them a day earlier.
 */
export function fmtDate(v: string | Date | null | undefined, timeZone = "UTC") {
  if (!v) return "—";
  const d = new Date(v);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone });
}

/** Timestamps (Respond By, Prepared, events) with time and zone abbreviation. */
export function fmtDateTime(v: string | Date | null | undefined, timeZone = DEFAULT_TIME_ZONE) {
  if (!v) return "—";
  const d = new Date(v);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-US", {
    month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit", timeZone, timeZoneName: "short",
  });
}

export const signedPct = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;

export const fmtDays = (d: number) => {
  const v = Math.round(d * 10) / 10;
  return `${v} day${v === 1 ? "" : "s"}`;
};

// =====================================================================================
// §3 Draw — fonts, text, shapes, stars, links, radar
// =====================================================================================
export type Fonts = { reg: PDFFont; bold: PDFFont };

/** Helvetica + Helvetica-Bold (standard fonts → WinAnsi only; always sanitize() text). */
export async function embedStandardFonts(doc: PDFDocument): Promise<Fonts> {
  const reg = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  return { reg, bold };
}

// Standard 14 fonts only support WinAnsi. Normalize odd spaces (ICU emits U+202F before
// "PM"), then strip anything unencodable (emoji, CJK, ...) so drawText never throws.
const UNSUPPORTED =
  /[^\n\x20-\x7E\u00A0-\u00FF\u2013\u2014\u2018\u2019\u201A\u201C\u201D\u201E\u2020\u2021\u2022\u2026\u2030\u20AC\u2122]/g;

export function sanitize(s: unknown): string {
  return String(s ?? "")
    .replace(/[\u202F\u2009\u2007\t\r]/g, " ")
    .replace(/[\u2010\u2011\u2012]/g, "-")
    .replace(UNSUPPORTED, "");
}

export function fitText(text: string, font: PDFFont, size: number, maxW: number): string {
  let t = sanitize(text).replace(/\n/g, " ");
  if (font.widthOfTextAtSize(t, size) <= maxW) return t;
  while (t.length > 0 && font.widthOfTextAtSize(t + "…", size) > maxW) t = t.slice(0, -1);
  return t.trimEnd() + "…";
}

export function sizeToFit(text: string, font: PDFFont, maxSize: number, minSize: number, maxW: number) {
  let s = maxSize;
  while (s > minSize && font.widthOfTextAtSize(sanitize(text), s) > maxW) s -= 0.5;
  return s;
}

/** Word-wrap with hard breaks for over-long words; caps at maxLines with an ellipsis. */
export function wrapText(text: string, font: PDFFont, size: number, maxW: number, maxLines = Infinity): string[] {
  const out: string[] = [];
  for (const para of sanitize(text).trim().split("\n")) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) { out.push(""); continue; }
    let line = "";
    for (let word of words) {
      while (font.widthOfTextAtSize(word, size) > maxW) {
        let i = word.length - 1;
        while (i > 1 && font.widthOfTextAtSize(word.slice(0, i), size) > maxW) i--;
        if (line) { out.push(line); line = ""; }
        out.push(word.slice(0, i));
        word = word.slice(i);
      }
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= maxW) line = candidate;
      else { out.push(line); line = word; }
    }
    if (line) out.push(line);
  }
  const cap = Math.max(1, maxLines);
  if (out.length > cap) {
    const kept = out.slice(0, cap);
    kept[cap - 1] = fitText(kept[cap - 1] + "…", font, size, maxW);
    return kept;
  }
  return out;
}

/**
 * Fits text into at most maxLines word-wrapped lines (same wrapping as wrapText). If it doesn't fit, the
 * last kept line is cut and ends with `ellipsis` (default ASCII "..."). Returns ONE string (the lines joined
 * by a space) that wrapText re-wraps the same way at this font/size/width – e.g. a cover block whose
 * maxLines equals this maxLines. Whitespace runs become single spaces.
 */
export function fitLines(
  text: string, font: PDFFont, size: number, maxW: number, maxLines: number, ellipsis = "...",
): string {
  const lines = wrapText(text, font, size, maxW);
  const cap = Math.max(1, Math.floor(maxLines));
  if (lines.length <= cap) return lines.join(" ");
  const kept = lines.slice(0, cap);
  let last = kept[cap - 1];
  while (last.length > 0 && font.widthOfTextAtSize(last.trimEnd() + ellipsis, size) > maxW) last = last.slice(0, -1);
  kept[cap - 1] = last.trimEnd() + ellipsis;
  return kept.join(" ");
}

/** Single line, truncated with an ellipsis to fit w, aligned within [x, x+w]. Returns drawn width. */
export function drawAligned(
  page: PDFPage, text: string,
  o: { x: number; y: number; w: number; font: PDFFont; size: number; color: Color; align?: "left" | "center" | "right" },
) {
  const t = fitText(text, o.font, o.size, o.w);
  const tw = o.font.widthOfTextAtSize(t, o.size);
  const x = o.align === "center" ? o.x + (o.w - tw) / 2 : o.align === "right" ? o.x + o.w - tw : o.x;
  page.drawText(t, { x, y: o.y, size: o.size, font: o.font, color: o.color });
  return tw;
}

function roundedRectPath(w: number, h: number, r: number) {
  r = Math.min(r, w / 2, h / 2);
  return `M ${r} 0 H ${w - r} A ${r} ${r} 0 0 1 ${w} ${r} V ${h - r} A ${r} ${r} 0 0 1 ${w - r} ${h} ` +
         `H ${r} A ${r} ${r} 0 0 1 0 ${h - r} V ${r} A ${r} ${r} 0 0 1 ${r} 0 Z`;
}

/** Note: yTop is the TOP edge (SVG paths are drawn downward from their origin). */
export function drawRoundedRect(
  page: PDFPage, x: number, yTop: number, w: number, h: number, r: number,
  opts: Omit<PDFPageDrawSVGOptions, "x" | "y">,
) {
  page.drawSvgPath(roundedRectPath(w, h, r), { x, y: yTop, ...opts });
}

/** Optional transparency/blending for images and embedded pages. */
export interface DrawStyle {
  /** 0..1; omit (or 1) for fully opaque. */
  opacity?: number;
  /** e.g. BlendMode.Multiply for watermarks (white areas leave content unchanged). */
  blendMode?: BlendMode;
}

/** Only the options pdf-lib needs (keeps the default content stream unchanged when not used). */
function styleOptions(s: DrawStyle): { opacity?: number; blendMode?: BlendMode } {
  return {
    ...(s.opacity != null && s.opacity < 1 ? { opacity: Math.max(0, s.opacity) } : {}),
    ...(s.blendMode && s.blendMode !== BlendMode.Normal ? { blendMode: s.blendMode } : {}),
  };
}

/** "object-fit: cover" – scale to fill the box, center, and clip the overflow. y = bottom edge. */
export function drawImageCover(
  page: PDFPage, img: PDFImage, x: number, y: number, w: number, h: number, style: DrawStyle = {},
) {
  const s = Math.max(w / img.width, h / img.height);
  const dw = img.width * s, dh = img.height * s;
  page.pushOperators(pushGraphicsState(), rectangle(x, y, w, h), clip(), endPath());
  page.drawImage(img, {
    x: x + (w - dw) / 2, y: y + (h - dh) / 2, width: dw, height: dh,
    ...styleOptions(style),
  });
  page.pushOperators(popGraphicsState());
}

function starPath(r: number) {
  const pts: string[] = [];
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 === 0 ? r : r * 0.42;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    pts.push(`${(r + rad * Math.cos(a)).toFixed(2)} ${(r + rad * Math.sin(a)).toFixed(2)}`);
  }
  return `M ${pts[0]} L ${pts.slice(1).join(" L ")} Z`;
}

/** Draws `total` stars, first `filled` solid. yTop = top edge. Returns total width. */
export function drawStars(
  page: PDFPage, x: number, yTop: number, filled: number,
  o: { color: Color; size?: number; gap?: number; total?: number },
) {
  const size = o.size ?? 12, gap = o.gap ?? 3, total = o.total ?? 5;
  const path = starPath(size / 2);
  for (let i = 0; i < total; i++) {
    page.drawSvgPath(path, {
      x: x + i * (size + gap), y: yTop,
      ...(i < filled ? { color: o.color } : {}),
      borderColor: o.color, borderWidth: 0.8,
    });
  }
  return total * size + (total - 1) * gap;
}

/** Clickable URI annotation (pdf-lib has no high-level link API). */
export function addLink(page: PDFPage, x: number, y: number, w: number, h: number, url: string) {
  const ctx = page.doc.context;
  const annot = ctx.register(ctx.obj({
    Type: "Annot", Subtype: "Link",
    Rect: [x, y, x + w, y + h],
    Border: [0, 0, 0],
    A: { Type: "Action", S: "URI", URI: PDFString.of(url) },
  }));
  page.node.addAnnot(annot);
}

/** Underlined, clickable text at baseline (x, y). Returns the text width. */
export function drawLinkText(
  page: PDFPage, text: string,
  o: { x: number; y: number; font: PDFFont; size: number; color: Color; url: string; hitHeight?: number },
): number {
  const t = sanitize(text);
  const tw = o.font.widthOfTextAtSize(t, o.size);
  page.drawText(t, { x: o.x, y: o.y, size: o.size, font: o.font, color: o.color });
  page.drawLine({ start: { x: o.x, y: o.y - 1.5 }, end: { x: o.x + tw, y: o.y - 1.5 }, thickness: 0.5, color: o.color });
  addLink(page, o.x, o.y - 3, tw, o.hitHeight ?? 11, o.url);
  return tw;
}

/**
 * Radar (spider) chart; values 0..1 clockwise from top. Each axis is labeled with its name and,
 * when showValues (default true), the value×100 on a second line.
 */
export function drawRadar(page: PDFPage, o: {
  cx: number; cy: number; r: number;
  values: number[];
  labels: string[];
  labelFont: PDFFont; valueFont: PDFFont; size?: number;
  fill: Color; stroke: Color; grid: Color; bg: Color; text: Color;
  /** Print the numeric value (×100) under each axis label. Default true. */
  showValues?: boolean;
}) {
  const n = o.values.length, size = o.size ?? 7;
  const showValues = o.showValues ?? true;
  const ang = (i: number) => -Math.PI / 2 + (2 * Math.PI * i) / n; // SVG space: y down → clockwise
  const local = (i: number, f: number): [number, number] =>
    [o.r + f * o.r * Math.cos(ang(i)), o.r + f * o.r * Math.sin(ang(i))];
  const poly = (fs: number[]) =>
    fs.map((f, i) => { const [x, y] = local(i, f); return `${i ? "L" : "M"} ${x.toFixed(2)} ${y.toFixed(2)}`; })
      .join(" ") + " Z";
  const origin = { x: o.cx - o.r, y: o.cy + o.r }; // top-left of the SVG box in page coords

  // Grid
  page.drawSvgPath(poly(Array(n).fill(1)), { ...origin, color: o.bg, borderColor: o.grid, borderWidth: 0.8 });
  for (const ring of [0.8, 0.6, 0.4, 0.2]) {
    page.drawSvgPath(poly(Array(n).fill(ring)), { ...origin, borderColor: o.grid, borderWidth: 0.4 });
  }
  for (let i = 0; i < n; i++) {
    const [lx, ly] = local(i, 1);
    page.drawLine({ start: { x: o.cx, y: o.cy }, end: { x: origin.x + lx, y: origin.y - ly }, thickness: 0.4, color: o.grid });
  }

  // Data polygon
  const vals = o.values.map((v) => Math.max(0.03, Math.min(1, Number.isFinite(v) ? v : 0)));
  page.drawSvgPath(poly(vals), { ...origin, color: o.fill, opacity: 0.6, borderColor: o.stroke, borderWidth: 1.2 });
  vals.forEach((f, i) => {
    const [lx, ly] = local(i, f);
    page.drawCircle({ x: origin.x + lx, y: origin.y - ly, size: 1.6, color: o.stroke });
  });

  // Labels: name (+ value), positioned outside each vertex
  const lines = showValues ? 2 : 1;
  const blockH = lines * size + (lines - 1);          // text block height (1 pt between lines)
  o.labels.forEach((label, i) => {
    const a = ang(i), cos = Math.cos(a), sin = Math.sin(a);
    const px = o.cx + (o.r + 7) * cos;
    const py = o.cy - (o.r + 7) * sin;
    const lw = o.labelFont.widthOfTextAtSize(label, size);
    const lineX = (w: number) => (Math.abs(cos) < 0.25 ? px - w / 2 : cos > 0 ? px : px - w);
    const blockTop = sin < -0.5 ? py + blockH + 2     // top vertex: block above
                   : sin > 0.5  ? py - 2              // bottom vertices: block below
                   : py + blockH / 2;                 // sides: vertically centered
    const b1 = blockTop - size * 0.8;
    page.drawText(label, { x: lineX(lw), y: b1, size, font: o.labelFont, color: o.text });
    if (showValues) {
      const value = String(Math.round((o.values[i] ?? 0) * 100));
      const vw = o.valueFont.widthOfTextAtSize(value, size);
      page.drawText(value, { x: lineX(vw), y: b1 - size - 1, size, font: o.valueFont, color: o.text });
    }
  });
}

// =====================================================================================
// §4 Rich text — mixed bold/regular/colored segments, word-wrapped
// =====================================================================================
export type Seg = { text: string; font: PDFFont; color: RGB };
export type RichLine = { segs: Seg[]; size: number; lh: number; x: number };

/** Wraps segments into lines no wider than maxW. "\n" forces a break; over-long words hard-break. */
export function wrapRich(segs: Seg[], size: number, maxW: number): Seg[][] {
  const lines: Seg[][] = [];
  let line: Seg[] = [];
  const width = () => line.reduce((s, g) => s + g.font.widthOfTextAtSize(g.text, size), 0);
  const flush = () => { lines.push(line); line = []; };
  let spaceBefore = false;

  for (const seg of segs) {
    const text = sanitize(seg.text);
    if (!text) continue;
    if (/^\s/.test(text)) spaceBefore = true;
    text.split("\n").forEach((para, pi) => {
      if (pi > 0) { flush(); spaceBefore = false; }
      const words = para.split(/[ \t]+/).filter(Boolean);
      words.forEach((raw, wi) => {
        let word = raw;
        // Hard-break words wider than the line
        while (word.length > 1 && seg.font.widthOfTextAtSize(word, size) > maxW) {
          let i = word.length - 1;
          while (i > 1 && seg.font.widthOfTextAtSize(word.slice(0, i), size) > maxW) i--;
          if (line.length) flush();
          line.push({ ...seg, text: word.slice(0, i) });
          flush();
          word = word.slice(i);
        }
        let sp = line.length > 0 && (wi > 0 || spaceBefore) ? " " : "";
        if (line.length && width() + seg.font.widthOfTextAtSize(sp + word, size) > maxW) {
          flush();
          sp = "";
        }
        const last = line[line.length - 1];
        if (last && last.font === seg.font && last.color === seg.color) last.text += sp + word;
        else line.push({ ...seg, text: sp + word });
      });
    });
    spaceBefore = /\s$/.test(text);
  }
  if (line.length) flush();
  return lines;
}

/** Draws one wrapped line of segments starting at x on the given baseline. */
export function drawSegs(page: PDFPage, segs: Seg[], x: number, baseline: number, size: number) {
  for (const s of segs) {
    if (!s.text) continue;
    page.drawText(s.text, { x, y: baseline, size, font: s.font, color: s.color });
    x += s.font.widthOfTextAtSize(s.text, size);
  }
}

// =====================================================================================
// §5 Chrome — header band, footers, vertical layout constants
// =====================================================================================
/** Thin colored band at the top of every interior page. */
export const BAND_H = 20;
/** Band text size (matches the footer). */
export const BAND_FS = 7.5;
/** First usable y below the band on a running page. */
export const CONTENT_TOP = PAGE.h - BAND_H - 24;
/** Content must stay above this y (footer clearance). */
export const BOTTOM = 42;
/** Usable content height on a running page. */
export const PAGE_AVAIL = CONTENT_TOP - BOTTOM;

/** Band: bold `left` text (truncated to leftShare of the width) and regular `right` text ("" = none). */
export function drawBand(page: PDFPage, fonts: Fonts, left: string, right: string, leftShare = 0.58) {
  page.drawRectangle({ x: 0, y: PAGE.h - BAND_H, width: PAGE.w, height: BAND_H, color: C.brand });
  const baseline = PAGE.h - BAND_H / 2 - BAND_FS * 0.35;
  const leftW = CONTENT_W * leftShare;
  drawAligned(page, left, {
    x: PAGE.m, y: baseline, w: leftW, font: fonts.bold, size: BAND_FS, color: C.white,
  });
  drawAligned(page, right, {
    x: PAGE.m + leftW, y: baseline, w: CONTENT_W - leftW,
    font: fonts.reg, size: BAND_FS, color: C.white, align: "right",
  });
}

export interface RunningPageOptions {
  /** Full-bleed artwork drawn first, under the band. Embed once per document with embedPageBackground(). */
  background?: PageBackground | null;
  /** 0..1 (default 1 = as designed). Lower values fade busy artwork behind text. */
  backgroundOpacity?: number;
}

/** Adds an interior page (optional background, then the band); returns the page and the first usable y. */
export function addRunningPage(
  doc: PDFDocument, fonts: Fonts, left: string, right: string, o: RunningPageOptions = {},
): { page: PDFPage; y: number } {
  const page = doc.addPage([PAGE.w, PAGE.h]);
  if (o.background) drawEmbeddedBackground(page, o.background, { opacity: o.backgroundOpacity });
  drawBand(page, fonts, left, right);
  return { page, y: CONTENT_TOP };
}

export interface FooterOptions {
  /** Left footer text, e.g. "Confidential - street". */
  left: string;
  /** Small centered line under the footer, e.g. "Powered by …". */
  center?: string;
  /** Leading pages without footer/number (e.g. 1 for a cover). Numbering starts after them. */
  skipLeading?: number;
}

/** Call once, after all pages exist ("Page i of n" needs the final count). */
export function drawFooters(doc: PDFDocument, fonts: Fonts, o: FooterOptions) {
  const pages = doc.getPages().slice(o.skipLeading ?? 0);
  pages.forEach((page, i) => {
    page.drawLine({ start: { x: PAGE.m, y: 34 }, end: { x: PAGE.w - PAGE.m, y: 34 }, thickness: 0.5, color: C.rule });
    page.drawText(fitText(o.left, fonts.reg, 7.5, CONTENT_W - 80), {
      x: PAGE.m, y: 23, size: 7.5, font: fonts.reg, color: C.muted,
    });
    drawAligned(page, `Page ${i + 1} of ${pages.length}`, {
      x: PAGE.m, y: 23, w: CONTENT_W, font: fonts.reg, size: 7.5, color: C.muted, align: "right",
    });
    if (o.center) {
      drawAligned(page, o.center, {
        x: PAGE.m, y: 13, w: CONTENT_W, font: fonts.reg, size: 6, color: C.muted, align: "center",
      });
    }
  });
}

// =====================================================================================
// §6 JSON doc — schema-agnostic jsonb → display blocks
//   - arrays of objects with a title-like key (+ optional severity) → "cards"
//   - { key: text } maps → "Label: text" lines
//   - { "Solar Panel": true, ... } → bullet list of the true keys
//   - arrays of strings → bullets
//   Objects flagged { "Ignore": true } are skipped. Usage: createJsonDoc({ hiddenKeys }).
// =====================================================================================
export type Severity = "high" | "medium" | "low" | null;
export interface Field { label?: string; text: string }
export interface CardBlock { kind: "card"; title: string; tag?: string; severity: Severity; fields: Field[] }
export type Block =
  | { kind: "heading"; text: string }
  | { kind: "text"; label?: string; text: string }
  | { kind: "bullet"; text: string }
  | CardBlock;

/** Keys that mark an item as dismissed (matched case-insensitively, ignoring _ and -). */
export const DEFAULT_IGNORE_KEYS = ["ignore", "ignored", "is_ignored"];

export interface JsonDocOptions {
  /** jsonb keys never printed (metadata). Matched case-insensitively, ignoring _ and -. */
  hiddenKeys?: string[];
  /** Keys whose truthy value means "skip this object". Default DEFAULT_IGNORE_KEYS. */
  ignoreKeys?: string[];
}

export interface JsonDoc {
  isHiddenKey(k: string): boolean;
  isIgnored(v: unknown): boolean;
  /** Converts any jsonb value into display blocks (empty array → nothing to show). */
  jsonToBlocks(v: unknown): Block[];
  /** Compact one-line-per-item summary (event payloads). URLs are omitted. */
  summarizeJson(v: unknown, maxLines?: number): string[];
}

const jdNorm = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, "");

/** "executive_summary" / "executiveSummary" → "Executive Summary" */
export function humanize(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(" ");
}

function jdTruthy(v: unknown): boolean {
  if (v === true || v === 1) return true;
  if (typeof v === "string") return ["true", "yes", "y", "1"].includes(v.trim().toLowerCase());
  return false;
}

const JD_TITLE_KEYS = ["title", "headline", "heading", "issue", "finding", "name", "topic", "subject", "label", "item"].map(jdNorm);
const JD_SEVERITY_KEYS = ["severity", "risk_level", "risk", "priority", "level", "importance"].map(jdNorm);

/** Strip light markdown that LLM output often contains. */
function jdCleanText(s: string): string {
  return s
    .replace(/\r\n?/g, "\n")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*]\s+/gm, "\u2022 ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const jdIsPrim = (v: unknown) => v === null || typeof v !== "object";

function jdPrim(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return "";
    return Number.isInteger(v) && Math.abs(v) < 10000 ? String(v) : v.toLocaleString("en-US", { maximumFractionDigits: 2 });
  }
  return jdCleanText(String(v));
}

function jdSeverityOf(s: string): Severity {
  const t = s.toLowerCase();
  if (/(high|critical|severe|major|urgent)/.test(t)) return "high";
  if (/(medium|moderate|\bmed\b)/.test(t)) return "medium";
  if (/(low|minor|info)/.test(t)) return "low";
  return null;
}

function jdFirstKey(o: Record<string, unknown>, wanted: string[]): string | undefined {
  const keys = Object.keys(o);
  for (const w of wanted) {
    const k = keys.find((k) => jdNorm(k) === w && jdIsPrim(o[k]) && jdPrim(o[k]) !== "");
    if (k) return k;
  }
  return undefined;
}

function jdParseMaybe(v: unknown): unknown {
  if (typeof v === "string") {
    const s = v.trim();
    if ((s.startsWith("{") && s.endsWith("}")) || (s.startsWith("[") && s.endsWith("]"))) {
      try { return JSON.parse(s); } catch { /* plain text */ }
    }
  }
  return v;
}

export function createJsonDoc(opts: JsonDocOptions = {}): JsonDoc {
  const hidden = new Set((opts.hiddenKeys ?? []).map(jdNorm));
  const ignore = new Set((opts.ignoreKeys ?? DEFAULT_IGNORE_KEYS).map(jdNorm));

  const isHiddenKey = (k: string) => hidden.has(jdNorm(k)) || ignore.has(jdNorm(k));

  /** true when an object carries Ignore = true (any casing / underscore variant). */
  const isIgnored = (v: unknown): boolean => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return false;
    return Object.entries(v as Record<string, unknown>).some(([k, x]) => ignore.has(jdNorm(k)) && jdTruthy(x));
  };

  /** One-line rendering of any value (used for card fields and summaries). */
  function inline(v: unknown, depth = 0): string {
    if (v == null) return "";
    if (jdIsPrim(v)) return jdPrim(v);
    if (depth > 3 || isIgnored(v)) return "";
    if (Array.isArray(v)) return v.map((x) => inline(x, depth + 1)).filter(Boolean).join("; ");
    return Object.entries(v as Record<string, unknown>)
      .filter(([k]) => !isHiddenKey(k))
      .map(([k, x]) => {
        const t = inline(x, depth + 1);
        return t ? `${humanize(k)}: ${t}` : "";
      })
      .filter(Boolean)
      .join("; ");
  }

  function toCard(o: Record<string, unknown>): CardBlock {
    const tKey = jdFirstKey(o, JD_TITLE_KEYS);
    const sKey = jdFirstKey(o, JD_SEVERITY_KEYS);
    const title = tKey ? jdPrim(o[tKey]) : "";
    const sev = sKey ? jdPrim(o[sKey]) : "";
    const fields: Field[] = [];
    for (const [k, v] of Object.entries(o)) {
      if (k === tKey || k === sKey || isHiddenKey(k)) continue;
      const text = inline(v);
      if (text) fields.push({ label: humanize(k), text });
    }
    return {
      kind: "card",
      title,
      tag: sev ? sev[0].toUpperCase() + sev.slice(1) : undefined,
      severity: jdSeverityOf(sev),
      fields,
    };
  }

  function walk(v: unknown, out: Block[], label: string | undefined, depth: number) {
    v = jdParseMaybe(v);
    if (v == null || depth > 6) return;

    if (jdIsPrim(v)) {
      const t = jdPrim(v);
      if (t) out.push({ kind: "text", label, text: t });
      return;
    }

    if (Array.isArray(v)) {
      const items = v.filter((x) => x != null && !(typeof x === "string" && !x.trim()) && !isIgnored(x));
      if (!items.length) return;
      if (label) out.push({ kind: "heading", text: label });
      for (const it of items) {
        if (jdIsPrim(it)) out.push({ kind: "bullet", text: jdPrim(it) });
        else if (Array.isArray(it)) walk(it, out, undefined, depth + 1);
        else out.push(toCard(it as Record<string, unknown>));
      }
      return;
    }

    if (isIgnored(v)) return;
    const obj = v as Record<string, unknown>;
    const entries = Object.entries(obj).filter(([k, x]) => !isHiddenKey(k) && x != null && x !== "");
    if (!entries.length) return;

    // {"Solar Panel": true, "Home Warranty": false} → bullets of the true keys
    if (entries.every(([, x]) => typeof x === "boolean")) {
      const on = entries.filter(([, x]) => x === true).map(([k]) => k);
      if (!on.length) return;
      if (label) out.push({ kind: "heading", text: label });
      on.forEach((k) => out.push({ kind: "bullet", text: humanize(k) }));
      return;
    }

    // A nested object that looks like a single issue/item → card
    if (depth > 0 && jdFirstKey(obj, JD_TITLE_KEYS) && entries.length >= 2) {
      if (label) out.push({ kind: "heading", text: label });
      out.push(toCard(obj));
      return;
    }

    if (label) out.push({ kind: "heading", text: label });
    for (const [k, x] of entries) walk(x, out, humanize(k), depth + 1);
  }

  function jsonToBlocks(v: unknown): Block[] {
    const out: Block[] = [];
    walk(v, out, undefined, 0);
    return out;
  }

  function summarizeJson(v: unknown, maxLines = 6): string[] {
    const lines: string[] = [];
    for (const b of jsonToBlocks(v)) {
      let t = "";
      if (b.kind === "heading") continue;
      if (b.kind === "card") {
        t = b.title || b.fields.map((f) => (f.label ? `${f.label}: ${f.text}` : f.text)).join("; ");
        if (b.tag && b.title) t = `[${b.tag}] ${t}`;
      } else if (b.kind === "text") {
        t = b.label ? `${b.label}: ${b.text}` : b.text;
      } else {
        t = b.text;
      }
      if (!t || /https?:\/\//i.test(t)) continue;
      lines.push(t.replace(/\s+/g, " ").trim());
    }
    if (lines.length > maxLines) {
      const keep = Math.max(1, maxLines - 1);
      return [...lines.slice(0, keep), `...and ${lines.length - keep} more`];
    }
    return lines;
  }

  return { isHiddenKey, isIgnored, jsonToBlocks, summarizeJson };
}

// =====================================================================================
// §7 Flow — top-to-bottom layout cursor with automatic continuation pages
// =====================================================================================
export interface FlowHost {
  reg: PDFFont;
  bold: PDFFont;
  /** Adds an interior page (with running band) and returns the first usable y. */
  newPage: (subtitle: string) => { page: PDFPage; y: number };
}

export interface FlowOptions {
  x?: number;              // left edge (default PAGE.m)
  w?: number;              // content width (default CONTENT_W)
  bottom?: number;         // lowest usable y (default BOTTOM)
  maxBlockHeight?: number; // taller cards flow as plain text (default PAGE_AVAIL)
}

/** Text sizes: normal sections vs compact (dense analyses). */
export type TextScale = { body: number; lh: number; title: number; titleLh: number; sub: number; pad: number; gap: number };
export const NORMAL: TextScale = { body: 9, lh: 11.7, title: 9.5, titleLh: 12.5, sub: 10.5, pad: 8, gap: 3 };
export const COMPACT: TextScale = { body: 8, lh: 10.2, title: 8.5, titleLh: 10.8, sub: 9.5, pad: 6, gap: 2 };

export const severityColor = (s: Severity): RGB => (s === "high" ? C.warn : s === "medium" ? C.amber : C.brand);

export class Flow {
  page: PDFPage;
  y: number;
  readonly host: FlowHost;
  readonly subtitle: string;
  readonly x: number;
  readonly w: number;
  readonly bottom: number;
  readonly maxBlockHeight: number;

  constructor(host: FlowHost, subtitle: string, opts: FlowOptions = {}) {
    this.host = host;
    this.subtitle = subtitle;
    this.x = opts.x ?? PAGE.m;
    this.w = opts.w ?? CONTENT_W;
    this.bottom = opts.bottom ?? BOTTOM;
    this.maxBlockHeight = opts.maxBlockHeight ?? PAGE_AVAIL;
    const r = host.newPage(subtitle);
    this.page = r.page;
    this.y = r.y;
  }

  breakPage() {
    const r = this.host.newPage(`${this.subtitle} (continued)`);
    this.page = r.page;
    this.y = r.y;
  }

  /** Starts a new page if `h` doesn't fit; runs onBreak (e.g. repeat a table header). */
  ensure(h: number, onBreak?: () => void) {
    if (this.y - h < this.bottom) {
      this.breakPage();
      onBreak?.();
    }
  }

  /** Section title + rule. `keepWith` = content height that must fit below the title on the same page. */
  section(title: string, keepWith = 26) {
    this.y -= 6;
    this.ensure(38 + keepWith);
    this.page.drawText(sanitize(title), { x: this.x, y: this.y - 13, size: 13, font: this.host.bold, color: C.ink });
    this.y -= 20;
    this.page.drawLine({ start: { x: this.x, y: this.y }, end: { x: this.x + this.w, y: this.y }, thickness: 1, color: C.rule });
    this.y -= 12;
  }

  subheading(text: string, size = 10.5) {
    this.y -= 2;
    this.ensure(size + 24);
    drawAligned(this.page, text, { x: this.x, y: this.y - size, w: this.w, font: this.host.bold, size, color: C.brand });
    this.y -= size + 6.5;
  }

  flowLines(lines: RichLine[]) {
    for (const ln of lines) {
      this.ensure(ln.lh);
      drawSegs(this.page, ln.segs, ln.x, this.y - ln.size, ln.size);
      this.y -= ln.lh;
    }
  }

  paragraph(segs: Seg[], o: { size?: number; lh?: number; indent?: number; after?: number } = {}) {
    const size = o.size ?? 9, lh = o.lh ?? size * 1.3, indent = o.indent ?? 0;
    this.flowLines(wrapRich(segs, size, this.w - indent).map((s) => ({ segs: s, size, lh, x: this.x + indent })));
    this.y -= o.after ?? 4;
  }

  muted(text: string, size = 9) {
    this.paragraph([{ text, font: this.host.reg, color: C.muted }], { size });
  }

  bullet(segs: Seg[], size = 9, lh = 11.7) {
    const indent = 14;
    wrapRich(segs, size, this.w - indent).forEach((s, i) => {
      this.ensure(lh);
      if (i === 0) {
        this.page.drawText("\u2022", { x: this.x + 4, y: this.y - size, size, font: this.host.bold, color: C.brand });
      }
      drawSegs(this.page, s, this.x + indent, this.y - size, size);
      this.y -= lh;
    });
    this.y -= 2;
  }

  card(b: CardBlock, S: TextScale = NORMAL) {
    const { reg, bold } = this.host;
    const pad = S.pad, inX = this.x + 14, inW = this.w - 24;
    const accent = severityColor(b.severity);
    const lines: RichLine[] = [];

    const titleSegs: Seg[] = [];
    if (b.tag) titleSegs.push({ text: `[${b.tag}] `, font: bold, color: b.severity ? accent : C.muted });
    if (b.title) titleSegs.push({ text: b.title, font: bold, color: C.brandDark });
    if (titleSegs.length) {
      const t = wrapRich(titleSegs, S.title, inW);
      t.forEach((s, k) => lines.push({ segs: s, size: S.title, lh: S.titleLh + (k === t.length - 1 ? S.gap : 0), x: inX }));
    }
    for (const fd of b.fields) {
      const segs: Seg[] = fd.label
        ? [{ text: `${fd.label}: `, font: bold, color: C.ink }, { text: fd.text, font: reg, color: C.ink }]
        : [{ text: fd.text, font: reg, color: C.ink }];
      const w = wrapRich(segs, S.body, inW);
      w.forEach((s, k) => lines.push({ segs: s, size: S.body, lh: S.lh + (k === w.length - 1 ? S.gap : 0), x: inX }));
    }
    if (!lines.length) return;

    const h = pad * 2 + lines.reduce((s, l) => s + l.lh, 0);
    const after = S === COMPACT ? 5 : 6;
    if (h <= this.maxBlockHeight) {
      this.ensure(h + after);
      const top = this.y;
      this.page.drawRectangle({ x: this.x, y: top - h, width: this.w, height: h, color: C.panel });
      this.page.drawRectangle({ x: this.x, y: top - h, width: 3, height: h, color: accent });
      let y = top - pad;
      for (const ln of lines) {
        drawSegs(this.page, ln.segs, ln.x, y - ln.size, ln.size);
        y -= ln.lh;
      }
      this.y = top - h - after;
    } else {
      this.flowLines(lines); // taller than a page: plain flowing text
      this.y -= after;
    }
  }

  /** Renders jsondoc blocks; shows `emptyText` (muted) when there's nothing. */
  blocks(list: Block[], emptyText: string, compact = false) {
    const { reg, bold } = this.host;
    const S = compact ? COMPACT : NORMAL;
    if (!list.length) { this.muted(emptyText, S.body); return; }
    for (const b of list) {
      switch (b.kind) {
        case "heading": this.subheading(b.text, S.sub); break;
        case "text":
          this.paragraph(
            b.label
              ? [{ text: `${b.label}: `, font: bold, color: C.ink }, { text: b.text, font: reg, color: C.ink }]
              : [{ text: b.text, font: reg, color: C.ink }],
            { size: S.body, lh: S.lh, after: S.gap + 2 },
          );
          break;
        case "bullet": this.bullet([{ text: b.text, font: reg, color: C.ink }], S.body, S.lh); break;
        case "card": this.card(b, S); break;
      }
    }
  }
}

// =====================================================================================
// §8 Cover & page backgrounds
//   Backgrounds: embedPageBackground (once per document) + drawEmbeddedBackground (any number of pages).
//   Layers: "under" = drawn first on each page (designed art; solid panels cover it);
//           "over"  = drawOverlay() final pass on top of everything (watermarks; Multiply blend).
//   Cover: full-bleed background (PNG/JPG/1-page PDF) or plain branded cover,
//          then token-filled title blocks centered in a text box (auto-shrinks to fit).
// =====================================================================================
/** Background artwork embedded once per document; draw it on any number of pages. */
export type PageBackground =
  | { kind: "image"; image: PDFImage }
  | { kind: "page"; page: PDFEmbeddedPage };

/** under = behind content (designed page art); over = on top of content (watermark). */
export type BackgroundLayer = "under" | "over";

/** "over" / "UNDER " → BackgroundLayer; anything else → null. */
export function parseBackgroundLayer(v: unknown): BackgroundLayer | null {
  const s = String(v ?? "").trim().toLowerCase();
  return s === "over" || s === "under" ? s : null;
}

/** Embeds an asset (PNG, JPG, or a PDF's first page) for reuse. null (never throws) if it can't be embedded. */
export async function embedPageBackground(doc: PDFDocument, bg: Asset): Promise<PageBackground | null> {
  try {
    if (bg.kind === "pdf") {
      const [tpl] = await doc.embedPdf(bg.bytes, [0]);
      return { kind: "page", page: tpl };
    }
    const image = bg.kind === "jpg" ? await doc.embedJpg(bg.bytes) : await doc.embedPng(bg.bytes);
    return { kind: "image", image };
  } catch (e) {
    console.warn("Background could not be embedded; using plain page:", e);
    return null;
  }
}

/** Draws an embedded background full-bleed (images are cropped like CSS "cover"). */
export function drawEmbeddedBackground(page: PDFPage, bg: PageBackground, style: DrawStyle = {}) {
  if (bg.kind === "page") {
    page.drawPage(bg.page, { x: 0, y: 0, width: PAGE.w, height: PAGE.h, ...styleOptions(style) });
  } else {
    drawImageCover(page, bg.image, 0, 0, PAGE.w, PAGE.h, style);
  }
}

export interface OverlayOptions {
  /** 0..1, default 0.2. */
  opacity?: number;
  /** Default Multiply: white areas of the art leave the page unchanged (no transparent PNG needed). */
  blendMode?: BlendMode;
  /** Leading pages to skip (e.g. 1 for the cover). */
  skipLeading?: number;
}

/** Final pass: draws a watermark on top of every page (after all content). Call before or after footers. */
export function drawOverlay(doc: PDFDocument, bg: PageBackground, o: OverlayOptions = {}) {
  const style: DrawStyle = { opacity: o.opacity ?? 0.2, blendMode: o.blendMode ?? BlendMode.Multiply };
  for (const page of doc.getPages().slice(o.skipLeading ?? 0)) drawEmbeddedBackground(page, bg, style);
}

/** Embeds and draws an asset full-bleed on one page (the cover). false if it can't be embedded. */
export async function drawPageBackground(doc: PDFDocument, page: PDFPage, bg: Asset): Promise<boolean> {
  const embedded = await embedPageBackground(doc, bg);
  if (!embedded) return false;
  drawEmbeddedBackground(page, embedded);
  return true;
}

export type CoverStyle = "title" | "label" | "value" | "sub" | "small";

/** One cover line. size / maxLines override the style's font size and line cap (default: the style's). */
export interface CoverBlock {
  text: string;
  style: CoverStyle;
  /** Font size in points at full scale (the cover may still shrink everything to fit the box). */
  size?: number;
  /** Max wrapped lines; extra text is cut with an ellipsis. */
  maxLines?: number;
}

export type CoverTextColor = "ink" | "white" | "brand" | "brandDark";
/** Points, origin = BOTTOM-LEFT of the page. */
export interface CoverBox { x: number; y: number; w: number; h: number }

export interface CoverOptions {
  background: Asset | null;
  /** Lines top → bottom; a line whose tokens resolve to empty text is skipped. */
  blocks: CoverBlock[];
  tokens: Record<string, string>;
  textBox: CoverBox;
  /** Main text color over artwork (plain cover always uses ink). */
  textColor?: CoverTextColor;
  /** Translucent white panel behind the text, for busy backgrounds. */
  scrim?: boolean;
  /** Dashed red outline of textBox – for aligning with artwork. */
  debugTextBox?: boolean;
  /** Title shown in the band of the plain cover (no artwork). */
  plainTitle: string;
}

type CoverLine = { text: string; font: PDFFont; size: number; color: RGB; gapAfter: number };

const COVER_LINE = 1.22; // line height as a multiple of font size

const COVER_STYLES: Record<CoverStyle, { bold: boolean; size: number; secondary: boolean; gapAfter: number; maxLines: number }> = {
  title: { bold: true,  size: 28, secondary: false, gapAfter: 26, maxLines: 2 },
  label: { bold: false, size: 13, secondary: true,  gapAfter: 6,  maxLines: 1 },
  value: { bold: true,  size: 20, secondary: false, gapAfter: 18, maxLines: 3 },
  sub:   { bold: false, size: 14, secondary: false, gapAfter: 22, maxLines: 2 },
  small: { bold: false, size: 10, secondary: true,  gapAfter: 0,  maxLines: 2 },
};

/** Replaces {token} placeholders; unknown tokens become empty text. */
export function fillTemplate(template: string, tokens: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_m, k: string) => tokens[k] ?? "");
}

function coverLayout(
  blocks: CoverBlock[], fonts: Fonts, scale: number, width: number,
  colors: { primary: RGB; secondary: RGB },
): { lines: CoverLine[]; height: number } {
  const lines: CoverLine[] = [];
  let height = 0;
  blocks.forEach((b, bi) => {
    const st = COVER_STYLES[b.style] ?? COVER_STYLES.sub;
    const font = st.bold ? fonts.bold : fonts.reg;
    const size = (b.size ?? st.size) * scale;
    const wrapped = wrapText(b.text, font, size, width, b.maxLines ?? st.maxLines);
    wrapped.forEach((text, li) => {
      const isLastOfBlock = li === wrapped.length - 1;
      const gap = isLastOfBlock && bi < blocks.length - 1 ? st.gapAfter * scale : 0;
      lines.push({ text, font, size, color: st.secondary ? colors.secondary : colors.primary, gapAfter: gap });
      height += size * COVER_LINE + gap;
    });
  });
  return { lines, height };
}

function drawPlainCoverBackground(page: PDFPage, fonts: Fonts, title: string) {
  const bandH = 150;
  page.drawRectangle({ x: 0, y: PAGE.h - bandH, width: PAGE.w, height: bandH, color: C.brand });
  drawAligned(page, title, {
    x: PAGE.m, y: PAGE.h - bandH / 2 - 8, w: PAGE.w - 2 * PAGE.m,
    font: fonts.bold, size: 24, color: C.white, align: "center",
  });
  page.drawRectangle({ x: 0, y: 0, width: PAGE.w, height: 14, color: C.brand });
}

/** Adds the cover as the next page of `doc` (call before any other page). */
export async function drawCover(doc: PDFDocument, fonts: Fonts, o: CoverOptions): Promise<PDFPage> {
  const page = doc.addPage([PAGE.w, PAGE.h]);

  // 1) Background first – everything drawn afterwards sits on top of it
  const hasArt = o.background ? await drawPageBackground(doc, page, o.background) : false;
  if (!hasArt) drawPlainCoverBackground(page, fonts, o.plainTitle);

  // 2) Text colors (dark text on the plain cover regardless of config)
  const primary = hasArt ? C[o.textColor ?? "ink"] : C.ink;
  const secondary = primary === C.white ? C.white : C.muted;

  // 3) Fill tokens, drop lines that ended up empty (size / maxLines overrides are kept)
  const blocks = o.blocks
    .map((b) => ({ ...b, text: sanitize(fillTemplate(b.text, o.tokens)).replace(/\s+/g, " ").trim() }))
    .filter((b) => b.text.length > 0);

  // 4) Lay out; shrink until it fits the box (down to 50%)
  const box = o.textBox;
  let fit = coverLayout(blocks, fonts, 1, box.w, { primary, secondary });
  for (let s = 0.95; fit.height > box.h && s >= 0.5; s -= 0.05) {
    fit = coverLayout(blocks, fonts, s, box.w, { primary, secondary });
  }

  if (o.scrim) {
    drawRoundedRect(page, box.x - 16, box.y + box.h + 16, box.w + 32, box.h + 32, 10, {
      color: C.white, opacity: 0.85,
    });
  }
  if (o.debugTextBox) {
    page.drawRectangle({
      x: box.x, y: box.y, width: box.w, height: box.h,
      borderColor: C.warn, borderWidth: 1, borderDashArray: [4, 3],
    });
  }

  // 5) Draw, vertically centered in the box
  let top = box.y + box.h - Math.max(0, (box.h - fit.height) / 2);
  for (const ln of fit.lines) {
    drawAligned(page, ln.text, {
      x: box.x, y: top - ln.size * 0.98, w: box.w,
      font: ln.font, size: ln.size, color: ln.color, align: "center",
    });
    top -= ln.size * COVER_LINE + ln.gapAfter;
  }

  return page;
}

// =====================================================================================
// §9 Assets — sniffing, cached artwork downloads, image downloads/fetches, embedding
// =====================================================================================
export type Asset = { kind: "png" | "jpg" | "pdf"; bytes: Uint8Array };
/** Embeddable raster image (pdf-lib supports only PNG and JPG). */
export type ImageAsset = { kind: "png" | "jpg"; bytes: Uint8Array };

export function sniffAsset(b: Uint8Array): Asset | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { kind: "jpg", bytes: b };
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { kind: "png", bytes: b };
  if (b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return { kind: "pdf", bytes: b }; // %PDF
  return null;
}

/** PNG/JPG only (webp/heic/etc. are not embeddable by pdf-lib). */
export function sniffImage(b: Uint8Array): ImageAsset | null {
  const a = sniffAsset(b);
  return a && a.kind !== "pdf" ? { kind: a.kind, bytes: a.bytes } : null;
}

// Warm Edge Function instances reuse artwork for a while. A replaced file in Storage
// is picked up within the TTL (or immediately on a cold start).
const ASSET_CACHE_TTL_MS = 10 * 60 * 1000;
const assetCache = new Map<string, { asset: Asset; at: number }>();

/** Downloads bucket/path (PNG, JPG or PDF), cached. Returns null (never throws) so callers can fall back. */
export async function loadAsset(
  sb: SupabaseClient, bucket: string, path: string, ttlMs = ASSET_CACHE_TTL_MS,
): Promise<Asset | null> {
  const key = `${bucket}/${path}`;
  const hit = assetCache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.asset;

  try {
    const { data, error } = await sb.storage.from(bucket).download(path);
    if (error || !data) {
      console.warn(`Asset "${key}" not loaded:`, error?.message ?? "no data");
      return null;
    }
    const asset = sniffAsset(new Uint8Array(await data.arrayBuffer()));
    if (!asset) {
      console.warn(`Asset "${key}" is not a PNG, JPG, or PDF`);
      return null;
    }
    assetCache.set(key, { asset, at: Date.now() });
    return asset;
  } catch (e) {
    console.warn(`Asset "${key}" load failed:`, e);
    return null;
  }
}

/**
 * Downloads an image from Storage (not cached). If maxWidth is given, a resized copy is
 * tried first (requires Storage image transformations), then the original.
 * Errors thrown by the Storage client propagate to the caller.
 */
export async function downloadImage(
  sb: SupabaseClient, bucket: string, path: string,
  o: { maxWidth?: number; quality?: number } = {},
): Promise<ImageAsset | null> {
  const attempts = o.maxWidth
    ? [{ transform: { width: o.maxWidth, quality: o.quality ?? 75, format: "origin" as const } }, undefined]
    : [undefined];
  for (const opts of attempts) {
    const { data, error } = await sb.storage.from(bucket).download(path, opts);
    if (!error && data) {
      const img = sniffImage(new Uint8Array(await data.arrayBuffer()));
      if (img) return img;
    }
  }
  return null;
}

/** Fetches an image from a public or still-valid signed URL (pdfUtils.safeUrlFetch). */
export async function fetchImage(url: string): Promise<ImageAsset | null> {
  const res = await safeUrlFetch(url);
  if (!res.ok) return null;
  return sniffImage(new Uint8Array(await streamToBuffer(res)));
}

export async function embedImage(doc: PDFDocument, img: ImageAsset): Promise<PDFImage> {
  return img.kind === "jpg" ? await doc.embedJpg(img.bytes) : await doc.embedPng(img.bytes);
}

// =====================================================================================
// §10 Storage — parse storage references, upload + sign finished documents
//              (signed URLs are parsed for bucket/path only – never trusted for host/expiry)
// =====================================================================================
export interface StorageRef { bucket: string; path: string }

/**
 * Extracts bucket + object path from a Supabase Storage URL:
 *   https://<ref>.supabase.co/storage/v1/object/sign/<bucket>/<path>?token=...
 *   …/object/public/<bucket>/<path>, …/object/authenticated/<bucket>/<path>,
 *   …/render/image/sign|public|authenticated/<bucket>/<path>
 * Also accepts "bucket/path" or a bare file name (→ defaultBucket).
 */
export function parseStorageUrl(raw: string, defaultBucket: string): StorageRef | null {
  const s = (raw ?? "").trim();
  if (!s) return null;

  if (/^https?:\/\//i.test(s)) {
    let u: URL;
    try { u = new URL(s); } catch { return null; }
    const m = u.pathname.match(
      /\/storage\/v1\/(?:object|render\/image)\/(?:sign|public|authenticated)\/([^/]+)\/(.+)$/,
    );
    if (!m) return null;
    const bucket = decodeURIComponent(m[1]);
    const path = m[2].split("/").map((seg) => decodeURIComponent(seg)).join("/");
    return bucket && path ? { bucket, path } : null;
  }

  const clean = s.split("?")[0].replace(/^\/+|\/+$/g, "");
  if (!clean) return null;
  const slash = clean.indexOf("/");
  return slash < 0
    ? { bucket: defaultBucket, path: clean }
    : { bucket: clean.slice(0, slash), path: clean.slice(slash + 1) };
}

/** "bucket[/folder…]" + file name → StorageRef (the *_FILES.bucket_location convention). */
export function refFromBucketLocation(location: string, fileName: string): StorageRef | null {
  const [bucket, ...prefix] = location.replace(/^\/+|\/+$/g, "").split("/");
  if (!bucket || !fileName) return null;
  return { bucket, path: [...prefix, fileName].join("/") };
}

export type StoreResult =
  | { ok: true; signedUrl: string; expiresAt: string }
  | { ok: false; stage: "upload" | "sign"; message: string };

/** Uploads bytes (no overwrite by default) and creates a signed URL. Never throws for Storage errors. */
export async function storeAndSign(
  sb: SupabaseClient, bucket: string, path: string, bytes: Uint8Array,
  o: { ttlSeconds: number; contentType?: string; upsert?: boolean },
): Promise<StoreResult> {
  const { error: upErr } = await sb.storage.from(bucket).upload(path, bytes, {
    contentType: o.contentType ?? "application/pdf",
    upsert: o.upsert ?? false,
  });
  if (upErr) return { ok: false, stage: "upload", message: upErr.message };

  const { data, error: signErr } = await sb.storage.from(bucket).createSignedUrl(path, o.ttlSeconds);
  if (signErr || !data) {
    return { ok: false, stage: "sign", message: signErr?.message ?? "no signed URL returned" };
  }
  return {
    ok: true,
    signedUrl: data.signedUrl,
    expiresAt: new Date(Date.now() + o.ttlSeconds * 1000).toISOString(),
  };
}

// =====================================================================================
// §11 HTTP — request handling and PDF responses for report Edge Functions
//   format: base64 (Postmark attachment, default) | pdf (raw bytes) | url (store + signed URL)
// =====================================================================================
export type OutputFormat = "base64" | "pdf" | "url";
export const OUTPUT_FORMATS: OutputFormat[] = ["base64", "pdf", "url"];

/** 50 years. Signed URLs can't be revoked individually. */
export const FIFTY_YEARS_SECONDS = 50 * 365 * 24 * 60 * 60; // 1,576,800,000

export function errorResponse(status: number, message: string, detail?: unknown): Response {
  return Response.json({ error: message, detail: detail ?? null }, { status });
}

/** Optional shared secret (enforced only if the env var is set). Returns a 401 Response or null. */
export function checkSecret(req: Request, envName = "REPORT_SECRET"): Response | null {
  const secret = Deno.env.get(envName);
  if (secret && req.headers.get("x-report-secret") !== secret) return errorResponse(401, "Unauthorized");
  return null;
}

export interface RequestParams {
  body: Record<string, unknown>;
  query: URLSearchParams;
  /** body[name] ?? query param ?? undefined */
  get(name: string): unknown;
}

/** POST JSON body and/or query string. A missing or invalid body becomes {}. */
export async function readParams(req: Request): Promise<RequestParams> {
  const query = new URL(req.url).searchParams;
  const raw = req.method === "POST" ? await req.json().catch(() => ({})) : {};
  const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  return { body, query, get: (name) => body[name] ?? query.get(name) ?? undefined };
}

export interface OutputOptions { format: OutputFormat; store: boolean }

/** format (default base64) + store ("url" always stores). Returns a 400 Response if invalid. */
export function parseOutputOptions(p: RequestParams): OutputOptions | Response {
  const format = String(p.get("format") ?? "base64") as OutputFormat;
  if (!OUTPUT_FORMATS.includes(format)) {
    return errorResponse(400, `format must be one of: ${OUTPUT_FORMATS.join(", ")} (got "${format}")`);
  }
  const store = format === "url" || p.body.store === true || p.query.get("store") === "true";
  return { format, store };
}

/** Service-role client (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY). */
export function serviceClient(): SupabaseClient {
  return createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false } },
  );
}

/** "10904 GAINSBOROUGH RD" → "10904-GAINSBOROUGH-RD" */
export const slug = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** ISO timestamp safe for object names: 2026-11-24T20-17-05-879Z */
export const fileStamp = (d = new Date()) => d.toISOString().replace(/[:.]/g, "-");

/** Exact ArrayBuffer view of a Uint8Array (for pdfUtils helpers that take ArrayBuffer). */
export function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

export interface PdfResponseOptions extends OutputOptions {
  /** Friendly name for downloads / email attachments. */
  filename: string;
  /** Destination bucket (used when store = true). */
  bucket: string;
  /** Object path to create when storing. */
  storagePath: string;
  signedUrlTtlSeconds?: number;
  /** Extra JSON fields (e.g. offerCount, teamId, coverSource). */
  extra?: Record<string, unknown>;
  /** Extra headers for format = "pdf" (e.g. X-Cover-Source). */
  headers?: Record<string, string>;
}

/**
 * Optionally stores the PDF (+ signed URL), then responds:
 *   pdf    → raw bytes (inline)
 *   url    → JSON with signedUrl
 *   base64 → Postmark-ready { Name, Content, ContentType } (+ storage info if stored)
 */
export async function respondWithPdf(sb: SupabaseClient, pdf: Uint8Array, o: PdfResponseOptions): Promise<Response> {
  let storagePath: string | null = null;
  let signedUrl: string | null = null;
  let signedUrlExpiresAt: string | null = null;

  if (o.store) {
    const r = await storeAndSign(sb, o.bucket, o.storagePath, pdf, {
      ttlSeconds: o.signedUrlTtlSeconds ?? FIFTY_YEARS_SECONDS,
    });
    if (!r.ok) {
      return r.stage === "upload"
        ? errorResponse(500, `Upload to bucket "${o.bucket}" failed`, r.message)
        : errorResponse(500, "PDF stored, but creating a signed URL failed", r.message);
    }
    storagePath = o.storagePath;
    signedUrl = r.signedUrl;
    signedUrlExpiresAt = r.expiresAt;
  }

  const extra = o.extra ?? {};

  if (o.format === "pdf") {
    return new Response(pdf, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${o.filename}"`,
        ...(o.headers ?? {}),
        ...(storagePath ? { "X-Storage-Path": storagePath } : {}),
      },
    });
  }

  if (o.format === "url") {
    return Response.json({
      filename: o.filename,
      bucket: o.bucket,
      storagePath,
      signedUrl,            // open this in a browser to view the PDF
      signedUrlExpiresAt,
      ...extra,
      bytes: pdf.length,
    });
  }

  return Response.json({
    Name: o.filename,
    Content: ultrasafeBase64Encode(toArrayBuffer(pdf)),
    ContentType: "application/pdf",
    ...extra,
    bytes: pdf.length,
    bucket: o.store ? o.bucket : null,
    storagePath,
    signedUrl,
    signedUrlExpiresAt,
  });
}