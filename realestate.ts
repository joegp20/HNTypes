/**
 * realestate.ts — shared REAL-ESTATE layer for HN report Edge Functions (Supabase + pdf-lib).
 *
 * Sits on top of pdfReport.ts (generic rendering). Unlike pdfReport, this file knows the HN schema:
 * PROPERTY_FOR_SALE, PROPERTY_SALE_HNWINDOWS, PROPERTY_PICTURE_FILES, CCP, CCP_CONTENT_BLOCKS and the
 * OFFERS.analysis / OFFERS.buyer_asks jsonb shapes. Keep the HNTypes repo PRIVATE.
 *
 * Usage (function deno.json):
 *   "pdfReport":  "https://raw.githubusercontent.com/joegp20/HNTypes/main/pdfReport.ts"
 *   "realestate": "https://raw.githubusercontent.com/joegp20/HNTypes/main/realestate.ts"
 *   "@supabase/supabase-js": "jsr:@supabase/supabase-js@2"
 * This file imports ./pdfReport.ts relatively → same commit and the same module instance as "pdfReport".
 *
 * Sections
 *   §1 Errors & sale window   ReportError, SaleWindow, loadActiveSaleWindow, isInWindow
 *   §2 Property               PropertyModel / SellerPropertyModel, explicit columns, loadListedProperty, loadPropertyPhoto
 *   §3 Branding               loadTeamTemplate – cover + body backgrounds (and body layer) from the team's CCP template
 *   §4 Sections               propertyCardLines, drawPropertyCard, drawTermsGrid, drawChecklist
 *   §5 Contract analysis      parseContractAnalysis, findingCountLine, drawContractAnalysis
 *   §6 Offer asks             splitBuyerAsks (OFFERS.buyer_asks → contingencies + buyer asks, full text)
 *   §7 Request helpers        readReportFor
 *
 * Visibility rule (§1): a property is reportable only while it has an ACTIVE sale window
 * (PROPERTY_SALE_HNWINDOWS.is_active, at most one per property). Artifacts belong to the current
 * window when created_at >= window.created_at.
 *
 * Privacy by construction (§2): explicit column lists. Seller-private columns (owners, goal price,
 * assessed value, listing agreement) are fetched only with { seller: true }. Never selected:
 * mortgage_remaining, adjusted_cost_basis, tax_filing_status, seller_id, seller_context, agent_notes.
 *
 * Changes
 *   1.2.0  §6 splitBuyerAsks, §7 readReportFor (shared by both reports).
 *   1.1.1  Body layer read from CCP_CONTENT_BLOCKS.background_layer OR .type ("under" | "over");
 *          blocks selected with * so a missing column can never break the template lookup.
 *   1.1.0  TeamTemplate.bodyLayer; TeamTemplateOptions.defaultBodyLayer. Requires pdfReport 1.2.0.
 */

import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import {
  type Asset, type BackgroundLayer, C, type CardBlock, COMPACT, CONTENT_W, createJsonDoc, downloadImage,
  drawAligned, drawImageCover, drawRoundedRect, embedImage, errorResponse, fetchImage, type Field, type Flow,
  type Fonts, humanize, type ImageAsset, loadAsset, PAGE, parseBackgroundLayer, parseStorageUrl, type PDFDocument,
  type PDFFont, type PDFPage, refFromBucketLocation, type RequestParams, type Seg, type Severity, severityColor,
  sizeToFit, type StorageRef, usd, wrapText,
} from "./pdfReport.ts";

export const REALESTATE_VERSION = "1.2.0";

// ---- small helpers -----------------------------------------------------------------
// deno-lint-ignore no-explicit-any
type Row = any;

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** Lowercase letters/digits only: "Offer Contract Analysis Cover" = "offercontractanalysiscover". */
const normName = (s: unknown) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

// =====================================================================================
// §1 Errors & sale window
// =====================================================================================
/** Expected, user-facing failure with an HTTP status (404 not found, 409 not listed, …). */
export class ReportError extends Error {
  readonly status: number;
  readonly detail: unknown;
  constructor(status: number, message: string, detail?: unknown) {
    super(message);
    this.name = "ReportError";
    this.status = status;
    this.detail = detail ?? null;
  }
}

export interface SaleWindow {
  id: number;
  propertyId: number;
  createdAt: string;
  askingPrice: number | null;
  /** Seller-only fields: present only when loaded with { seller: true }. */
  goalPrice?: number | null;
  listingAgreementUrl?: string | null;
  listingAgreementEndDate?: string | null;
}

const WINDOW_PUBLIC_COLUMNS = ["id", "property_id", "created_at", "asking_price"];
const WINDOW_SELLER_COLUMNS = ["goal_price", "listing_agreement_url", "listing_agreement_end_date"];

/** The property's active sale window. Throws ReportError(409) when the property isn't listed. */
export async function loadActiveSaleWindow(
  sb: SupabaseClient, propertyId: number, o: { seller?: boolean } = {},
): Promise<SaleWindow> {
  const cols = [...WINDOW_PUBLIC_COLUMNS, ...(o.seller ? WINDOW_SELLER_COLUMNS : [])].join(", ");
  const { data, error } = await sb
    .from("PROPERTY_SALE_HNWINDOWS")
    .select(cols)
    .eq("property_id", propertyId)
    .eq("is_active", true)
    .maybeSingle();
  if (error) throw new Error(`Sale window lookup for property ${propertyId} failed: ${error.message}`);
  if (!data) {
    throw new ReportError(409, `Property ${propertyId} is not currently listed for sale (no active sale window)`);
  }
  const w = data as Row;
  const win: SaleWindow = {
    id: Number(w.id),
    propertyId: Number(w.property_id),
    createdAt: String(w.created_at),
    askingPrice: num(w.asking_price),
  };
  if (o.seller) {
    win.goalPrice = num(w.goal_price);
    win.listingAgreementUrl = str(w.listing_agreement_url);
    win.listingAgreementEndDate = w.listing_agreement_end_date ?? null;
  }
  return win;
}

