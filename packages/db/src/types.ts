// Kysely table types. Keep in sync with migrations/*.sql.
import type { ColumnType, Generated, Insertable, Selectable, Updateable } from "kysely";

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type Json<T = unknown> = ColumnType<T, T | string | undefined, T | string>;
/** bigint columns come back from pg as strings; we parse to number at the edges (kobo fits in 2^53). */
type Kobo = ColumnType<string, number | bigint | string, number | bigint | string>;

export type MemberRole = "owner" | "admin" | "team_member";
export type ProfileStatus = "draft" | "approved" | "superseded";
export type CardSource = "form" | "document" | "interview";
export type CardVisibility = "public" | "internal";
export type DraftStatus = "draft" | "approved" | "rejected";
export type RuleSource = "default" | "suggested";
export type LeadStage = "new" | "qualified" | "won" | "lost";
export type ConversationStatus = "agent" | "paused_for_human" | "closed";
export type MsgDirection = "inbound" | "outbound";
export type MsgSender = "agent" | "human" | "customer";
export type OrderStatus = "pending_payment" | "paid" | "fulfilled" | "cancelled";
export type ScanStatus = "pending" | "clean" | "infected" | "skipped";
/** What an approved MCP tool is for: a general lookup, making a checkout link on the business's own site, or checking a payment. */
export type McpToolPurpose = "lookup" | "checkout" | "payment_status";
export type ExtractionStatus = "pending" | "processing" | "done" | "failed" | "unsupported";

/** What the worker found in one document (documents.extraction). Quotes are verified against the text. */
export interface DocumentExtraction {
  kind: "document" | "chat";
  situations: { key: string; rule: string; evidence: string; internal: boolean }[];
  other_rules: { title: string; rule: string; evidence: string; internal: boolean }[];
  faqs: { q: string; a: string }[];
  tone: {
    summary: string;
    formality: string;
    languages: string[];
    emoji: string;
    greetings: string[];
    phrases: string[];
  } | null;
  stats: { chunks: number; dropped_unverified: number; redactions: number; model_calls: number; truncated: boolean };
}

export interface UserTable {
  id: string;
  name: string;
  email: string;
  emailVerified: Generated<boolean>;
  image: string | null;
  createdAt: Generated<Timestamp>;
  updatedAt: Generated<Timestamp>;
}

export interface SessionTable {
  id: string;
  expiresAt: Timestamp;
  token: string;
  createdAt: Generated<Timestamp>;
  updatedAt: Generated<Timestamp>;
  ipAddress: string | null;
  userAgent: string | null;
  userId: string;
}

export interface BusinessesTable {
  id: Generated<string>;
  name: string;
  category: string | null;
  locations: Generated<string[]>;
  hours: Json<Record<string, string>>;
  where_when: string | null;
  about: string | null;
  vision: string | null;
  mission: string | null;
  identity: Json<Record<string, unknown>>;
  data_key_encrypted: Buffer | null;
  onboarding_completed_at: Timestamp | null;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}

export interface MembershipsTable {
  business_id: string;
  user_id: string;
  role: MemberRole;
  created_at: Generated<Timestamp>;
}

export interface ProductsTable {
  id: Generated<string>;
  business_id: string;
  name: string;
  variant: string | null;
  price_kobo: Kobo;
  in_stock: Generated<boolean>;
  stock_qty: number | null;
  description: string | null;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}

export interface ProductImagesTable {
  id: Generated<string>;
  business_id: string;
  product_id: string;
  storage_path: string;
  mime_type: "image/jpeg" | "image/png";
  size_bytes: number;
  position: Generated<number>;
  uploaded_by: string | null;
  wa_media_id: string | null;
  wa_media_phone_number_id: string | null;
  wa_media_uploaded_at: Timestamp | null;
  created_at: Generated<Timestamp>;
}

export interface DeliveryZonesTable {
  id: Generated<string>;
  business_id: string;
  zone: string;
  fee_kobo: Kobo;
  eta: string | null;
}

export interface BusinessLimitsTable {
  business_id: string;
  max_discount_pct: ColumnType<string, number | string | undefined, number | string>;
  approval_threshold_kobo: ColumnType<string, number | string | undefined, number | string>;
  refund_window_days: Generated<number>;
  updated_at: Generated<Timestamp>;
}

export interface BankDetailsTable {
  business_id: string;
  account_name: string;
  bank: string;
  account_number: string;
  updated_at: Generated<Timestamp>;
}

export interface DocumentsTable {
  id: Generated<string>;
  business_id: string;
  storage_path: string;
  original_name: string;
  type: string;
  mime_type: string;
  size_bytes: number;
  uploaded_by: string | null;
  scan_status: Generated<ScanStatus>;
  extracted_at: Timestamp | null;
  extraction_error: string | null;
  extraction_status: Generated<ExtractionStatus>;
  extraction: Json<DocumentExtraction> | null;
  text_chars: number | null;
  created_at: Generated<Timestamp>;
}

