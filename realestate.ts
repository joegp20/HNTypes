/**
 * realestate.ts — shared REAL-ESTATE layer for HN report Edge Functions (Supabase + pdf-lib).
 *
 * Sits on top of pdfReport.ts (generic rendering). Unlike pdfReport, this file knows the HN schema:
 * PROPERTY_FOR_SALE, PROPERTY_SALE_HNWINDOWS, PROPERTY_PICTURE_FILES, CCP, CCP_CONTENT_BLOCKS, OFFERS and the
 * OFFERS.analysis / OFFERS.buyer_asks jsonb shapes. Keep the HNTypes repo PRIVATE.
 *
 * Usage (function deno.json):
 *   "pdfReport":  "https://raw.githubusercontent.com/joegp20/HNTypes/main/pdfReport.ts"
 *   "realestate": "https://raw.githubusercontent.com/joegp20/HNTypes/main/realestate.ts?v=1.8.0"
 *   "@supabase/supabase-js": "jsr:@supabase/supabase-js@2"
 * This file imports ./pdfReport.ts and ./hntypes.ts relatively → same commit, no extra import-map entries.
 * Bump the "?v=" query on every realestate release so deploys never reuse a cached older copy.
 * CCPReportType is re-exported here, so report functions can import it from "realestate".
 *
 * Sections
 *   §1 Errors & sale window   ReportError (+ code), ReportErrorCode, reportErrorResponse, codedErrorResponse,
 *                             SaleWindow, loadActiveSaleWindow, isInWindow
 *   §2 Property               PropertyModel / SellerPropertyModel, explicit columns, loadListedProperty, loadPropertyPhoto
 *   §3 Branding               loadTeamTemplate – cover + body backgrounds (and body layer) from a CCP template
 *   §4 Sections               propertyCardLines, drawPropertyCard, drawTermsGrid, drawChecklist
 *   §5 Contract analysis      parseContractAnalysis, findingCountLine, drawContractAnalysis
 *   §6 Offer asks             splitBuyerAsks (OFFERS.buyer_asks → contingencies + buyer asks, full text)
 *   §7 Request helpers        readReportForRequest, effectiveReportFor ("Prepared For" incl. refresh reuse),
 *                             cleanReportTitle, fitTitleLine (custom report title)
 *   §8 CCP packages           readCcpPackageRequest, loadCcpPackage, resolveCcpPackage, publishCcpPackage,
 *                             cleanPackageFilename, offerExists
 *                             (every generated report = one CCP row of type 'package';
 *                              templates may be the property team's own or SHARED "Unaffiliated" ones)
 *
 * Visibility rule (§1): a property is reportable only while it has an ACTIVE sale window
 * (PROPERTY_SALE_HNWINDOWS.is_active, at most one per property). Artifacts belong to the current
 * window when created_at >= window.created_at.
 *
 * Privacy by construction (§2): explicit column lists. Seller-private columns (owners, goal price,
 * assessed value, listing agreement) are fetched only with { seller: true }. Never selected:
 * mortgage_remaining, adjusted_cost_basis, tax_filing_status, seller_id, seller_context, agent_notes.
 *
 * Environment
 *   SHARED_CCPTEMPLATE_TEAM_ID  integer >= 0 (optional; default 0). CCP templates with this team_id are
 *                               SHARED: usable by every team. Same secret as get_ccps_byteam/_byagentid.
 *
 * Changes
 *   1.8.0  Custom report title (CCP.report_title) from the caller's RAW packageFilename text.
 *          §7 cleanReportTitle: trim the ends; keep printable ASCII (0x20–0x7E) only – tabs, newlines,
 *          accented letters and emoji are dropped; internal spaces are NOT collapsed; longer than
 *          REPORT_TITLE_MAX (120) → cut to 117 + "..."; null when nothing is left.
 *          fitTitleLine: one line, cut with "..." to fit a width (cover title, header band).
 *          §8 CcpPackageRequest.title (NEW packages only); CcpPackage.reportTitle; ResolvedCcpPackage.reportTitle
 *          + reportTitleSource ("request" | "inherited" | "default"). A refresh always keeps the stored title
 *          (a packageFilename passed on refresh is ignored, as before). publishCcpPackage writes
 *          CCP.report_title. Requires column CCP.report_title (migration M-R2).
 *   1.7.0  §8 Caller-chosen file name + in-place refresh + pinned subject.
 *          - Request "packageFilename" (NEW packages only): cleaned by cleanPackageFilename (extension dropped,
 *            spaces → "-", only A–Z a–z 0–9 _ - kept, ≤ 100 chars, ".pdf" forced). Empty after cleanup →
 *            400 PACKAGE_FILENAME_INVALID. Name already in the bucket → 409 PACKAGE_FILENAME_EXISTS (checked
 *            before rendering and enforced atomically by the upload). On a refresh it is ignored (logged).
 *          - The storage name is decided by resolveCcpPackage (ResolvedCcpPackage.storagePath): refresh =
 *            the package's existing package_filename; new = the custom name, else options.defaultFilename.
 *            PublishCcpPackageOptions.storagePath REMOVED.
 *          - Refresh OVERWRITES the same object (upsert); every upload uses cacheControl 60 s so old signed
 *            links show the new PDF quickly. A refreshed package keeps its file name.
 *          - Refresh subject guard: CCP.report_type must equal options.reportType (REQUIRED) and, when both
 *            are known, CCP.offer_id must equal options.offerId. The filename-prefix check now applies only
 *            to legacy rows with no report_type.
 *          - CCP.offer_id written when PublishCcpPackageOptions.offerId is set (Offer Contract Analysis).
 *          - loadCcpPackage exported (callers read CCP.offer_id before loading the report); resolve accepts it
 *            preloaded via options.existing. offerExists(sb, id) helper.
 *          §1 ReportError.code (fixed ReportErrorCode values) + reportErrorResponse / codedErrorResponse:
 *          error JSON is { error, code, detail } (code null unless a fixed code applies).
 *          Requires column CCP.offer_id (migration M-R1). storeAndSign is no longer used here.
 *   1.6.0  §7 "Prepared For" reuse on refresh. readReportFor REPLACED by readReportForRequest, which
 *          distinguishes omitted (null/missing) from reset ("" / whitespace) from custom text.
 *          effectiveReportFor(request, existingPackage): custom → it ("request"); omitted on a refresh →
 *          the package's previous CCP.prepared_for, i.e. whatever printed last ("inherited"); otherwise →
 *          null = the report's current default ("default").
 *   1.5.0  §8 SHARED templates: a template is accepted when its team_id is the property's team OR
 *          SHARED_CCPTEMPLATE_TEAM_ID (exported). CcpTemplate.shared; ResolvedCcpPackage.packageTeamId
 *          (= the property's team). Package rows are ALWAYS saved with the property's team (never the
 *          shared id). Refresh guard compares the package's team with the PROPERTY's team, so a refresh
 *          may switch between the team's branded template and a shared one.
 *          §3 block tie-break by id (CCP_CONTENT_BLOCKS.number was dropped).
 *   1.4.0  §8 PublishCcpPackageOptions.reportType (REQUIRED, CCPReportType) → CCP.report_type, written in the
 *          same insert/update as the rest of the package row (a refresh also corrects older rows).
 *          Validated BEFORE the PDF is stored. PublishedCcpPackage.reportType returned.
 *          Requires column CCP.report_type. Re-exports CCPReportType from ./hntypes.ts.
 *   1.3.0  §8 CCP packages: request params ccpid / package_templateid, validation (template type/team/report
 *          kind; package type/team/address/subject), store + sign + insert/update CCP + delete superseded PDF.
 *          Requires column CCP.package_templateid. Imports CCPType from ./hntypes.ts.
 *          §3 TeamTemplateOptions.ccpId: use exactly one template CCP (no newest-CCP search).
 *   1.2.0  §6 splitBuyerAsks, §7 readReportFor (shared by both reports).
 *   1.1.1  Body layer read from CCP_CONTENT_BLOCKS.background_layer OR .type ("under" | "over");
 *          blocks selected with * so a missing column can never break the template lookup.
 *   1.1.0  TeamTemplate.bodyLayer; TeamTemplateOptions.defaultBodyLayer. Requires pdfReport 1.2.0.
 */