/** THE visibility rule: an artifact belongs to the current sale window if created_at >= window.created_at. */
export function isInWindow(createdAt: string | null | undefined, w: Pick<SaleWindow, "createdAt">): boolean {
  if (!createdAt) return false;
  const t = new Date(createdAt).getTime(), start = new Date(w.createdAt).getTime();
  return Number.isFinite(t) && Number.isFinite(start) && t >= start;
}

// =====================================================================================
// §2 Property
// =====================================================================================
/** Public listing facts – safe for any audience. */
export interface PropertyModel {
  id: number;
  teamId: number | null;
  saleWindowId: number;
  street: string;
  cityLine: string;
  community: string | null;
  county: string | null;
  state: string | null;
  sqft: number | null;
  beds: number | null;
  bathsFull: number | null;
  bathsPartial: number | null;
  lotAcres: number | null;
  yearBuilt: string | null;
  askingPrice: number | null;
  pictureRef: string | null;
}

/** Public facts + seller-private fields (seller-side reports only). */
export interface SellerPropertyModel extends PropertyModel {
  goalPrice: number | null;
  assessedYear: string | null;
  assessedValue: number | null;
  owners: string | null;
  hasValidListingAgreement: boolean;
  listingAgreementThrough: string | null;
}

export interface ListedProperty<P extends PropertyModel = PropertyModel> {
  property: P;
  window: SaleWindow;
}

export interface LoadPropertyOptions {
  /** true → also load seller-private columns (owners, goal, assessed value, listing agreement). */
  seller?: boolean;
  /** Unit of PROPERTY_FOR_SALE.assessland_area. Default "sqft". */
  lotAreaUnit?: "sqft" | "acres";
}

const PROPERTY_PUBLIC_COLUMNS = [
  "id", "team_id", "address", "fullstreet", "city", "state", "zipcode", "community", "county",
  "area_building", "bedrooms_count", "bath_count", "bath_partial_count", "assessland_area",
  "year_built", "picture_url",
];
const PROPERTY_SELLER_COLUMNS = ["owners_fullnames", "tax_year_assessed", "tax_assessed_value_total"];

/**
 * Property + its active sale window. Throws ReportError 404 (no property) or 409 (not listed).
 * Note: assessland_area defaults to 1 in the schema, so values <= 1 are treated as "unknown".
 */
export function loadListedProperty(
  sb: SupabaseClient, propertyId: number, o: LoadPropertyOptions & { seller: true },
): Promise<ListedProperty<SellerPropertyModel>>;
export function loadListedProperty(
  sb: SupabaseClient, propertyId: number, o?: LoadPropertyOptions,
): Promise<ListedProperty<PropertyModel>>;
export async function loadListedProperty(
  sb: SupabaseClient, propertyId: number, o: LoadPropertyOptions = {},
): Promise<ListedProperty<PropertyModel | SellerPropertyModel>> {
  const seller = !!o.seller;
  const cols = [...PROPERTY_PUBLIC_COLUMNS, ...(seller ? PROPERTY_SELLER_COLUMNS : [])].join(", ");

  const [propRes, win] = await Promise.all([
    sb.from("PROPERTY_FOR_SALE").select(cols).eq("id", propertyId).maybeSingle(),
    loadActiveSaleWindow(sb, propertyId, { seller }).catch((e) => e as Error),
  ]);
  if (propRes.error) throw new Error(`Property ${propertyId} query failed: ${propRes.error.message}`);
  if (!propRes.data) throw new ReportError(404, `Property ${propertyId} not found`);
  if (win instanceof Error) throw win;

  const p = propRes.data as Row;

  // Address: prefer split fields; fall back to parsing the USPS "address" string
  const [addrStreet, ...addrRest] = String(p.address ?? "").split(",").map((s: string) => s.trim());
  const street = String(p.fullstreet || addrStreet || "Unknown address").toUpperCase();
  const cityLine = (p.city
    ? `${p.city}, ${[p.state, p.zipcode].filter(Boolean).join(" ")}`
    : addrRest.join(", ")).toUpperCase();

  const lotRaw = num(p.assessland_area);
  const lotAcres = lotRaw != null && lotRaw > 1
    ? ((o.lotAreaUnit ?? "sqft") === "sqft" ? lotRaw / 43560 : lotRaw)
    : null;

  const base: PropertyModel = {
    id: Number(p.id),
    teamId: num(p.team_id),
    saleWindowId: win.id,
    street,
    cityLine,
    community: p.community ?? null,
    county: str(p.county),
    state: str(p.state),
    sqft: num(p.area_building),
    beds: num(p.bedrooms_count),
    bathsFull: num(p.bath_count),
    bathsPartial: num(p.bath_partial_count),
    lotAcres,
    yearBuilt: p.year_built ?? null,
    askingPrice: win.askingPrice,
    pictureRef: p.picture_url ?? null,
  };
  if (!seller) return { property: base, window: win };

  const laEnd = win.listingAgreementEndDate ?? null;
  const hasValidListingAgreement = !!win.listingAgreementUrl && (!laEnd || new Date(laEnd) > new Date());
  const full: SellerPropertyModel = {
    ...base,
    goalPrice: win.goalPrice ?? null,
    assessedYear: p.tax_year_assessed ?? null,
    assessedValue: num(p.tax_assessed_value_total),
    owners: p.owners_fullnames ?? null,
    hasValidListingAgreement,
    listingAgreementThrough: hasValidListingAgreement ? laEnd : null,
  };
  return { property: full, window: win };
}