export interface ProfileVersionsTable {
  id: Generated<string>;
  business_id: string;
  version: number;
  status: Generated<ProfileStatus>;
  tone_summary: string | null;
  tone_profile: Json | null;
  faqs: Json<Array<{ q: string; a: string }>>;
  coverage: Json<Record<string, { status: "covered" | "partial" | "skipped" | "missing"; reason: string }>>;
  approved_by: string | null;
  approved_at: Timestamp | null;
  skipped_situations: Generated<string[]>;
  created_at: Generated<Timestamp>;
}

export interface SituationsTable {
  key: string;
  situation: string;
  scenario_question: string;
  capture: string;
  default_escalate: string;
  is_supporting: boolean;
  sort_order: number;
}

export interface ProtocolCardsTable {
  id: Generated<string>;
  business_id: string;
  profile_version_id: string;
  situation_key: string | null;
  title: string;
  owner_words: string;
  rule_summary: string;
  /** owner_words the rule_summary was translated from; null/different = not translated yet. */
  rule_from: Generated<string | null>;
  /** What the AI found unclear in the owner's answer, shown beside the rule. */
  rule_note: Generated<string | null>;
  source: CardSource;
  source_ref: string | null;
  evidence: string | null;
  visibility: Generated<CardVisibility>;
  status: Generated<DraftStatus>;
  embedding: string | null; // pgvector text form '[0.1,0.2,...]'
  embedding_model: string | null;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}

export interface EscalationRulesTable {
  id: Generated<string>;
  business_id: string;
  key: string;
  description: string;
  trigger_type: string;
  enabled: Generated<boolean>;
  source: Generated<RuleSource>;
  status: Generated<DraftStatus>;
  escalation_contact: string | null;
  created_at: Generated<Timestamp>;
}

export interface InterviewSessionsTable {
  id: Generated<string>;
  business_id: string;
  profile_version_id: string | null;
  status: Generated<string>;
  queue: Generated<string[]>;
  current_situation: string | null;
  followups_used: Generated<number>;
  skipped: Generated<string[]>;
  last_error: string | null;
  created_by: string | null;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}

export interface InterviewMessagesTable {
  id: Generated<string>;
  business_id: string;
  session_id: string;
  role: "interviewer" | "owner";
  situation_key: string | null;
  text: string;
  created_at: Generated<Timestamp>;
}

export interface CustomersTable {
  id: Generated<string>;
  business_id: string;
  channel: string;
  channel_user_id: string;
  name: string | null;
  lead_stage: Generated<LeadStage>;
  created_at: Generated<Timestamp>;
}

export interface ConversationsTable {
  id: Generated<string>;
  business_id: string;
  customer_id: string;
  channel: string;
  channel_account_id: string | null;
  status: Generated<ConversationStatus>;
  assigned_to: string | null;
  summary: string | null;
  /** The newest message the rolling summary covers. */
  summary_through_message_id: string | null;
  /** Case facts (see CaseFacts in the worker): address, area, last quote, notes. */
  facts: Json<Record<string, unknown>>;
  escalation_reason: string | null;
  last_message_at: Generated<Timestamp>;
  created_at: Generated<Timestamp>;
  paused_at: Timestamp | null;
  handoff_notified_at: Timestamp | null;
  /** The customer's latest message: WhatsApp allows free-form replies for 24 h after it. */
  last_inbound_at: Timestamp | null;
  /** Why the AI is off: the agent escalated, or a person took over. */
  paused_by: "escalation" | "person" | null;
  /** When the "no reply for 12 hours" reminder went out for this pause. */
  handback_reminded_at: Timestamp | null;
  /** When the 12-hour check judged the chat clearly ended. */
  handback_ended_at: Timestamp | null;
}

export type ChannelProvider = "whatsapp_cloud";
export type ChannelAccountMode = "api_only" | "coexistence" | "test";

export interface ChannelAccountsTable {
  id: Generated<string>;
  business_id: string;
  provider: Generated<ChannelProvider>;
  external_id: string;
  waba_id: string | null;
  display_number: string | null;
  label: string | null;
  mode: Generated<ChannelAccountMode>;
  status: Generated<"active" | "disabled" | "disconnected">;
  /** Business token from Embedded Signup (sealed). Null: sends with WHATSAPP_ACCESS_TOKEN. */
  access_token_encrypted: Buffer | null;
  connected_via: Generated<"manual" | "embedded_signup">;
  verified_name: string | null;
  last_error: string | null;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}

export interface McpConnectionsTable {
  id: Generated<string>;
  business_id: string;
  name: string;
  url: string;
  auth_token_encrypted: Buffer | null;
  status: Generated<"active" | "disabled">;
  server_name: string | null;
  server_instructions: string | null;
  last_checked_at: Timestamp | null;
  last_error: string | null;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}

export interface McpToolsTable {
  id: Generated<string>;
  business_id: string;
  connection_id: string;
  name: string;
  title: string | null;
  description: Generated<string>;
  input_schema: Json<Record<string, unknown>>;
  read_only: Generated<boolean>;
  definition_hash: string;
  enabled: Generated<boolean>;
  approved_hash: string | null;
  purpose: Generated<McpToolPurpose>;
  updated_at: Generated<Timestamp>;
}

