// Types shared by the server code of every app (lib/, server.js, demo.js and the tests). They are
// global names, so JSDoc comments can use them without an import. Only used by the type check
// (npm run typecheck): nothing here is compiled or shipped.

/** Any value that survives JSON.stringify / JSON.parse unchanged. */
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** A plain object read from JSON (a request body, a saved row, a JSON schema). */
type JsonObject = { [key: string]: unknown };

/** An Express request, response and next function. */
type ApiRequest = import('express').Request;
type ApiResponse = import('express').Response;
type ApiNext = import('express').NextFunction;

/** An error the shared error handler turns into a tidy JSON reply (lib/claude.js errorHandler). */
interface HttpError extends Error {
  /** HTTP status to answer with (400-599); anything else answers 500. */
  status?: number;
  /** A short machine-readable reason, e.g. "ai_paused". */
  code?: string;
  /** True for a message written for the visitor (e.g. "wrong password"), answered as it is. */
  expose?: boolean;
  /** Set by express.json() when the request body is not valid JSON ("entity.parse.failed"). */
  type?: string;
  /** The Anthropic API's own error body, when the error came from the API. */
  error?: { error?: { message?: string } };
}

// ---------- Claude (Anthropic Messages API) ----------

/** One message sent to Claude, exactly as the SDK takes it. */
type ClaudeMessageParam = import('@anthropic-ai/sdk').Anthropic.MessageParam;
/** One content block inside a message sent to Claude. */
type ClaudeContentBlockParam = import('@anthropic-ai/sdk').Anthropic.ContentBlockParam;
/** A tool Claude may call (name, description, input_schema). */
type ClaudeTool = import('@anthropic-ai/sdk').Anthropic.Tool;
/** The body of a messages.create() call (never streamed in these apps). */
type ClaudeRequest = import('@anthropic-ai/sdk').Anthropic.MessageCreateParamsNonStreaming;

/** A text block in Claude's reply. */
interface ClaudeTextBlock {
  type: 'text';
  text: string;
}
/** A tool call in Claude's reply. `input` follows the tool's input_schema. */
interface ClaudeToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: unknown;
}
/**
 * A content block in Claude's reply: the SDK's own blocks, or the plain text / tool call blocks the
 * sample mode (and the test mock) answer with.
 */
type ClaudeReplyBlock = import('@anthropic-ai/sdk').Anthropic.ContentBlock | ClaudeTextBlock | ClaudeToolUseBlock;

/** Claude's reply to messages.create(), as far as these apps read it. */
interface ClaudeReply {
  id: string;
  type: 'message';
  role: 'assistant';
  model: string;
  content: ClaudeReplyBlock[];
  stop_reason: string | null;
  stop_sequence: string | null;
  usage: { input_tokens: number; output_tokens: number };
  /** True when sample mode wrote the reply (no API key set). */
  _sample?: boolean;
}

/** What getClient() hands back: the real SDK client, or sample mode's stand-in. */
interface ClaudeClient {
  messages: { create(body: ClaudeRequest): Promise<ClaudeReply> };
}

/** A JSON schema for a structured answer (an object at the top). */
type JsonSchema = { [key: string]: unknown };

/** A tool definition used with structured(): its input_schema is the JSON shape Claude returns. */
interface StructuredTool {
  name: string;
  description?: string;
  input_schema: JsonSchema;
}

/**
 * What an app's sample mode (demo.js) answers for one request, turned into a reply by lib/claude.js:
 * a JSON value for structured answers, a tool call (with optional text before it), or plain text.
 */
type SampleOutput =
  | { json: unknown }
  | { tool: { name: string; input?: unknown }; text?: string }
  | { text?: string }
  | string
  | null
  | undefined;

/** An app's sample mode: answers a Claude request with a pre-written result. */
interface SampleResponder {
  respond(body: ClaudeRequest): SampleOutput | Promise<SampleOutput>;
}

// ---------- Saved data (lib/store.js and lib/db.js) ----------

/** A database connection inside a transaction (lib/db.js tx()). */
type DbClient = import('pg').PoolClient;

/** The item type of a list in a store's data, e.g. Booking for `bookings: Booking[]`. */
type StoreItemOf<L> = L extends Array<infer T> ? T : never;
/** The names of a store's lists (the keys whose defaults are arrays). */
type StoreListName<D> = { [K in keyof D]: D[K] extends unknown[] ? K : never }[keyof D] & string;

/** Options for createStore(): see the comment above createStore in lib/store.js. */
interface StoreOptions<D> {
  /** Plain objects saved one key per row (e.g. replies keyed by review id). */
  maps?: (keyof D & string)[];
  /** Keyed collections read and written one item at a time, not loaded with each request. */
  lazy?: string[];
  /** Lists that start fresh every day (built-in samples stay). */
  daily?: StoreListName<D>[];
  /** Collections a signed-in member keeps in their own workspace (true = every non-lazy one). */
  perAccount?: (keyof D & string)[] | true;
}