/**
 * Property photo. picture_url holds a file name/path or a URL; PROPERTY_PICTURE_FILES.bucket_location
 * is "bucket[/folder]". Never throws – null means "render a placeholder".
 */
export async function loadPropertyPhoto(
  sb: SupabaseClient, ref: string | null, o: { maxWidth?: number } = {},
): Promise<ImageAsset | null> {
  if (!ref) return null;
  try {
    const fileName = ref.split("?")[0].split("/").pop()!;
    const { data: pf } = await sb
      .from("PROPERTY_PICTURE_FILES")
      .select("file_name, bucket_location")
      .eq("file_name", fileName)
      .maybeSingle();

    const row = pf as Row;
    if (row?.bucket_location) {
      const loc = refFromBucketLocation(row.bucket_location, row.file_name);
      if (loc) {
        const photo = await downloadImage(sb, loc.bucket, loc.path, { maxWidth: o.maxWidth });
        if (photo) return photo;
      }
    }
    // Fallback: picture_url is itself a fetchable URL (public or still-valid signed URL)
    if (/^https?:\/\//i.test(ref)) {
      const photo = await fetchImage(ref);
      if (photo) return photo;
    }
  } catch (e) {
    console.warn("Photo load failed:", e);
  }
  return null;
}

// =====================================================================================
// §3 Branding — team template (cover + body backgrounds)
//   property.team_id → CCP (team_id, optional type, newest updated_at first)
//   → CCP_CONTENT_BLOCKS (url_signed_background not null; name matched case/space/punctuation-insensitively)
//   Template = newest CCP that has the cover block; the body comes from the SAME CCP (never mixed).
//   If no CCP has the cover, the body comes from the newest CCP that has one.
//   Body layer: CCP_CONTENT_BLOCKS.background_layer, else .type, when "under" | "over"
//   (anything else, e.g. "static" or NULL → defaultBodyLayer). Covers are always drawn under their text.
//   Fallbacks: default artwork paths → plain cover / no body.
// =====================================================================================
export interface TeamTemplateOptions {
  /** false → no cover at all (source "off"). Default true. */
  coverEnabled?: boolean;
  /** false → skip the CCP lookup, use defaults only. Default true. */
  teamLookup?: boolean;
  /** CCP_CONTENT_BLOCKS.name of the cover, e.g. "Offer Comparisons Cover". null → no team cover. */
  coverName: string | null;
  /** CCP_CONTENT_BLOCKS.name of the body background, e.g. "Offer Comparisons Body". null → none. */
  bodyName: string | null;
  /** Default bucket for bare file names / default artwork. */
  assetBucket: string;
  defaultCoverPath?: string | null;
  defaultBodyPath?: string | null;
  /** Body layer when the block has no "under"/"over" value (and for default artwork). Default "under". */
  defaultBodyLayer?: BackgroundLayer;
  /** Restrict to a CCP.type. null/undefined = any. */
  ccpType?: string | null;
}

export interface TeamTemplate {
  cover: Asset | null;
  body: Asset | null;
  /** How the body is drawn: the block's layer, else defaultBodyLayer. */
  bodyLayer: BackgroundLayer;
  /** For logs/responses: "team:bucket/path (ccp 1, block 7)", "default:…", "plain", "none", "off". */
  coverSource: string;
  bodySource: string;
}

interface TemplateBlock { ref: StorageRef; ccpId: number; blockId: number; layer: BackgroundLayer | null }

/** Block layer: dedicated column first (if it exists), then the type column. */
const blockLayer = (b: Row): BackgroundLayer | null =>
  parseBackgroundLayer(b?.background_layer) ?? parseBackgroundLayer(b?.type);