import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import {
  type Asset, type BackgroundLayer, C, type CardBlock, COMPACT, CONTENT_W, createJsonDoc, downloadImage,
  drawAligned, drawImageCover, drawRoundedRect, embedImage, errorResponse, fetchImage, type Field,
  FIFTY_YEARS_SECONDS, type Flow, type Fonts, humanize, type ImageAsset, loadAsset, PAGE, parseBackgroundLayer,
  parseStorageUrl, type PDFDocument, type PDFFont, type PDFPage, refFromBucketLocation, type RequestParams,
  sanitize, type Seg, type Severity, severityColor, sizeToFit, type StorageRef, usd, wrapText,
} from "./pdfReport.ts";
import { CCPReportType, CCPType } from "./hntypes.ts";

// Re-export so report functions can `import { CCPReportType } from "realestate"` (no extra import-map entry)
export { CCPReportType };

export const REALESTATE_VERSION = "1.8.0";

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
/** Fixed, machine-readable error codes the UI may branch on (returned as "code" in error JSON). */
export const ReportErrorCode = {
  /** 409 – a report with the requested packageFilename already exists. */
  PACKAGE_FILENAME_EXISTS: "PACKAGE_FILENAME_EXISTS",
  /** 400 – packageFilename is not a string or has no usable characters. */
  PACKAGE_FILENAME_INVALID: "PACKAGE_FILENAME_INVALID",
  /** 404 – the offer a report was created for no longer exists (refresh). */
  REPORT_OFFER_UNAVAILABLE: "REPORT_OFFER_UNAVAILABLE",
} as const;
export type ReportErrorCode = typeof ReportErrorCode[keyof typeof ReportErrorCode];

/** Expected, user-facing failure with an HTTP status (404 not found, 409 not listed, …) and optional code. */
export class ReportError extends Error {
  readonly status: number;
  readonly detail: unknown;
  /** Fixed ReportErrorCode for errors the UI branches on; null otherwise. */
  readonly code: ReportErrorCode | null;
  constructor(status: number, message: string, detail?: unknown, code?: ReportErrorCode | null) {
    super(message);
    this.name = "ReportError";
    this.status = status;
    this.detail = detail ?? null;
    this.code = code ?? null;
  }
}

/** Error JSON with a code: { error, code, detail }. */
export function codedErrorResponse(
  status: number, message: string, code: ReportErrorCode | null, detail?: unknown,
): Response {
  return Response.json({ error: message, code, detail: detail ?? null }, { status });
}

