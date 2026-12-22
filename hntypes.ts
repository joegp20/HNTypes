export enum hnlicense_types {
  FREE_TRIAL_INDIVIDUAL = 1,
  PAID_INDIVIDUAL = 2,
  ENTERPRISE_ALLOCATION = 3
}

export enum FeeType {
  TRANSFER_TAX = 'transfer_tax',
  AGRICULTURAL_TRANSFER_TAX = 'agricultural_transfer_tax',
  RECORDATION_FEE = 'recordation_fee',
  LISTING_COMMISSION = 'listing_commission',
  BUYER_COMMISSION = 'buyer_commission',
  SETTLEMENT_FEE = 'settlement_fee',
  DEED_PREPARATION = 'deed_preparation',
  MORTGAGE_PAYOFF = 'mortgage_payoff',
  CAPITAL_GAINS_TAX = 'capital_gains_tax',
  COUNTY_RELEASE_RECORDING = 'county_release_recording',
  RELEASE_PREPARATION = 'release_preparation',
  WATER_ESCROW = 'water_escrow',
}

export enum CalculationType {
  FLAT_RATE = 'FLAT_RATE',
  LAND_THRESHOLD = 'LAND_THRESHOLD',
  PROGRESSIVE = 'PROGRESSIVE',
  DYNAMIC_FROM_OFFER = 'DYNAMIC_FROM_OFFER',
  FIXED = 'FIXED',
  CALCULATED = 'CALCULATED',
}

// Subtype enables different gov't levels to collect the same fee types
export enum FeeSubtype {
  COUNTY = 'county',
  STATE = 'state',
}

export enum TaxFilingStatus {
  SINGLE = 'single',
  MARRIED_JOINT = 'married_joint',
  MARRIED_SEPARATE = 'married_separate',
  HEAD_OF_HOUSEHOLD = 'head_of_household',
}

// Line item interface
export interface LineItem {
  fee_name: string;
  fee_type: FeeType | string; // Allow string for extensibility
  description: string;
  fee_subtype: FeeSubtype | null;
  buyer_amount: number;
  total_amount: number;
  seller_amount: number;
  calculation_type: CalculationType | string;
}

// Main net proceeds interface
export interface NetProceeds {
  state: string;
  county: string;
  land_value: number;
  line_items: LineItem[];
  sale_price: number;
  net_proceeds: number;
  calculated_at: string;
  land_area_sqft: number;
  tax_filing_status: TaxFilingStatus | string;
  total_buyer_costs: number;
  mortgage_remaining: number;
  total_seller_costs: number;
  adjusted_cost_basis: number;
  calculation_timestamp: string;
  buyer_agent_commission: number;
  buyer_agent_other_fees: number;
  calculation_successful: boolean;
  seller_pays_buyer_agent: boolean;
  buyer_agent_commission_amount: number;
  used_dynamic_buyer_agent_fees: boolean;
  agricultural_transfer_tax_applies: boolean;
}

// Offer version interface
export interface OfferVersion {
  id: number;
  offer_id: number | null;
  version: number;
  offer_amount: number;
  created_at: string | null;
  updated_at: string | null;
  down_payment: number | null;
  earnest_amount: number | null;
  finp_id: number | null;
  asking_price: number | null;
  goal_price: number | null;
  property_id: number | null;
  finp_name: string | null;
  offer_file_id: number | null;
  buyer_asks: Record<string, any> | null;
  llm_notes: Record<string, any> | null;
  net_proceeds: NetProceeds | null;
  earnest_days_to_deliver: number | null;
  contingency_count: number | null;
  non_contingency_count: number | null;
  escrow_agent: string | null;
  proposed_settlement_date: string | null;
  date_of_offer: string | null;
  seller_agent: string | null;
  buyer_agent: string | null;
  respond_by: string | null;
}

interface OfferScoringParams {
    id: number;
    created_at: string;
    property_id: number;
    cat_pr_weight: number;
    updated_at: string;
    cat_cc_weight: number;
    cat_cs_weight: number;
    cat_dc_weight: number;
    cat_dt_weight: number;
    cat_ba_weight: number;
    deal_strategy: number;
    user_selected_salesstrategy: boolean;
    min_offer_price: number;
    max_transaction_costs: number;
    min_downpayment: number;
    min_earnestmoney: number;
    max_emddaystodeliver: number;
    //max_buyerasks_costs: number;
    //max_buyerasks_time_delay: number;
    pref_settlement_begin_date: string;
    pref_settlement_end_date: string;
    //highpenalty_contingencies: string[];
    //min_probability_to_close: number;
    //max_probability_to_delay: number;
}