async function findTeamBlocks(
  sb: SupabaseClient, teamId: number, o: TeamTemplateOptions,
): Promise<{ cover: TemplateBlock | null; body: TemplateBlock | null }> {
  let q = sb.from("CCP").select("id, type, updated_at").eq("team_id", teamId);
  if (o.ccpType) q = q.eq("type", o.ccpType);
  const { data: ccps, error: cErr } = await q
    .order("updated_at", { ascending: false })
    .order("id", { ascending: false });
  if (cErr) throw cErr;

  const ccpIds = ((ccps as Row[]) ?? []).map((c) => Number(c.id));
  if (!ccpIds.length) return { cover: null, body: null };

  // select * : tolerant of optional columns (background_layer may or may not exist)
  const { data: blocks, error: bErr } = await sb
    .from("CCP_CONTENT_BLOCKS")
    .select("*")
    .in("ccp_id", ccpIds)
    .not("url_signed_background", "is", null);
  if (bErr) throw bErr;
  const rows = (blocks as Row[]) ?? [];

  const find = (ccpId: number, name: string | null): TemplateBlock | null => {
    const want = normName(name);
    if (!want) return null;
    const candidates = rows
      .filter((b) => Number(b.ccp_id) === ccpId && normName(b.name).includes(want))
      .sort((a, b) => (a.number ?? 0) - (b.number ?? 0) || a.id - b.id);
    for (const b of candidates) {
      const ref = parseStorageUrl(String(b.url_signed_background ?? ""), o.assetBucket);
      if (ref) return { ref, ccpId, blockId: Number(b.id), layer: blockLayer(b) };
      console.warn(`CCP block ${b.id}: could not parse url_signed_background`);
    }
    return null;
  };

  for (const id of ccpIds) {
    const cover = find(id, o.coverName);
    if (cover) return { cover, body: find(id, o.bodyName) };
  }
  for (const id of ccpIds) {
    const body = find(id, o.bodyName);
    if (body) return { cover: null, body };
  }
  return { cover: null, body: null };
}

const describeTeam = (b: TemplateBlock) => `team:${b.ref.bucket}/${b.ref.path} (ccp ${b.ccpId}, block ${b.blockId})`;

/** Cover + body backgrounds (and the body layer) for a team, with fallbacks. Never throws. */
export async function loadTeamTemplate(
  sb: SupabaseClient, teamId: number | null, o: TeamTemplateOptions,
): Promise<TeamTemplate> {
  const coverOn = o.coverEnabled ?? true;
  const bodyOn = !!o.bodyName || !!o.defaultBodyPath;
  const defaultLayer: BackgroundLayer = o.defaultBodyLayer ?? "under";

  let team: { cover: TemplateBlock | null; body: TemplateBlock | null } = { cover: null, body: null };
  if ((o.teamLookup ?? true) && teamId != null && (o.coverName || o.bodyName)) {
    try {
      team = await findTeamBlocks(sb, teamId, o);
    } catch (e) {
      console.warn(`team ${teamId}: template lookup failed; using defaults:`, e);
    }
  }

  const resolve = async (
    kind: "cover" | "body", on: boolean, block: TemplateBlock | null, name: string | null, defaultPath?: string | null,
  ): Promise<{ asset: Asset | null; source: string; fromTeam: boolean }> => {
    if (!on) return { asset: null, source: "off", fromTeam: false };
    if (block) {
      const asset = await loadAsset(sb, block.ref.bucket, block.ref.path);
      if (asset) return { asset, source: describeTeam(block), fromTeam: true };
      console.warn(`team ${teamId}: ${kind} ${block.ref.bucket}/${block.ref.path} could not be loaded`);
    } else if (teamId != null && name) {
      console.log(`team ${teamId}: no "${name}" background in CCP`);
    }
    if (defaultPath) {
      const asset = await loadAsset(sb, o.assetBucket, defaultPath);
      if (asset) return { asset, source: `default:${o.assetBucket}/${defaultPath}`, fromTeam: false };
    }
    return { asset: null, source: kind === "cover" ? "plain" : "none", fromTeam: false };
  };

  const [c, b] = await Promise.all([
    resolve("cover", coverOn, team.cover, o.coverName, o.defaultCoverPath),
    resolve("body", bodyOn, team.body, o.bodyName, o.defaultBodyPath),
  ]);
  const bodyLayer = (b.fromTeam ? team.body?.layer : null) ?? defaultLayer;
  return { cover: c.asset, body: b.asset, bodyLayer, coverSource: c.source, bodySource: b.source };
}

// =====================================================================================
// §4 Sections — property card, terms grid, confirmation checklist
// =====================================================================================
/** One centered line on the right side of the property card. */
export type CardLine = {
  text: string;
  bold?: boolean;
  /** Font size (default 10.5). */
  size?: number;
  /** If set, the line shrinks from `size` down to `minSize` to fit. */
  minSize?: number;
};

/** Public listing lines: street, city, community, size, lot, year built, asking price. */
export function propertyCardLines(p: PropertyModel, o: { askingPrice?: boolean } = {}): CardLine[] {
  const lines: CardLine[] = [{ text: p.street, bold: true, size: 17, minSize: 11 }];
  if (p.cityLine) lines.push({ text: p.cityLine, size: 11 });
  if (p.community) lines.push({ text: `[${p.community.toUpperCase()}]` });
  const sizeLine = [
    p.sqft ? `${p.sqft.toLocaleString("en-US")} sq ft` : null,
    [
      p.beds != null ? `${p.beds} beds` : null,
      p.bathsFull != null ? `${p.bathsFull} full` : null,
      p.bathsPartial != null ? `${p.bathsPartial} partial` : null,
    ].filter(Boolean).join(" / ") || null,
  ].filter(Boolean).join(" | ");
  if (sizeLine) lines.push({ text: sizeLine });
  if (p.lotAcres) lines.push({ text: `${p.lotAcres.toFixed(2)} acres` });
  if (p.yearBuilt) lines.push({ text: `Built in ${p.yearBuilt}` });
  if (o.askingPrice ?? true) lines.push({ text: `Asking Price: ${usd(p.askingPrice)}`, bold: true });
  return lines;
}