/** ReportError → { error, code, detail } with the error's status. */
export function reportErrorResponse(e: ReportError): Response {
  return codedErrorResponse(e.status, e.message, e.code, e.detail);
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
// §3 Branding — template cover + body backgrounds
//   Exact template (ccpId set, e.g. from §8 resolveCcpPackage): only that CCP's blocks are used — no team
//   filter, so SHARED templates (validated by resolveCcpPackage) work the same as team templates.
//   Otherwise: property.team_id → CCP (team_id, optional type, newest updated_at first);
//   template = newest CCP that has the cover block; the body comes from the SAME CCP (never mixed);
//   if no CCP has the cover, the body comes from the newest CCP that has one.
//   CCP_CONTENT_BLOCKS: url_signed_background not null; names matched case/space/punctuation-insensitively;
//   several matching blocks → lowest block id wins.
//   Body layer: CCP_CONTENT_BLOCKS.background_layer, else .type, when "under" | "over"
//   (anything else, e.g. "static" or NULL → defaultBodyLayer). Covers are always drawn under their text.
//   Fallbacks: default artwork paths → plain cover / no body.
// =====================================================================================
export interface TeamTemplateOptions {
  /** false → no cover at all (source "off"). Default true. */
  coverEnabled?: boolean;
  /** false → skip the CCP lookup, use defaults only. Default true. */
  teamLookup?: boolean;
  /** Exact template CCP.id. Set → only this CCP's blocks are used (no newest-CCP search; ccpType ignored). */
  ccpId?: number | null;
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
  /** Restrict the newest-CCP search to a CCP.type. null/undefined = any. */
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
  let ccpIds: number[];
  if (o.ccpId != null) {
    // Exact template (validated by the caller, e.g. resolveCcpPackage; may be a shared template)
    ccpIds = [o.ccpId];
  } else {
    let q = sb.from("CCP").select("id, type, updated_at").eq("team_id", teamId);
    if (o.ccpType) q = q.eq("type", o.ccpType);
    const { data: ccps, error: cErr } = await q
      .order("updated_at", { ascending: false })
      .order("id", { ascending: false });
    if (cErr) throw cErr;
    ccpIds = ((ccps as Row[]) ?? []).map((c) => Number(c.id));
  }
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
      .sort((a, b) => Number(a.id) - Number(b.id));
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

/** Cover + body backgrounds (and the body layer) for a team / exact template, with fallbacks. Never throws. */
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
      console.log(`team ${teamId}${o.ccpId != null ? ` (ccp ${o.ccpId})` : ""}: no "${name}" background in CCP`);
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
//   "Prepared For" (reportFor / ReportFor, body or query)
//     omitted  (null / missing)     → NEW: the report's default · REFRESH: reuse the package's previous
//                                     CCP.prepared_for (whatever printed last, custom or default)
//     reset    ("" / whitespace)    → the report's CURRENT default (new or refresh)
//     custom   (text, ≤ maxLength)  → that text
//   Custom report title (CCP.report_title) — from the caller's raw packageFilename text (§8):
//     cleanReportTitle → stored text; fitTitleLine → one drawn line cut with "..."
// =====================================================================================
export type ReportForRequest =
  | { kind: "omitted" }
  | { kind: "reset" }
  | { kind: "custom"; value: string };

/** Where the effective "Prepared For" came from. */
export type ReportForSource = "request" | "inherited" | "default";

export interface EffectiveReportFor {
  /** Text to pass to the cover as reportFor; null = use the report's default. */
  reportFor: string | null;
  source: ReportForSource;
}

/** Reads reportFor / ReportFor. Returns the request kind or a 400 Response. */
export function readReportForRequest(params: RequestParams, maxLength = 200): ReportForRequest | Response {
  const raw = params.get("reportFor") ?? params.get("ReportFor");
  if (raw == null) return { kind: "omitted" };
  if (typeof raw !== "string") return errorResponse(400, "reportFor must be a string, \"\" (reset to default) or null");
  const v = raw.replace(/\s+/g, " ").trim();
  if (!v) return { kind: "reset" };
  if (v.length > maxLength) {
    return errorResponse(400, `reportFor must be at most ${maxLength} characters (got ${v.length})`);
  }
  return { kind: "custom", value: v };
}

/**
 * Effective "Prepared For" for this run. `existing` = the package being refreshed (from resolveCcpPackage),
 * null for a new package. Inherited text is reused exactly as stored in CCP.prepared_for.
 */
export function effectiveReportFor(
  req: ReportForRequest, existing: Pick<CcpPackage, "preparedFor"> | null,
): EffectiveReportFor {
  if (req.kind === "custom") return { reportFor: req.value, source: "request" };
  if (req.kind === "omitted" && existing?.preparedFor) {
    return { reportFor: existing.preparedFor, source: "inherited" };
  }
  return { reportFor: null, source: "default" };
}

/** Max stored length of a custom report title (CCP.report_title; matches ccp_report_title_package_chk). */
export const REPORT_TITLE_MAX = 120;

/** Truncation marker for titles (plain ASCII dots, so the cut is visible). */
const TITLE_CUT = "...";

/**
 * Caller's raw text → stored report title, or null if nothing printable remains.
 *   1. trim the ends
 *   2. keep printable ASCII only (0x20–0x7E: letters, digits, space, keyboard punctuation);
 *      tabs, newlines, accented letters, emoji, … are DROPPED (not replaced)
 *   3. trim the ends again (dropping can expose spaces); internal spaces are NOT collapsed
 *   4. longer than REPORT_TITLE_MAX → cut to REPORT_TITLE_MAX - 3 and append "..."
 * "  Smith Offers (v2) & Review.docx " → "Smith Offers (v2) & Review.docx"
 */
export function cleanReportTitle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let s = raw.trim().replace(/[^\x20-\x7E]/g, "").trim();
  if (s.length > REPORT_TITLE_MAX) s = s.slice(0, REPORT_TITLE_MAX - TITLE_CUT.length).trimEnd() + TITLE_CUT;
  return s || null;
}

/** One line no wider than maxW at `size`; cut with "..." when it doesn't fit. */
export function fitTitleLine(text: string, font: PDFFont, size: number, maxW: number): string {
  const t = sanitize(text).replace(/\n/g, " ");
  if (font.widthOfTextAtSize(t, size) <= maxW) return t;
  let s = t;
  while (s.length > 0 && font.widthOfTextAtSize(s.trimEnd() + TITLE_CUT, size) > maxW) s = s.slice(0, -1);
  return s.trimEnd() + TITLE_CUT;
}

// =====================================================================================
// §8 CCP packages — every generated report is recorded as ONE CCP row of type 'package'
//   CCP holds templates (type 'template') and packages (type 'package'). A package row stores:
//     name                    ← copied from the template used
//     team_id                 ← the PROPERTY's team (also when the template is shared)
//     package_templateid      ← the template's CCP.id (NULL on template rows)
//     report_type             ← which report produced it (CCPReportType, passed by the report function)
//     offer_id                ← the offer the report is about (Offer Contract Analysis only; pinned at create)
//     report_title            ← custom title (caller's raw packageFilename text, cleanReportTitle; pinned at
//                               create; NULL = the report's default title)
//     prepared_for            ← the "Prepared For" text the cover printed (reused by a refresh, §7)
//     property_address, url_signed_package, package_filename (storage object name, flat)
//   Usable templates: the property team's own + SHARED ones (team_id = SHARED_CCPTEMPLATE_TEAM_ID).
//   Request: ccpid null/missing = NEW package (package_templateid required; packageFilename optional);
//            ccpid set          = REFRESH that package (package_templateid optional: default = the package's own;
//                                 packageFilename ignored – the package keeps its name and title).
//   File name: NEW → cleanPackageFilename(packageFilename) else the report's auto name;
//              REFRESH → the package's existing package_filename, overwritten in place.
//   Title:     NEW → cleanReportTitle(packageFilename) else null (default title);
//              REFRESH → the package's stored report_title.
//   Flow: readCcpPackageRequest → [loadCcpPackage] → resolveCcpPackage (validate BEFORE rendering) →
//         effectiveReportFor → render → publishCcpPackage (store + sign → insert/update row).
// =====================================================================================
/** Request parameter names. */
export const CCP_ID_PARAM = "ccpid";
export const CCP_TEMPLATE_PARAM = "package_templateid";
export const CCP_FILENAME_PARAM = "packageFilename";

/** Max length of a caller-chosen name, before ".pdf". */
export const PACKAGE_FILENAME_MAX = 100;

/** Cache time for stored packages; short so a refreshed (overwritten) PDF shows up quickly on old links. */
const PACKAGE_CACHE_SECONDS = 60;

/** Team id whose templates are shared by all teams. Env SHARED_CCPTEMPLATE_TEAM_ID (default 0). */
function readSharedTemplateTeamId(): number {
  const raw = (Deno.env.get("SHARED_CCPTEMPLATE_TEAM_ID") ?? "").trim();
  if (raw === "") return 0;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    console.warn(`SHARED_CCPTEMPLATE_TEAM_ID="${raw}" is not a non-negative integer; using 0`);
    return 0;
  }
  return n;
}
export const SHARED_CCPTEMPLATE_TEAM_ID = readSharedTemplateTeamId();