export interface OfferCharacterization {
  offer_version_id: number
  created_at: string
  updated_at: string
  dpma_pct: number | null
  ofra_pctask: number | null
  ofra_pctgoal: number | null
  finp_score: number | null
  cat_pr_score: number | null
  cat_cc_score: number | null
  earnest_pct: number | null
  offer_id: number | null
  property_id: number | null
  earnest_delivery_days_norm: number | null
  cat_cs_score: number | null
  cat_dc_score: number | null
  cat_dt_score: number | null
  cat_ba_score: number | null
  numstars: number | null
}

export interface RealtimeOfferScoringPayload {
  type: 'INSERT' | 'UPDATE' | 'DELETE';
  table: string;
  record: OfferCharacterization;
  schema: string;
  old_record: OfferCharacterization | null;
}

export interface PropertyDetails {
  // Property/property record identification
  id?: number | null;
  sale_window_id?: number | null;
  sourced_taxassessor_id?: number | null;
  created_at?: string;
  updated_at?: string;
  // Address and location fields
  address?: string;
  fullstreet?: string;
  fullstreet_primarysuffix?: string;
  city?: string;
  state?: string;
  county?: string;
  zipcode?: string;
  community?: string;
  parcel_number_raw?: string;
  latitude?: number;
  longitude?: number;
  plat_map?: string;
  picture_url?: string;
  // Property ownership/representation
  seller_id?: string;
  team_id?: string;
  owners_fullnames?: string; // ',' delimited string of owner full names from tax assessor data
  // Sales and net proceeds basis information
  asking_price?: number | null;
  goal_price?: number | null;
  mortgage_remaining?: number | null;
  adjusted_cost_basis?: number | null;
  tax_filing_status?: string;
  // Property characteristics
  year_built?: string;
  bedrooms_count?: number;
  bath_count?: number;
  bath_partial_count?: number;
  area_building?: number;
  assessland_area?: number;
  tax_year_assessed?: string;
  tax_assessed_value_total?: number;
  tax_market_value_total?: number;
  assessland_value?: number;
  agxfertax_applies?: boolean;
  listed?: boolean;
  listing_agreement_end_date?: string | null;
  listing_agreement_url?: string | null;
  seller_context?: string | null;
  agent_notes?: string | null;
  actual_settlement_date?: string | null;
}

export interface CotalityFoundAddress {
  address_label: string;
  address_fullstreet: string;
  address_city: string;
  address_state: string;
  address_county: string;
  address_zipcode: string;
}

export interface FindUnregisteredPropertyInfo {
  matchedProperty: PropertyDetails;
  url: string | null;
  cotalityFoundAddress?: CotalityFoundAddress | null;
  teamMembershipConflict?: {
    team_id: number;
    team_name: string;
    team_admin_id: number;
    team_admin_name: string;
  };
}

export enum StatusCodes { PROPERTY_EXISTS_IN_HN = 1, PROPERTY_NOT_IN_HN_FOUND_INFO = 2, PROPERTY_NOT_IN_HN_INFO_NOT_FOUND = 3, PROPERTY_EXISTS_IN_HN_OTHER_TEAM = 4, PROPERTY_EXISTS_IN_HN_UNAFFILIATED = 5}

export interface FindUnregisteredPropertyResponse {
  result: StatusCodes;
  data: FindUnregisteredPropertyInfo;
  cotalityAvailable?: boolean;
}

// Line item interface
export interface RecordOfInspection {
  id: number;
  property_id: number;
  created_at?: string;
  updated_at?: string;
  inspection_file_id: string;
  llm_notes: Record<string, any> | null;
}

export enum HNDocumentType {
  HOME_INSPECTION = 1,
  WOOD_DESTROYING_ORGANISM_INSPECTION = 2,
  ROOF_INSPECTION = 3,
  SEWER_INSPECTION = 4,
  WELL_INSPECTION = 5,
  SEPTIC_INSPECTION = 6,
  POOL_INSPECTION = 7,
  AIR_QUALITY_INSPECTION = 8,
  CHIMNEY_INSPECTION = 9,
  OTHER_INSPECTION = 10,
  OFFER = 11,
  LISTING_AGREEMENT = 12,
  UNKNOWN_DOCUMENT = 13
}