export interface PropertyCardOptions {
  /** Top edge of the card. */
  top: number;
  photo: ImageAsset | null;
  lines: CardLine[];
  /** Small centered text under the photo (e.g. "Client: …" on seller reports). */
  caption?: string | null;
  x?: number;
  w?: number;
  height?: number;
  photoW?: number;
  photoH?: number;
  pad?: number;
}

/** Bordered card: photo left (with optional caption), centered fact lines right. Returns the card's bottom y. */
export async function drawPropertyCard(
  doc: PDFDocument, page: PDFPage, fonts: Fonts, o: PropertyCardOptions,
): Promise<number> {
  const { reg, bold } = fonts;
  const x = o.x ?? PAGE.m, w = o.w ?? CONTENT_W;
  const cardH = o.height ?? 222, pad = o.pad ?? 14, photoW = o.photoW ?? 262, photoH = o.photoH ?? 172;
  const top = o.top;

  drawRoundedRect(page, x, top, w, cardH, 8, { color: C.panel, borderColor: C.brand, borderWidth: 1.5 });

  const photoX = x + pad;
  const photoBottom = top - pad - photoH;
  if (o.photo) {
    const img = await embedImage(doc, o.photo);
    drawImageCover(page, img, photoX, photoBottom, photoW, photoH);
  } else {
    page.drawRectangle({ x: photoX, y: photoBottom, width: photoW, height: photoH, color: C.rule });
    drawAligned(page, "Photo not available", {
      x: photoX, y: photoBottom + photoH / 2 - 4, w: photoW, font: reg, size: 10, color: C.muted, align: "center",
    });
  }
  page.drawRectangle({ x: photoX, y: photoBottom, width: photoW, height: photoH, borderColor: C.rule, borderWidth: 0.75 });

  if (o.caption) {
    wrapText(o.caption, reg, 9.5, photoW, 2).forEach((ln, i) =>
      drawAligned(page, ln, {
        x: photoX, y: photoBottom - 14 - i * 12, w: photoW, font: reg, size: 9.5, color: C.ink, align: "center",
      })
    );
  }

  // Right-hand facts, vertically centered
  const rx = photoX + photoW + pad;
  const rw = x + w - pad - rx;
  const sized = o.lines.map((l) => {
    const font: PDFFont = l.bold ? bold : reg;
    const base = l.size ?? 10.5;
    const size = l.minSize != null ? sizeToFit(l.text, font, base, l.minSize, rw) : base;
    return { text: l.text, font, size };
  });
  if (sized.length) {
    const lh = (s: { size: number }) => s.size * 1.42;
    const total = sized.reduce((s, l) => s + lh(l), 0);
    let fy = top - Math.max(pad, (cardH - total) / 2) - sized[0].size;
    for (const l of sized) {
      drawAligned(page, l.text, { x: rx, y: fy, w: rw, font: l.font, size: l.size, color: C.ink, align: "center" });
      fy -= lh(l);
    }
  }
  return top - cardH;
}

export interface Term { label: string; value: string }

/** Panel grid of label/value pairs (default 2 columns). Values are single-line (truncated to fit). */
export function drawTermsGrid(f: Flow, terms: Term[], o: { columns?: number; labelW?: number } = {}) {
  if (!terms.length) return;
  const { reg, bold } = f.host;
  const cols = Math.max(1, o.columns ?? 2), rowH = 18, pad = 8, labelW = o.labelW ?? 88;
  const rows = Math.ceil(terms.length / cols);
  const h = rows * rowH + pad * 2;
  f.ensure(h + 8);
  const top = f.y, colW = f.w / cols;

  drawRoundedRect(f.page, f.x, top, f.w, h, 6, { color: C.panel, borderColor: C.rule, borderWidth: 0.75 });
  terms.forEach((t, i) => {
    const r = Math.floor(i / cols), c = i % cols;
    const x = f.x + c * colW + 12;
    const base = top - pad - r * rowH - 12;
    drawAligned(f.page, t.label, { x, y: base, w: labelW - 6, font: reg, size: 8.5, color: C.muted });
    drawAligned(f.page, t.value, { x: x + labelW, y: base, w: colW - labelW - 20, font: bold, size: 9.5, color: C.ink });
  });
  f.y = top - h - 8;
}

export interface ChecklistOptions {
  /** Count recorded elsewhere (e.g. contingency_count); a mismatch adds a "please confirm" note. */
  expectedCount?: number | null;
  /** Plural noun for the mismatch note, e.g. "contingencies". */
  noun?: string;
  emptyText?: string;
}

/** "Title (n)" + one empty checkbox per item (full text, wrapped). Boxes are visual only. */
export function drawChecklist(f: Flow, title: string, items: string[], o: ChecklistOptions = {}) {
  const { reg } = f.host;
  const size = 9, lh = 11.7, indent = 16, box = 7;
  const n = items.length;

  f.subheading(n ? `${title} (${n})` : title);
  if (!n) f.muted(o.emptyText ?? "None recorded. Please confirm.");

  for (const item of items) {
    const lines = wrapText(item, reg, size, f.w - indent);
    f.ensure(Math.min(lines.length, 3) * lh);   // keep the start of an item together
    lines.forEach((ln, i) => {
      f.ensure(lh);
      if (i === 0) {
        f.page.drawRectangle({
          x: f.x + 3, y: f.y - size - 0.5, width: box, height: box, borderColor: C.brand, borderWidth: 0.8,
        });
      }
      f.page.drawText(ln, { x: f.x + indent, y: f.y - size, size, font: reg, color: C.ink });
      f.y -= lh;
    });
    f.y -= 2;
  }

  const exp = o.expectedCount;
  if (exp != null && exp !== n && (exp > 0 || n > 0)) {
    const noun = o.noun ?? "items";
    f.muted(`The offer indicates ${exp} ${noun}; ${n} ${n === 1 ? "is" : "are"} listed above. Please confirm.`, 8);
  }
  f.y -= 4;
}