/** One saved row to add, update or delete when a request finishes (lib/store.js). */
interface RowChange {
  /** The row's key (aip_items.app): the store name, or "<store>:user:<id>" for a member's workspace. */
  key: string;
  coll: string;
  id: string;
  data?: string;
  order?: number;
  seq?: number;
}

/** One app's saved data, loaded for each request (createStore() in lib/store.js). */
interface Store<D> {
  name: string;
  load(ctx: StoreRequestContext): Promise<void>;
  commit(s: LoadedStore, c: DbClient): Promise<void>;
  /** This request's data. Read and change it like a normal object; changes are saved at the end. */
  readonly data: D;
  /** Kept for the old API: saving happens automatically at the end of the request. */
  save(): void;
  /** Add to the front of a list and keep only the newest `limit` items. */
  push<K extends StoreListName<D>>(listName: K, item: StoreItemOf<D[K]>, limit?: number): StoreItemOf<D[K]>;
  /** Lazy collections: read one item now (null when there is none). */
  getItem(coll: string, id: string | number): Promise<unknown>;
  /** Lazy collections: save (or replace) one item when the request finishes. */
  putItem(coll: string, id: string | number, value: unknown): void;
  /** Lazy collections: delete one item when the request finishes. */
  deleteItem(coll: string, id: string | number): void;
  /** True when this request works in a signed-in member's own workspace. */
  readonly inWorkspace: boolean;
  /** Read one list item from a given workspace (null = the shared data), whoever is asking. */
  getFrom(workspace: string | null, coll: string, id: string | number): Promise<unknown>;
  /** Update one existing list item in a given workspace when the request finishes. */
  updateIn(workspace: string | null, coll: string, id: string | number, value: unknown): void;
}

/** What the request context keeps for one loaded store. */
interface LoadedStore {
  store: { commit(s: LoadedStore, c: DbClient): Promise<void> };
  data: { [coll: string]: unknown };
  /** The row key each collection was loaded from (shared data or the member's workspace). */
  keys: { [coll: string]: string };
  /** The saved JSON of every row as loaded, by collection then id, to see what changed. */
  snap: { [coll: string]: Map<string, string> };
  /** Items push()ed in this request ("coll\0id"). */
  pushed: Set<string>;
  /** The smallest size limit push() was given for each list in this request. */
  limits: { [coll: string]: number };
  /** Lazy-collection writes to run when the request finishes. */
  lazyOps: ((c: DbClient) => Promise<unknown>)[];
}

/** A chat or call session held in this request, saved to aip_sessions at the end. */
interface HeldSession {
  app: string;
  id: string;
  obj: unknown;
  /** The JSON as loaded (null for a session set in this request), to skip unchanged saves. */
  json: string | null;
  ttlMs: number | null;
}

/** The data held for one request (or one background job). */
interface StoreRequestContext {
  /** The signed-in member's user id when the request works in their own workspace, else null. */
  workspace: string | null;
  stores: Map<string, LoadedStore>;
  sessions: Map<string, HeldSession>;
  sessionDeletes: Map<string, { app: string; id: string }>;
}

/** Chat or call sessions for one app (createSessions() in lib/store.js); S is one session's shape. */
interface Sessions<S> {
  get(id: string | null | undefined): Promise<S | null>;
  set(id: string, obj: S): S;
  delete(id: string | null | undefined): void;
  /** Removes and returns sessions idle for longer than `ms`. */
  takeIdle(ms: number, limit?: number): Promise<S[]>;
}

// ---------- Accounts (lib/accounts.js) ----------

/**
 * Who is signed in, as the server sees it. `role` is "owner" for an email listed in OWNER_EMAILS
 * (or ADMIN_EMAILS), "demo" for the shared demo account and "member" for everyone else.
 * `workspace` is the user id a member's own work is saved under, or null for the shared demo data.
 */
interface Account {
  id: string;
  email: string;
  name: string;
  role: 'member' | 'owner' | 'demo';
  workspace: string | null;
  createdAt: string;
}

/** A row of aip_users. */
interface UserRow {
  id: string;
  app: string;
  email: string;
  name: string;
  password_hash: string;
  role: 'member' | 'demo';
  created_at: Date;
}

/** Who may use an owner-only view: the owner (or ADMIN_KEY), a member for their own workspace, or the demo (look only). */
type OwnerAccess = 'owner' | 'member' | 'demo';

declare namespace Express {
  interface Request {
    /** The signed-in account (lib/account-routes.js accountMiddleware), or null when signed out. */
    account?: Account | null;
    /** Set by requireOwner (lib/owner-access.js) for owner-only routes. */
    ownerAccess?: OwnerAccess;
  }
}

/** One activity event shown on the Automation Dashboard (App 6), reported by lib/dashboard.js. */
interface DashboardEvent {
  id: string;
  /** The app that reported it, e.g. "whatsapp-receptionist". */
  app: string;
  /** What happened, e.g. "booking". */
  type: string;
  details: JsonObject;
  /** ISO time. */
  at: string;
}