export interface CcpPackageRequest {
  /** Existing package to refresh; null = new package. */
  ccpId: number | null;
  /** Template to use; null = the refreshed package's own template. */
  templateId: number | null;
  /** NEW packages only: the cleaned caller-chosen storage name ("Name.pdf"); null = auto-generated. */
  filename: string | null;
  /** NEW packages only: custom report title from the RAW packageFilename text (cleanReportTitle); null = none. */
  title: string | null;
  /** REFRESH only: a packageFilename that was passed and is ignored (for the log); null if none. */
  ignoredFilename: string | null;
}

export interface CcpTemplate {
  id: number;
  name: string;
  /** The template's own team_id (SHARED_CCPTEMPLATE_TEAM_ID for shared templates). */
  teamId: number;
  /** true when the template is shared by all teams. */
  shared: boolean;
}

export interface CcpPackage {
  id: number;
  name: string;
  teamId: number | null;
  templateId: number | null;
  /** CCP.report_type (null/0 on legacy rows). */
  reportType: number | null;
  /** CCP.offer_id – the offer an Offer Contract Analysis package was created for (null otherwise). */
  offerId: number | null;
  /** CCP.report_title – the custom title set at create (null = the report's default title). */
  reportTitle: string | null;
  propertyAddress: string | null;
  /** What the cover printed last time (trimmed; null if empty). Reused by §7 effectiveReportFor. */
  preparedFor: string | null;
  urlSignedPackage: string | null;
  packageFilename: string | null;
}

/** Where the storage name came from: caller (new), the package being refreshed, or the auto name. */
export type FilenameSource = "request" | "inherited" | "default";

/** Where the report title came from: caller (new), the package being refreshed, or none (default title). */
export type ReportTitleSource = "request" | "inherited" | "default";

export interface ResolvedCcpPackage {
  template: CcpTemplate;
  /** Team the package row belongs to = the property's team (never the shared id). */
  packageTeamId: number;
  /** The package being refreshed; null for a new package. */
  existing: CcpPackage | null;
  /** Object name to write (flat) → CCP.package_filename. Refresh = the existing name (overwritten). */
  storagePath: string;
  filenameSource: FilenameSource;
  /** true when storagePath is a caller-chosen name (new or inherited) rather than the report's auto name. */
  customFilename: boolean;
  /** Custom title to print (→ CCP.report_title); null = the report's default title. */
  reportTitle: string | null;
  reportTitleSource: ReportTitleSource;
}