// =====================================================================================
// §5 Contract analysis (OFFERS.analysis – "deep offer analysis")
//   findings_details: ≤20 × { finding_number, Finding, Location, Risk, Explanation, Recommendation, Ignore }
//   findings_summary: ≤8  × { finding_number, Title, Action, Risk, Ignore }   (subset of details)
//   - Ignore = true on a summary OR a detail entry hides BOTH entries with that finding_number.
//   - Allowlist: only the keys above print. New keys stay hidden until added here.
//   - Order: Risk (High → Medium → Low → unrated), then finding_number, then original order.
//   - Empty arrays = the analysis found no issues (clean contract).
// =====================================================================================
export interface AnalysisFinding {
  number: number | null;
  /** Display label, e.g. "High". */
  risk: string | null;
  severity: Severity;
  title: string;
  location: string | null;
  explanation: string | null;
  recommendation: string | null;
}

export interface AnalysisSummaryItem {
  number: number | null;
  risk: string | null;
  severity: Severity;
  title: string;
  action: string | null;
}

/** none = no analysis stored; structured = known shape; unrecognized = some other jsonb shape. */
export type AnalysisStatus = "none" | "structured" | "unrecognized";

export interface ContractAnalysis {
  status: AnalysisStatus;
  summary: AnalysisSummaryItem[];
  details: AnalysisFinding[];
  /** Distinct findings hidden by Ignore = true. */
  ignoredCount: number;
}

export interface ContractAnalysisOptions {
  /** Section title. Default "Offer Contract Analysis". */
  title?: string;
  /** Muted sentence under the title. */
  intro?: string;
  /** Show the "Key Findings" summary list. Default true. */
  showSummary?: boolean;
  /** Add "N findings marked Ignore are not shown." Default false (never use in buyer-facing reports). */
  showIgnoredNote?: boolean;
  /** Renders an unrecognized jsonb shape. Omit to show noneText instead (safest). */
  fallback?: (f: Flow, raw: unknown) => void;
  noneText?: string;
  cleanText?: string;
}

const NONE_TEXT = "No contract analysis is available for this offer.";
const CLEAN_TEXT = "No material contract issues were identified in this offer.";
const IGNORE_KEYS = ["ignore", "ignored", "is_ignored"];
const RISK_ORDER = ["High", "Medium", "Low"];

const nk = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, "");

function pick(o: Record<string, unknown>, names: string[]): unknown {
  const want = names.map(nk);
  const k = Object.keys(o).find((key) => want.includes(nk(key)));
  return k === undefined ? undefined : o[k];
}

function cleanText(v: unknown): string | null {
  if (typeof v === "string") {
    const s = v.replace(/\s+/g, " ").trim();
    return s || null;
  }
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

function truthy(v: unknown): boolean {
  if (v === true || v === 1) return true;
  if (typeof v === "string") return ["true", "yes", "y", "1"].includes(v.trim().toLowerCase());
  return false;
}

function intOf(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v.trim()) : NaN;
  return Number.isInteger(n) ? n : null;
}

function parseMaybeJson(v: unknown): unknown {
  if (typeof v === "string") {
    const s = v.trim();
    if ((s.startsWith("{") && s.endsWith("}")) || (s.startsWith("[") && s.endsWith("]"))) {
      try { return JSON.parse(s); } catch { /* plain text */ }
    }
  }
  return v;
}

function riskLabel(v: unknown): string | null {
  const s = cleanText(v);
  return s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : null;
}

function severityOf(risk: string | null): Severity {
  if (!risk) return null;
  const t = risk.toLowerCase();
  if (/(high|critical|severe|major)/.test(t)) return "high";
  if (/(medium|moderate)/.test(t)) return "medium";
  if (/(low|minor)/.test(t)) return "low";
  return null;
}

/** High = 0, Medium = 1, Low = 2, unrated/unknown = 3. */
const severityRank = (s: Severity) => (s === "high" ? 0 : s === "medium" ? 1 : s === "low" ? 2 : 3);

type Sortable = { severity: Severity; number: number | null; index: number };

const byRiskThenNumber = (a: Sortable, b: Sortable) =>
  severityRank(a.severity) - severityRank(b.severity) ||
  (a.number ?? Number.MAX_SAFE_INTEGER) - (b.number ?? Number.MAX_SAFE_INTEGER) ||
  a.index - b.index;

const numbered = (n: number | null, title: string) => (n != null ? `#${n} ${title}` : title).trim();