export interface ToolCallsTable {
  id: Generated<string>;
  business_id: string;
  conversation_id: string | null;
  connection_id: string | null;
  tool_name: string;
  arguments: Json<Record<string, unknown>>;
  ok: boolean;
  result_preview: string | null;
  duration_ms: number;
  created_at: Generated<Timestamp>;
}

export interface MessagesTable {
  id: Generated<string>;
  business_id: string;
  conversation_id: string;
  direction: MsgDirection;
  sender: MsgSender;
  sender_user_id: string | null;
  text: string | null;
  media_ref: string | null;
  channel_message_id: string | null;
  /** Delivery of an outbound WhatsApp message; null when not tracked. */
  status: MessageStatus | null;
  /** Why sending failed, in words a teammate can act on. */
  error: string | null;
  updated_at: Timestamp | null;
  created_at: Generated<Timestamp>;
}

export type MessageStatus = "pending" | "sent" | "delivered" | "read" | "failed";

export type PushLevel = "handoffs" | "mine" | "all";

export interface PushSubscriptionsTable {
  id: Generated<string>;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  level: Generated<PushLevel>;
  user_agent: string | null;
  created_at: Generated<Timestamp>;
  last_success_at: Timestamp | null;
  failures: Generated<number>;
}

export interface ConversationReadsTable {
  user_id: string;
  conversation_id: string;
  business_id: string;
  last_read_at: Generated<Timestamp>;
}

export interface OrderItem {
  product_id: string;
  name: string;
  variant: string | null;
  /** The size/colour/etc. the customer picked, when the product has options. */
  option?: string | null;
  qty: number;
  unit_price_kobo: number;
}

export interface OrdersTable {
  id: Generated<string>;
  business_id: string;
  conversation_id: string | null;
  items: Json<OrderItem[]>;
  delivery_zone: string | null;
  delivery_fee_kobo: ColumnType<string, number | string | undefined, number | string>;
  total_kobo: Kobo;
  /** The business's own checkout link that was sent (null when a teammate took over at the payment step). */
  payment_link: string | null;
  status: Generated<OrderStatus>;
  customer_details: Json<Record<string, unknown>>;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}

export interface SandboxLinksTable {
  id: Generated<string>;
  business_id: string;
  token_hash: string;
  label: string | null;
  revoked_at: Timestamp | null;
  created_at: Generated<Timestamp>;
}

export interface UsageEventsTable {
  id: Generated<string>;
  business_id: string;
  kind: "message" | "model_call";
  channel: string | null;
  direction: MsgDirection | null;
  sender: MsgSender | null;
  conversation_id: string | null;
  profile: string | null;
  provider: string | null;
  model: string | null;
  used_fallback: boolean | null;
  latency_ms: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  error: string | null;
  created_at: Generated<Timestamp>;
}

export interface LlmDailyUsageTable {
  provider: string;
  day: ColumnType<string, string, string>;
  requests: Generated<number>;
  rate_limited: Generated<number>;
}

export interface AuditLogTable {
  id: Generated<string>;
  business_id: string;
  actor: string | null;
  action: string;
  object: string;
  object_id: string | null;
  before: Json | null;
  after: Json | null;
  created_at: Generated<Timestamp>;
}

export interface DB {
  user: UserTable;
  session: SessionTable;
  businesses: BusinessesTable;
  memberships: MembershipsTable;
  products: ProductsTable;
  product_images: ProductImagesTable;
  delivery_zones: DeliveryZonesTable;
  business_limits: BusinessLimitsTable;
  bank_details: BankDetailsTable;
  documents: DocumentsTable;
  profile_versions: ProfileVersionsTable;
  situations: SituationsTable;
  protocol_cards: ProtocolCardsTable;
  escalation_rules: EscalationRulesTable;
  interview_sessions: InterviewSessionsTable;
  interview_messages: InterviewMessagesTable;
  customers: CustomersTable;
  channel_accounts: ChannelAccountsTable;
  mcp_connections: McpConnectionsTable;
  mcp_tools: McpToolsTable;
  tool_calls: ToolCallsTable;
  conversations: ConversationsTable;
  messages: MessagesTable;
  conversation_reads: ConversationReadsTable;
  push_subscriptions: PushSubscriptionsTable;
  orders: OrdersTable;
  sandbox_links: SandboxLinksTable;
  usage_events: UsageEventsTable;
  llm_daily_usage: LlmDailyUsageTable;
  audit_log: AuditLogTable;
}

export type Business = Selectable<BusinessesTable>;
export type Product = Selectable<ProductsTable>;
export type NewProduct = Insertable<ProductsTable>;
export type ProductUpdate = Updateable<ProductsTable>;
export type Conversation = Selectable<ConversationsTable>;
export type Message = Selectable<MessagesTable>;
export type ChannelAccount = Selectable<ChannelAccountsTable>;
export type McpConnection = Selectable<McpConnectionsTable>;
export type McpTool = Selectable<McpToolsTable>;