export interface ResolveCcpPackageOptions {
  /** The property's team; the template must belong to it or be shared. The package is saved under it. */
  teamId: number | null;
  /** A block name that identifies this report's templates, e.g. "Offer Contract Analysis Cover". */
  reportBlockName: string;
  /** One-line property address (CCP.property_address); a refreshed package must have the same address. */
  propertyAddress: string;
  /** Which report this is; a refreshed package with a report_type must have the same one. */
  reportType: CCPReportType;
  /** Offer Contract Analysis: the report's offer; a refreshed package with an offer_id must have the same one. */
  offerId?: number | null;
  /** Finished-packages bucket (used to check that a caller-chosen name is free). */
  bucket: string;
  /** Auto-generated object name, used when the caller gives no name (and for legacy rows without one). */
  defaultFilename: string;
  /** Storage-name prefix of this report + subject, e.g. "Contract-Analysis_O12_". Used for (a) the legacy
   *  refresh guard on rows without report_type and (b) telling auto names from caller-chosen ones. */
  filenamePrefix?: string | null;
  /** The package being refreshed, if the caller already loaded it with loadCcpPackage (same ccpid). */
  existing?: CcpPackage | null;
}

export interface PublishCcpPackageOptions {
  /** Finished-packages bucket. Superseded PDFs are deleted only from this bucket. */
  bucket: string;
  propertyAddress: string;
  /** The "Prepared For" text the cover printed → CCP.prepared_for. */
  preparedFor: string;
  /** Which report produced this package → CCP.report_type. Must be a report value (> 0), e.g.
   *  CCPReportType.CCP_TYPE_OFFERS_COMPARISON or CCPReportType.CCP_TYPE_OFFER_ANALYSIS. */
  reportType: CCPReportType;
  /** → CCP.offer_id (Offer Contract Analysis). Omit/null to leave the column untouched. */
  offerId?: number | null;
  /** Default FIFTY_YEARS_SECONDS. */
  signedUrlTtlSeconds?: number;
}

export interface PublishedCcpPackage {
  ccpId: number;
  action: "created" | "refreshed";
  /** The CCP.report_type written to the row. */
  reportType: CCPReportType;
  bucket: string;
  storagePath: string;
  signedUrl: string;
  signedUrlExpiresAt: string;
  /** true when an existing object was overwritten in place (refresh). */
  overwritten: boolean;
  /** Refresh only: a superseded object under a DIFFERENT name that was deleted ("bucket/path"); usually null. */
  replacedObject: string | null;
}

const CCP_TEMPLATE_COLUMNS = "id, name, type, team_id";
const CCP_PACKAGE_COLUMNS =
  "id, name, type, team_id, package_templateid, report_type, offer_id, report_title, property_address, " +
  "prepared_for, url_signed_package, package_filename";

/** True when v is a CCPReportType member that identifies a report (> 0; 0 = not a report). */
function isPackageReportType(v: unknown): v is CCPReportType {
  return typeof v === "number" && Number.isInteger(v) && v > 0 &&
    (Object.values(CCPReportType) as unknown[]).includes(v);
}

/** null/missing/"" → null; positive integer → number; anything else → 400 Response. */
function readOptionalId(params: RequestParams, name: string): number | null | Response {
  const raw = params.get(name);
  if (raw == null || (typeof raw === "string" && !raw.trim())) return null;
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim()) : NaN;
  if (!Number.isInteger(n) || n <= 0) return errorResponse(400, `${name} must be a positive integer or null`);
  return n;
}

/**
 * Caller-chosen name → flat storage name, or null if nothing usable remains.
 *   1. trim; drop ONE trailing extension (".pdf", ".docx", … = "." + 1–5 letters/digits)
 *   2. accented letters → plain letters (é → e)
 *   3. whitespace runs → "-"
 *   4. keep only A–Z a–z 0–9 _ -   (removes "/", ".", and everything else)
 *   5. collapse "--", trim - and _ at both ends, cap at PACKAGE_FILENAME_MAX
 *   6. append ".pdf"
 * "Smith  Offer / Review.v2.PDF" → "Smith-Offer-Reviewv2.pdf"
 */
export function cleanPackageFilename(raw: string): string | null {
  let s = String(raw ?? "").trim();
  s = s.replace(/\.[A-Za-z0-9]{1,5}$/, "");
  s = s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  s = s.replace(/\s+/g, "-");
  s = s.replace(/[^A-Za-z0-9_-]/g, "");
  s = s.replace(/-{2,}/g, "-").replace(/^[-_]+|[-_]+$/g, "");
  s = s.slice(0, PACKAGE_FILENAME_MAX).replace(/[-_]+$/, "");
  return s ? `${s}.pdf` : null;
}

/**
 * Reads ccpid + package_templateid + packageFilename. A new package (ccpid null) requires package_templateid.
 * packageFilename: NEW → cleaned file name (400 PACKAGE_FILENAME_INVALID if unusable; null/"" = auto name)
 *                        + custom title from the same RAW text (cleanReportTitle);
 *                  REFRESH → not validated, recorded as ignoredFilename (name and title stay as stored).
 */
export function readCcpPackageRequest(params: RequestParams): CcpPackageRequest | Response {
  const ccpId = readOptionalId(params, CCP_ID_PARAM);
  if (ccpId instanceof Response) return ccpId;
  const templateId = readOptionalId(params, CCP_TEMPLATE_PARAM);
  if (templateId instanceof Response) return templateId;
  if (ccpId == null && templateId == null) {
    return errorResponse(
      400,
      `${CCP_TEMPLATE_PARAM} is required for a new package (${CCP_ID_PARAM} null); ` +
        `pass ${CCP_ID_PARAM} to refresh an existing package`,
    );
  }

  const rawName = params.get(CCP_FILENAME_PARAM);
  const named = rawName != null && !(typeof rawName === "string" && !rawName.trim());

  if (ccpId != null) {
    return { ccpId, templateId, filename: null, title: null, ignoredFilename: named ? String(rawName) : null };
  }
  if (!named) return { ccpId, templateId, filename: null, title: null, ignoredFilename: null };

  if (typeof rawName !== "string") {
    return codedErrorResponse(
      400, `${CCP_FILENAME_PARAM} must be a string or null`, ReportErrorCode.PACKAGE_FILENAME_INVALID,
    );
  }
  const filename = cleanPackageFilename(rawName);
  if (!filename) {
    return codedErrorResponse(
      400,
      `${CCP_FILENAME_PARAM} "${rawName}" has no usable characters (letters, digits, "-" or "_")`,
      ReportErrorCode.PACKAGE_FILENAME_INVALID,
      { packageFilename: rawName },
    );
  }
  return { ccpId, templateId, filename, title: cleanReportTitle(rawName), ignoredFilename: null };
}