export function parseContractAnalysis(raw: unknown): ContractAnalysis {
  const empty = (status: AnalysisStatus): ContractAnalysis => ({ status, summary: [], details: [], ignoredCount: 0 });

  const v = parseMaybeJson(raw);
  if (v == null) return empty("none");
  if (!isObj(v)) return empty("unrecognized");

  const det = pick(v, ["findings_details"]);
  const sum = pick(v, ["findings_summary"]);
  if (!Array.isArray(det) && !Array.isArray(sum)) return empty("unrecognized");

  const detRows = Array.isArray(det) ? det.filter(isObj) : [];
  const sumRows = Array.isArray(sum) ? sum.filter(isObj) : [];

  const numOf = (r: Record<string, unknown>) => intOf(pick(r, ["finding_number"]));
  const ignoredRow = (r: Record<string, unknown>) => truthy(pick(r, IGNORE_KEYS));

  // Ignore on either side hides both entries sharing the finding_number
  const ignoredNums = new Set<number>();
  let ignoredUnnumbered = 0;
  for (const r of [...detRows, ...sumRows]) {
    if (!ignoredRow(r)) continue;
    const n = numOf(r);
    if (n != null) ignoredNums.add(n);
    else ignoredUnnumbered++;
  }
  const hidden = (r: Record<string, unknown>) => {
    if (ignoredRow(r)) return true;
    const n = numOf(r);
    return n != null && ignoredNums.has(n);
  };

  const details = detRows
    .map((r, index) => ({ r, index }))
    .filter(({ r }) => !hidden(r))
    .map(({ r, index }) => {
      const risk = riskLabel(pick(r, ["risk"]));
      return {
        index,
        number: numOf(r),
        risk,
        severity: severityOf(risk),
        title: cleanText(pick(r, ["finding", "title"])) ?? "",
        location: cleanText(pick(r, ["location"])),
        explanation: cleanText(pick(r, ["explanation"])),
        recommendation: cleanText(pick(r, ["recommendation"])),
      };
    })
    .filter((d) => d.title || d.explanation || d.recommendation)
    .sort(byRiskThenNumber)
    .map(({ index: _i, ...d }): AnalysisFinding => d);

  const summary = sumRows
    .map((r, index) => ({ r, index }))
    .filter(({ r }) => !hidden(r))
    .map(({ r, index }) => {
      const risk = riskLabel(pick(r, ["risk"]));
      return {
        index,
        number: numOf(r),
        risk,
        severity: severityOf(risk),
        title: cleanText(pick(r, ["title", "finding"])) ?? "",
        action: cleanText(pick(r, ["action", "recommendation"])),
      };
    })
    .filter((s) => s.title || s.action)
    .sort(byRiskThenNumber)
    .map(({ index: _i, ...s }): AnalysisSummaryItem => s);

  return { status: "structured", summary, details, ignoredCount: ignoredNums.size + ignoredUnnumbered };
}