export interface RealtimeInspectionPayload {
  type: 'INSERT' | 'UPDATE' | 'DELETE';
  table: string;
  record: RecordOfInspection;
  schema: string;
  old_record: RecordOfInspection | null;
}

// All fields except address_label are upper case.  address_label is title case (initial caps)
export interface PropertyAddress {
  address_fullstreet: string;
  address_city: string;
  address_county: string;  
  address_state: string;
  address_zipcode: string;
  address_label: string
}

// pg_trgm extension based similarity() search for HN PROPERTY_FOR_SALE - return 
export interface PropertyExistsResponse {
  exists: boolean;
  propertyId: number | null;
  message: string;
  searchedAddress?: PropertyAddress;
}

export interface AgentInfo {
    id?:            number | null;
    agent_name?:    string | null;
    firm_name?:     string | null;
    contact_phone?: string | null;
    contact_email?: string | null;
    website?:       string | null;
    hn_licensetype?: number | null;
    hn_licenseexpires?: string | null;
}

/**
 * ============================================================================
 * Type Definitions: USSTATES
 * ============================================================================
 *
 * Shared types for the USSTATES domain. Place this file in a shared types
 * library (e.g., supabase/functions/_shared/types/) so it can be reused by
 * multiple edge functions and/or client applications.
 * ============================================================================
 */

/**
 * Represents a single US state row as returned by the get_usstates function.
 */
export interface USState {
  state: string;
  state_postal_abbr: string;
}

/**
 * Successful response shape returned by the get_usstates edge function.
 */
export interface GetUSStatesResponse {
  success: true;
  count: number;
  usstates: USState[];
}

/**
 * Error response shape returned by the get_usstates edge function.
 */
export interface GetUSStatesErrorResponse {
  error: string;
}

/**
 * The results returned from get_offeranalysis()
 */

export interface FindingItem {
  finding_number: string;
  Finding: string;
  Location: string;
  Risk: 'High' | 'Medium' | 'Low';
  Explanation: string;
  Recommendation: string;
}

export interface SummaryItem {
  finding_number: string;
  Title: string;
  Action: string;
  Risk: 'High' | 'Medium' | 'Low';
}

export interface OfferAnalysis {
  findings_summary: SummaryItem[];
  findings_details: FindingItem[];
}


/**
 * Response returned by the get_offeranalysis edge function.
 *
 *  status === "ready"
 *
 *  status === "processing"
 *    – No analysis yet. A background task has been scheduled.
 *    – `analysis`, `cached`, `persisted` are all omitted.
 *    – Caller should either poll again later, or wait for the realtime
 *      OFFERS-row-updated event and re-read the offer.
 *    – HTTP status will be 202 on this path.
 */
export interface OfferAnalysisResponse {
  offer_id: number;
  status: "ready" | "processing" | "absent";
  analysis?: OfferAnalysis;
}

/**
 * Customer Communications Package (CCP) related types
 */
export enum CCPType {
  CCP_TYPE_TEMPLATE = 'template',
  CCP_TYPE_PACKAGE = 'package',
}

export enum CCPReportType {
  CCP_TYPE_TEMPLATE_NONREPORT = 0,
  CCP_TYPE_OFFERS_COMPARISON = 1,
  CCP_TYPE_OFFER_ANALYSIS = 2,
}

export enum ContentBlockType {
  CONTENT_BLOCK_TYPE_DYNAMIC = 'dynamic',
  CONTENT_BLOCK_TYPE_STATIC = 'static',
}

export enum TagType {
  TAG_TYPE_TEXT = 'text',
  TAG_TYPE_PICTURE = 'picture',
}

export interface TextTag {
  name: string;
  type: TagType.TAG_TYPE_TEXT;
  value: string;
}

/**
 * Estimate of how long a CCP package assembly job will take, returned by the
 * ccp_create_update edge function when (and only when) a package assembly job
 * was successfully created and submitted.
 *
 * This is currently a rough computation: a fixed per-block time budget for
 * static blocks and a larger fixed budget for dynamic blocks. In the future
 * this is expected to become a heuristic based on historical package
 * composition vs. actual time-to-complete.
 *
 * NOTE: `estimatedTimeToAssemble` is expressed in WHOLE SECONDS.
 */