async function selectCcp(sb: SupabaseClient, id: number, cols: string): Promise<Row | null> {
  const { data, error } = await sb.from("CCP").select(cols).eq("id", id).maybeSingle();
  if (error) throw new Error(`CCP ${id} lookup failed: ${error.message}`);
  return data ?? null;
}

/** The package row to refresh. Throws ReportError 404 (not found) or 409 (not a package). */
export async function loadCcpPackage(sb: SupabaseClient, ccpId: number): Promise<CcpPackage> {
  const r = await selectCcp(sb, ccpId, CCP_PACKAGE_COLUMNS);
  if (!r) throw new ReportError(404, `CCP package ${ccpId} not found`);
  if (r.type !== CCPType.CCP_TYPE_PACKAGE) {
    throw new ReportError(
      409,
      `CCP ${ccpId} is of type "${r.type}", not "${CCPType.CCP_TYPE_PACKAGE}"; only packages can be refreshed`,
    );
  }
  return {
    id: Number(r.id),
    name: String(r.name ?? ""),
    teamId: num(r.team_id),
    templateId: num(r.package_templateid),
    reportType: num(r.report_type),
    offerId: num(r.offer_id),
    reportTitle: str(r.report_title),
    propertyAddress: str(r.property_address),
    preparedFor: str(r.prepared_for),
    urlSignedPackage: str(r.url_signed_package),
    packageFilename: str(r.package_filename),
  };
}

/** true if OFFERS has this id. Throws Error on a query failure. */
export async function offerExists(sb: SupabaseClient, offerId: number): Promise<boolean> {
  const { data, error } = await sb.from("OFFERS").select("id").eq("id", offerId).maybeSingle();
  if (error) throw new Error(`Offer ${offerId} lookup failed: ${error.message}`);
  return !!data;
}

/** 409 PACKAGE_FILENAME_EXISTS – never names the bucket. */
function filenameExistsError(name: string): ReportError {
  return new ReportError(
    409,
    `A report named "${name}" already exists. Choose a different name.`,
    { packageFilename: name },
    ReportErrorCode.PACKAGE_FILENAME_EXISTS,
  );
}

/** Early (non-authoritative) check that a flat object name exists in the bucket. false on lookup failure. */
async function packageNameTaken(sb: SupabaseClient, bucket: string, name: string): Promise<boolean> {
  try {
    const { data, error } = await sb.storage.from(bucket).list("", { search: name, limit: 100 });
    if (error) {
      console.warn(`package name check for "${name}" failed (upload will still enforce it):`, error.message);
      return false;
    }
    return ((data as Row[]) ?? []).some((f) => f?.name === name);
  } catch (e) {
    console.warn(`package name check for "${name}" failed (upload will still enforce it):`, e);
    return false;
  }
}

/**
 * Validates the request BEFORE rendering and decides the storage name and title. Throws ReportError:
 *   404 package / template not found
 *   409 ccpid is not a package · package has no template (pass one) · id is not a template ·
 *       property has no team · template of another team (and not shared) ·
 *       package of another team / address / report / offer · PACKAGE_FILENAME_EXISTS
 *   422 the template is for a different report (no reportBlockName block)
 */