/** "5 findings: 3 High, 2 Medium" (counts the details; the summary if there are no details). */
export function findingCountLine(a: ContractAnalysis): string {
  const items: { risk: string | null }[] = a.details.length ? a.details : a.summary;
  const counts = new Map<string, number>();
  for (const it of items) {
    const k = it.risk ?? "Unrated";
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const rank = (k: string) => (RISK_ORDER.includes(k) ? RISK_ORDER.indexOf(k) : 99);
  const parts = [...counts.keys()].sort((x, y) => rank(x) - rank(y)).map((k) => `${counts.get(k)} ${k}`);
  return `${items.length} finding${items.length === 1 ? "" : "s"}: ${parts.join(", ")}`;
}

function summarySegs(s: AnalysisSummaryItem, reg: PDFFont, bold: PDFFont): Seg[] {
  const segs: Seg[] = [];
  if (s.risk) segs.push({ text: `[${s.risk}] `, font: bold, color: s.severity ? severityColor(s.severity) : C.muted });
  segs.push({ text: numbered(s.number, s.title), font: bold, color: C.brandDark });
  if (s.action) segs.push({ text: `\n${s.action}`, font: reg, color: C.ink });
  return segs;
}

function findingCard(d: AnalysisFinding): CardBlock {
  const fields: Field[] = [];
  if (d.location) fields.push({ label: "Location", text: d.location });
  if (d.explanation) fields.push({ label: "Explanation", text: d.explanation });
  if (d.recommendation) fields.push({ label: "Recommendation", text: d.recommendation });
  return { kind: "card", title: numbered(d.number, d.title), tag: d.risk ?? undefined, severity: d.severity, fields };
}

/** Draws the whole section (title, intro, count, Key Findings, Finding Details). Returns the parsed analysis. */
export function drawContractAnalysis(f: Flow, raw: unknown, o: ContractAnalysisOptions = {}): ContractAnalysis {
  const { reg, bold } = f.host;
  const S = COMPACT;
  const a = parseContractAnalysis(raw);

  f.section(o.title ?? "Offer Contract Analysis", 60);
  if (o.intro) f.paragraph([{ text: o.intro, font: reg, color: C.muted }], { size: 8, after: 6 });

  if (a.status === "none") {
    f.muted(o.noneText ?? NONE_TEXT, S.body);
    return a;
  }
  if (a.status === "unrecognized") {
    if (o.fallback) o.fallback(f, raw);
    else f.muted(o.noneText ?? NONE_TEXT, S.body);
    return a;
  }

  if (!a.details.length && !a.summary.length) {
    f.muted(o.cleanText ?? CLEAN_TEXT, S.body);
  } else {
    f.paragraph([{ text: findingCountLine(a), font: bold, color: C.ink }], { size: 8.5, after: 4 });
    if ((o.showSummary ?? true) && a.summary.length) {
      f.subheading("Key Findings", S.sub);
      for (const s of a.summary) f.bullet(summarySegs(s, reg, bold), S.body, S.lh);
      f.y -= 4;
    }
    if (a.details.length) {
      f.subheading("Finding Details", S.sub);
      for (const d of a.details) f.card(findingCard(d), S);
    }
  }

  if (o.showIgnoredNote && a.ignoredCount) {
    const n = a.ignoredCount;
    f.muted(`${n} finding${n === 1 ? "" : "s"} marked Ignore ${n === 1 ? "is" : "are"} not shown.`, 7.5);
  }
  return a;
}

// =====================================================================================
// §6 Offer asks — OFFERS.buyer_asks → contingencies + buyer asks, FULL text (never shortened)
//   Known shape: { "contingencies": [string…], "non_contingencies": [string…] }
//   Older shapes (array, { "Solar Panel": true }, objects) are treated entirely as buyer asks.
// =====================================================================================
export interface BuyerAsks {
  /** buyer_asks.contingencies */
  contingencies: string[];
  /** buyer_asks.non_contingencies ("Buyer Asks" in the UI) */
  buyerAsks: string[];
}

const LIST_LABEL_KEYS = ["name", "label", "title", "item", "ask", "contingency", "description", "text"];
const CONTINGENCY_KEYS = ["contingencies"];
const NON_CONTINGENCY_KEYS = ["noncontingencies", "buyerasks", "asks", "otherasks"];

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

/** Splits OFFERS.buyer_asks; every item keeps all of its text. hiddenKeys: metadata keys to drop from object items. */
export function splitBuyerAsks(raw: unknown, o: { hiddenKeys?: string[] } = {}): BuyerAsks {
  const jd = createJsonDoc({ hiddenKeys: o.hiddenKeys ?? [] });

  const objectItemText = (obj: Record<string, unknown>): string | null => {
    if (jd.isIgnored(obj)) return null;
    const keys = Object.keys(obj).filter((k) => !jd.isHiddenKey(k));
    const lk = keys.find((k) => LIST_LABEL_KEYS.includes(nk(k)) && typeof obj[k] === "string" && collapse(obj[k] as string));
    const label = lk ? collapse(obj[lk] as string) : null;

    const parts: string[] = [];
    for (const k of keys) {
      if (k === lk) continue;
      const x = obj[k];
      let t: string | null = null;
      if (typeof x === "string") t = collapse(x) || null;
      else if (typeof x === "number" && Number.isFinite(x)) t = String(x);
      else if (typeof x === "boolean") t = x ? "Yes" : "No";
      else if (x != null && typeof x === "object") t = toFullList(x).join("; ") || null;
      if (t) parts.push(`${humanize(k)}: ${t}`);
    }
    if (label && parts.length) return `${label} (${parts.join("; ")})`;
    return label ?? (parts.length ? parts.join("; ") : null);
  };

  const toFullList = (input: unknown): string[] => {
    const v = parseMaybeJson(input);
    if (v == null) return [];
    if (typeof v === "string") { const s = collapse(v); return s ? [s] : []; }
    if (typeof v === "number") return Number.isFinite(v) ? [String(v)] : [];
    if (typeof v === "boolean") return [];
    if (Array.isArray(v)) {
      return v.flatMap((x) => {
        if (isObj(x)) { const t = objectItemText(x); return t ? [t] : []; }
        return toFullList(x);
      });
    }
    if (isObj(v)) {
      if (jd.isIgnored(v)) return [];
      if (Object.keys(v).some((k) => LIST_LABEL_KEYS.includes(nk(k)) && typeof v[k] === "string")) {
        const t = objectItemText(v);
        return t ? [t] : [];
      }
      return Object.entries(v)
        .filter(([k]) => !jd.isHiddenKey(k))
        .flatMap(([k, x]) => {
          if (x === true) return [collapse(k)];
          if (typeof x === "string" && collapse(x)) return [`${collapse(k)}: ${collapse(x)}`];
          if (isObj(x) || Array.isArray(x)) {
            const inner = toFullList(x);
            return inner.length ? [`${collapse(k)}: ${inner.join("; ")}`] : [];
          }
          return [];
        });
    }
    return [];
  };

  const v = parseMaybeJson(raw);
  if (v == null) return { contingencies: [], buyerAsks: [] };
  if (isObj(v)) {
    const keys = Object.keys(v);
    const ck = keys.find((k) => CONTINGENCY_KEYS.includes(nk(k)));
    const ak = keys.find((k) => NON_CONTINGENCY_KEYS.includes(nk(k)));
    if (ck || ak) {
      return {
        contingencies: ck ? toFullList(v[ck]) : [],
        buyerAsks: ak ? toFullList(v[ak]) : [],
      };
    }
  }
  return { contingencies: [], buyerAsks: toFullList(v) };
}

// =====================================================================================
// §7 Request helpers
// =====================================================================================
/**
 * Optional cover "Prepared For" override from the request ("reportFor" or "ReportFor", body or query).
 * Returns the trimmed text, null (use the report's default), or a 400 Response.
 */
export function readReportFor(params: RequestParams, maxLength = 200): string | null | Response {
  const raw = params.get("reportFor") ?? params.get("ReportFor");
  if (raw == null) return null;
  if (typeof raw !== "string") return errorResponse(400, "reportFor must be a string or null");
  const v = raw.replace(/\s+/g, " ").trim();
  if (!v) return null;
  if (v.length > maxLength) {
    return errorResponse(400, `reportFor must be at most ${maxLength} characters (got ${v.length})`);
  }
  return v;
}