export interface AssemblyEstimate {
  /** Number of static content blocks counted toward the estimate. */
  staticBlocksToBuild: number;
  /** Number of dynamic content blocks counted toward the estimate. */
  dynamicBlocksToBuild: number;
  /** Total estimated assembly time, in seconds. */
  estimatedTimeToAssemble: number;
}
/**
 * Response returned by the ccp_create_update edge function.
 *
 * `assembly` and `assembly_estimate` are only populated when the CCP is a
 * 'package' AND the downstream assembly job was successfully created. For
 * templates, or when assembly could not be kicked off, both are null.
 */
export interface CCPCreateUpdateResponse {
  success: true;
  action: 'created' | 'updated';
  populate_summary: Record<string, unknown> | null;
  assembly: Record<string, unknown> | null;
  assembly_estimate: AssemblyEstimate | null;
  ccp: CCP;
}

export interface PictureTag {
    name: string;
    type: TagType.TAG_TYPE_PICTURE;
    urlImage: string;
    captionStats: string;
  }

export type Tag = TextTag | PictureTag;

export interface ContentBlock {
  number: number;
  name: string;
  url_signed_background: string | null;
  url_signed_base?: string;
  type: ContentBlockType;
  tag_limit: number;
  tags: Tag[];
}

/**
 * A row of the CCP table (Customer Communications Package).
 *
 * One table holds two kinds of rows (see CCPType):
 *   'template' – a team's report design (artwork lives in CCP_CONTENT_BLOCKS).
 *                property_address, prepared_for, url_signed_package, package_filename, package_templateid,
 *                offer_id and report_title are NULL.
 *   'package'  – one generated report (written by the report Edge Functions via realestate §8).
 *                name and team_id are copied from the template used; package_templateid points to it.
 *
 * bigint columns arrive as numbers from supabase-js (ids are far below 2^53).
 * Timestamps arrive as ISO 8601 strings.
 */
export interface CCP {
  id: number;
  /** Template: its display name. Package: the name of the template it was generated from. */
  name: string;
  type: CCPType;
  team_id: number;
  /** Package: one-line address, e.g. "10904 GAINSBOROUGH RD, POTOMAC, MD 20854". Template: null. */
  property_address: string | null;
  /** Package: the cover's "Prepared For" text. Template: null. */
  prepared_for: string | null;
  /** Package: CCP.id of the template used (null if that template was deleted). Template: null. */
  package_templateid: number | null;
  /** Package: 1 offers comparison, 2 offer analysis (every package has a value > 0).
   *  Template: UI grouping only (branded templates may be 0; shared templates 20/21 are 1/2). The server
   *  identifies a template's report by its cover-block name, not by this value. */
  report_type: CCPReportType;
  /** Package (Offer Contract Analysis only): the offer the report was created for, pinned at create.
   *  No foreign key: the offer may since have been deleted (a refresh then returns REPORT_OFFER_UNAVAILABLE).
   *  Otherwise null. */
  offer_id: number | null;
  /** Package: custom report title, from the caller's packageFilename text at create (printable ASCII,
   *  ≤ 120 chars). Printed on the cover, header band, PDF title and team email. null = the report's
   *  default title. Template: null. */
  report_title: string | null;
  /** Package: long-lived (50-year) signed URL of the stored PDF. Template: null. */
  url_signed_package: string | null;
  /** Package: storage object name in the finished-packages bucket. Template: null. */
  package_filename: string | null;
  created_at: string;
  updated_at: string;
  /** Only present when selected via a join (e.g. select("*, content_blocks:CCP_CONTENT_BLOCKS(*)")). Packages have none. */
  content_blocks?: ContentBlock[];
}

/**
 * Document processing order provided by watchfordocs after incoming document analysis.
 * This enum value is added to the filename for .pdf or .jpg files to indicate which
 * file or files are to be sent to the LLM for processing. filename_2.pdf for example.
 * .txt processing (TXT) has been depricated, no longer used.
 */
export enum DocumentProcessingOrder {
  DOCUMENT_PROCESSON_TXT = 1,
  DOCUMENT_PROCESSON_PDF = 2,
  DOCUMENT_PROCESSON_JPEG = 3
}