export async function resolveCcpPackage(
  sb: SupabaseClient, req: CcpPackageRequest, o: ResolveCcpPackageOptions,
): Promise<ResolvedCcpPackage> {
  // ---- Existing package (refresh): preloaded by the caller, else loaded here ----
  let existing: CcpPackage | null = null;
  if (req.ccpId != null) {
    existing = o.existing && o.existing.id === req.ccpId ? o.existing : await loadCcpPackage(sb, req.ccpId);
  }

  // ---- Template (explicit, else the package's own) ----
  const templateId = req.templateId ?? existing?.templateId ?? null;
  if (templateId == null) {
    throw new ReportError(
      409,
      `CCP package ${existing?.id} has no ${CCP_TEMPLATE_PARAM}; pass ${CCP_TEMPLATE_PARAM} to choose the template`,
    );
  }
  const t = await selectCcp(sb, templateId, CCP_TEMPLATE_COLUMNS);
  if (!t) throw new ReportError(404, `CCP template ${templateId} not found`);
  if (t.type !== CCPType.CCP_TYPE_TEMPLATE) {
    throw new ReportError(409, `CCP ${templateId} is of type "${t.type}", not "${CCPType.CCP_TYPE_TEMPLATE}"`);
  }
  const templateTeamId = Number(t.team_id);
  const template: CcpTemplate = {
    id: Number(t.id),
    name: String(t.name ?? ""),
    teamId: templateTeamId,
    shared: templateTeamId === SHARED_CCPTEMPLATE_TEAM_ID,
  };

  // ---- Team: the property's own team template, or a shared template ----
  if (o.teamId == null) {
    throw new ReportError(409, `The property has no team, so CCP template ${template.id} cannot be used`);
  }
  if (!template.shared && template.teamId !== o.teamId) {
    throw new ReportError(
      409,
      `CCP template ${template.id} ("${template.name}") belongs to team ${template.teamId}, ` +
        `but the property belongs to team ${o.teamId} (use one of that team's templates or a shared template)`,
    );
  }

  // ---- Report kind: the template must have this report's block ----
  const want = normName(o.reportBlockName);
  const { data: blocks, error: bErr } = await sb
    .from("CCP_CONTENT_BLOCKS")
    .select("id, name")
    .eq("ccp_id", template.id)
    .not("url_signed_background", "is", null);
  if (bErr) throw new Error(`CCP template ${template.id} blocks lookup failed: ${bErr.message}`);
  if (!want || !((blocks as Row[]) ?? []).some((b) => normName(b.name).includes(want))) {
    throw new ReportError(
      422,
      `CCP template ${template.id} ("${template.name}") is not a template for this report ` +
        `(it has no "${o.reportBlockName}" block)`,
    );
  }

  // ---- Refresh guards: same team (the property's), same property, same report + subject ----
  if (existing) {
    if (existing.teamId != null && existing.teamId !== o.teamId) {
      throw new ReportError(
        409,
        `CCP package ${existing.id} belongs to team ${existing.teamId}, but the property belongs to team ${o.teamId}`,
      );
    }
    if (existing.propertyAddress && normName(existing.propertyAddress) !== normName(o.propertyAddress)) {
      throw new ReportError(
        409,
        `CCP package ${existing.id} is for "${existing.propertyAddress}", not "${o.propertyAddress}"`,
      );
    }
    const storedType = existing.reportType != null && existing.reportType > 0 ? existing.reportType : null;
    if (storedType != null) {
      if (storedType !== o.reportType) {
        throw new ReportError(
          409,
          `CCP package ${existing.id} was produced by a different report (report_type ${storedType}, ` +
            `expected ${o.reportType})`,
        );
      }
    } else if (
      o.filenamePrefix && existing.packageFilename && !existing.packageFilename.startsWith(o.filenamePrefix)
    ) {
      // Legacy row without report_type: fall back to the file-name check
      throw new ReportError(
        409,
        `CCP package ${existing.id} ("${existing.packageFilename}") was not produced by this report for this ` +
          `subject (expected a file starting "${o.filenamePrefix}")`,
      );
    }
    if (o.offerId != null && existing.offerId != null && existing.offerId !== o.offerId) {
      throw new ReportError(
        409,
        `CCP package ${existing.id} is for offer ${existing.offerId}, not offer ${o.offerId}`,
      );
    }
    if (existing.templateId != null && existing.templateId !== template.id) {
      console.log(`CCP package ${existing.id}: template ${existing.templateId} → ${template.id}`);
    }
  }

  // ---- Storage name + title ----
  let storagePath: string;
  let filenameSource: FilenameSource;
  let reportTitle: string | null;
  let reportTitleSource: ReportTitleSource;
  if (existing) {
    storagePath = existing.packageFilename ?? o.defaultFilename;
    filenameSource = existing.packageFilename ? "inherited" : "default";
    reportTitle = existing.reportTitle;
    reportTitleSource = reportTitle ? "inherited" : "default";
    if (req.ignoredFilename != null) {
      console.log(
        `CCP package ${existing.id}: ${CCP_FILENAME_PARAM} "${req.ignoredFilename}" ignored on refresh; ` +
          `keeping "${storagePath}" and title ${reportTitle ? `"${reportTitle}"` : "(default)"}`,
      );
    }
  } else if (req.filename) {
    storagePath = req.filename;
    filenameSource = "request";
    reportTitle = req.title;
    reportTitleSource = reportTitle ? "request" : "default";
    if (await packageNameTaken(sb, o.bucket, storagePath)) throw filenameExistsError(storagePath);
  } else {
    storagePath = o.defaultFilename;
    filenameSource = "default";
    reportTitle = null;
    reportTitleSource = "default";
  }
  const customFilename = o.filenamePrefix
    ? !storagePath.startsWith(o.filenamePrefix)
    : filenameSource === "request";

  return {
    template, packageTeamId: o.teamId, existing, storagePath, filenameSource, customFilename,
    reportTitle, reportTitleSource,
  };
}

/** Insert (ccpId null) or update the package row. Returns the row id. Throws Error on failure. */
async function saveCcpRow(sb: SupabaseClient, ccpId: number | null, row: Record<string, unknown>): Promise<number> {
  if (ccpId == null) {
    const { data, error } = await sb.from("CCP").insert(row).select("id").single();
    if (error) throw new Error(error.message);
    return Number((data as Row).id);
  }
  const { data, error } = await sb
    .from("CCP")
    .update({ ...row, updated_at: new Date().toISOString() })
    .eq("id", ccpId)
    .eq("type", CCPType.CCP_TYPE_PACKAGE)
    .select("id")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error(`CCP package ${ccpId} no longer exists`);
  return ccpId;
}

/** Storage "already exists" (upload without upsert). */
function isAlreadyExists(err: unknown): boolean {
  const e = err as { statusCode?: string | number; status?: number; message?: string } | null;
  const code = String(e?.statusCode ?? e?.status ?? "");
  return code === "409" || /already exists|duplicate/i.test(e?.message ?? "");
}

/** Best-effort delete (frees a caller-chosen name after a failed create). Never throws. */
async function removeQuietly(sb: SupabaseClient, bucket: string, path: string): Promise<boolean> {
  try {
    const { error } = await sb.storage.from(bucket).remove([path]);
    if (error) {
      console.warn(`could not remove ${bucket}/${path}:`, error.message);
      return false;
    }
    return true;
  } catch (e) {
    console.warn(`could not remove ${bucket}/${path}:`, e);
    return false;
  }
}

/** Deletes the refreshed package's previous PDF if it had a DIFFERENT name (only from `bucket`). Never throws. */
async function removeSupersededPackage(
  sb: SupabaseClient, old: CcpPackage, bucket: string, newPath: string,
): Promise<string | null> {
  const ref: StorageRef | null =
    (old.urlSignedPackage ? parseStorageUrl(old.urlSignedPackage, bucket) : null) ??
    (old.packageFilename ? { bucket, path: old.packageFilename } : null);
  if (!ref) return null;
  if (ref.bucket !== bucket) {
    console.warn(`CCP package ${old.id}: previous PDF ${ref.bucket}/${ref.path} is outside "${bucket}"; left in place`);
    return null;
  }
  if (ref.path === newPath) return null;
  try {
    const { data, error } = await sb.storage.from(bucket).remove([ref.path]);
    if (error) {
      console.warn(`CCP package ${old.id}: could not delete previous PDF ${bucket}/${ref.path}:`, error.message);
      return null;
    }
    if (!data?.length) {
      console.log(`CCP package ${old.id}: previous PDF ${bucket}/${ref.path} was already gone`);
      return null;
    }
    return `${bucket}/${ref.path}`;
  } catch (e) {
    console.warn(`CCP package ${old.id}: delete of previous PDF ${bucket}/${ref.path} failed:`, e);
    return null;
  }
}

/**
 * Stores + signs the PDF at pkg.storagePath (NEW: never overwrites; REFRESH: overwrites in place),
 * inserts/updates the CCP package row (incl. report_type, report_title, offer_id; team = the property's).
 * Throws Error (before anything is stored) if o.reportType is not a report value.
 * Throws ReportError 409 PACKAGE_FILENAME_EXISTS if a caller-chosen name was taken meanwhile.
 * Throws ReportError(500) on upload/sign/save failure. A failed NEW package with a caller-chosen name has its
 * object removed (so the name can be retried); otherwise a save failure's detail includes signedUrl + storagePath.
 */
export async function publishCcpPackage(
  sb: SupabaseClient, pdf: Uint8Array, pkg: ResolvedCcpPackage, o: PublishCcpPackageOptions,
): Promise<PublishedCcpPackage> {
  // Programming error, not user input → plain Error (500). Checked first so no orphan PDF is stored.
  if (!isPackageReportType(o.reportType)) {
    throw new Error(
      `publishCcpPackage: reportType ${JSON.stringify(o.reportType)} is not a CCPReportType report value (> 0)`,
    );
  }

  const path = pkg.storagePath;
  const isRefresh = pkg.existing != null;
  const freeNameOnFailure = !isRefresh && pkg.filenameSource === "request";
  const ttl = o.signedUrlTtlSeconds ?? FIFTY_YEARS_SECONDS;

  // ---- Upload (refresh overwrites; new never does) ----
  const { error: upErr } = await sb.storage.from(o.bucket).upload(path, pdf, {
    contentType: "application/pdf",
    upsert: isRefresh,
    cacheControl: String(PACKAGE_CACHE_SECONDS),
  });
  if (upErr) {
    if (!isRefresh && isAlreadyExists(upErr)) {
      if (pkg.filenameSource === "request") throw filenameExistsError(path);
      throw new ReportError(500, "Upload failed: the generated file name already exists", { storagePath: path });
    }
    throw new ReportError(500, `Upload to bucket "${o.bucket}" failed`, { message: upErr.message, storagePath: path });
  }

  // ---- Sign ----
  const { data: signed, error: signErr } = await sb.storage.from(o.bucket).createSignedUrl(path, ttl);
  if (signErr || !signed?.signedUrl) {
    const removed = freeNameOnFailure ? await removeQuietly(sb, o.bucket, path) : false;
    throw new ReportError(500, "PDF stored, but creating a signed URL failed", {
      message: signErr?.message ?? "no signed URL returned",
      storagePath: path,
      ...(freeNameOnFailure ? { removed } : {}),
    });
  }
  const signedUrl = signed.signedUrl;
  const signedUrlExpiresAt = new Date(Date.now() + ttl * 1000).toISOString();

  // ---- CCP row ----
  const row: Record<string, unknown> = {
    name: pkg.template.name,
    type: CCPType.CCP_TYPE_PACKAGE,
    team_id: pkg.packageTeamId,
    package_templateid: pkg.template.id,
    report_type: o.reportType,
    report_title: pkg.reportTitle,          // refresh: the stored title (unchanged)
    property_address: o.propertyAddress,
    prepared_for: o.preparedFor,
    url_signed_package: signedUrl,
    package_filename: path,
    ...(o.offerId != null ? { offer_id: o.offerId } : {}),
  };

  let ccpId: number;
  try {
    ccpId = await saveCcpRow(sb, pkg.existing?.id ?? null, row);
  } catch (e) {
    const removed = freeNameOnFailure ? await removeQuietly(sb, o.bucket, path) : false;
    throw new ReportError(500, "PDF stored, but saving the CCP package record failed", {
      message: e instanceof Error ? e.message : String(e),
      ccpid: pkg.existing?.id ?? null,
      reportType: o.reportType,
      bucket: o.bucket,
      storagePath: path,
      ...(freeNameOnFailure ? { removed } : { signedUrl }),
    });
  }

  // Legacy rows with no stored name got a new name → remove their old object
  const replacedObject = pkg.existing ? await removeSupersededPackage(sb, pkg.existing, o.bucket, path) : null;

  return {
    ccpId,
    action: isRefresh ? "refreshed" : "created",
    reportType: o.reportType,
    bucket: o.bucket,
    storagePath: path,
    signedUrl,
    signedUrlExpiresAt,
    overwritten: isRefresh && pkg.filenameSource === "inherited",
    replacedObject,
  };
}