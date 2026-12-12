import {DurableObject} from 'cloudflare:workers'
import {
  Mirror,
  MirrorBudgetError,
  baseId,
  parseTypeList,
  type MirrorSync,
  type RawFetchOptions,
} from './mirror'
import {parseSse, type SseEvent} from './sse'
import {HubStore, STORE_FORMAT, persistEnabled} from './store'
import {parseRetryAfter, sameSecret, utf8Length} from './util'

/**
 * Realtime preview hub (LF-INIT-20). One instance per preview perspective, addressed by name
 * (`drafts`, or a release stack such as `rABC,drafts`).
 *
 * - Reads: the storefront calls `POST /query` instead of Sanity. Results are held in memory with
 *   their sync tags, so editors on the same page share one Sanity fetch.
 * - Fast path: a local mirror of the documents (`mirror.ts`) follows `/listen` with
 *   `includeResult`, ~50 ms after each write, and re-evaluates held queries with `groq-js`.
 *   A query uses this path only after its local result matched Sanity's exactly: checked against
 *   the saved documents (so while an editor types too), at once when an edit arrives for it, and
 *   never while the mirror holds a save Sanity's result may predate.
 *   Refetching instead would not help: Sanity's query API returns a change only ~1 s after the
 *   write, whatever the request (tested 2026-11-23).
 * - Authority: one Live Content API stream (`includeDrafts`) reports changed sync tags ~1 s after
 *   each write. Matching results are refetched from Sanity, which corrects any local result.
 *   (The `invalidate-tags` Sanity Function never fires for draft edits, tested 2026-11-23.)
 * - Downstream: when a result's hash changes, its key is appended to an in-memory log and sent at
 *   once to every tab's WebSocket (`/socket`); tabs that cannot open one long-poll (`/events`).
 *   A tab resumes from its cursor. The log is in memory only: on Workers, the output gate holds a
 *   Durable Object's outgoing messages until its storage writes are confirmed, and with a durable
 *   log (`agents/streams`) every update reached the tab ~3 s late (2026-11-23). A new instance
 *   starts a new epoch, so a cursor from before a restart always gets a `reset`.
 * - Restarts (`store.ts`, `PREVIEW_HUB_PERSIST`): the mirror's documents are saved to Durable
 *   Object storage, batched and unconfirmed (no output gate), so an instance that starts after an
 *   eviction or a deploy compares the saved documents' `_rev`s with Sanity's and fetches only what
 *   changed, instead of the whole dataset. Saved documents are used only after that check, and
 *   query results are never saved: a first read after a restart goes to Sanity, as before.
 * - Large datasets: when the mirror's bulk load exceeds its budget
 *   (`PREVIEW_HUB_MIRROR_MAX_BYTES`), the hub runs refetch-only: no local evaluation, no `/listen`,
 *   every change found by the Live Content API refetch (~1 s instead of ~50 ms).
 */

type QueryParams = Record<string, unknown>

/** Set by the storefront on a WebSocket from an editor with a live-edit session. */
const LIVE_EDIT_HEADER = 'x-live-edit'

/** Whether a query's local evaluation is trusted: `ok` after it reproduced Sanity's result. */
type LocalState = 'unknown' | 'ok' | 'off'

interface Entry {
  query: string
  params: QueryParams
  result: unknown
  hash: string
  tags: string[]
  /** Base IDs of every `_id`/`_ref` in the result and every string in the params. */
  docs: string[]
  local: LocalState
  /**
   * Consecutive verifications where the local result differed from Sanity's (or evaluation
   * failed), and when a new Sanity result may be checked again (see {@link RETRY_BASE_MS}).
   */
  mismatches: number
  retryAt: number
  usedAt: number
  /**
   * When the request for the last result from Sanity started (`0`: none yet). A verification
   * compares that result with the mirror only once the mirror holds nothing saved after it.
   */
  fetchedAt: number
}

interface QueryResponse {
  result: unknown
  syncTags?: string[]
}

/** What a tab receives: events after its cursor, and the new cursor. */
interface EventsMessage {
  cursor: string
  events: PreviewInvalidation[]
  /** The tab's cursor is unknown here: refresh everything. */
  reset?: boolean
  /**
   * `refetch-only`: the dataset is over `PREVIEW_HUB_MIRROR_MAX_BYTES`, so unsaved Studio edits
   * show only once saved. On every message while it lasts; the tab warns in its console.
   */
  notice?: 'refetch-only'
}

/** Payload of each invalidation event sent to tabs. */
export interface PreviewInvalidation {
  keys: string[]
  at: number
  /** Which path found the change: local evaluation, the delayed re-evaluation or a refetch. */
  source: 'local' | 'rest' | 'sweep'
  /**
   * The changed results, by key, so a tab can show them without asking again. Only for results
   * under {@link MAX_PUSH_BYTES}. Events a tab catches up on (a long poll, or a reconnecting
   * WebSocket) carry each key's current result, on the last event that names the key.
   */
  results?: Record<string, unknown>
  /** The storefront remote queries that read each changed key. */
  labels?: Record<string, string[]>
}

const MAX_ENTRIES = 500
/** Stop the upstream streams and drop the caches after this long with no reads and no tabs. */
// Long enough that an editor who pauses comes back to a warm hub; an idle instance costs little.
const IDLE_MS = 30 * 60_000
/**
 * An unsaved edit with no update for this long is dropped. The Studio saves within ~1 s of the
 * last keystroke, so by then the saved draft has normally replaced it.
 */
const OVERLAY_TTL_MS = 5_000
/** Verification waits for reads to pause this long, so it never competes with a page load. */
const VERIFY_DELAY_MS = 750
/**
 * A query whose local result once differed from Sanity's is checked again when it is read or a
 * refetch changes its result, this long after the first miss, doubling with each further miss up
 * to {@link RETRY_MAX_MS}. A one-off miss (the mirror a mutation behind Sanity, a draft created or
 * discarded mid-check) would otherwise keep a query on the slower refetch path until the upstream
 * reconnects; a real difference costs a check now and then.
 */
const RETRY_BASE_MS = 5_000
const RETRY_MAX_MS = 5 * 60_000
const IDLE_CHECK_MS = 60_000
/** Events kept in memory for tabs whose next poll comes after a burst of changes. */
const LOG_SIZE = 200
/** A poll with nothing to report answers after this long; the tab polls again at once. */
const POLL_TIMEOUT_MS = 25_000
/** Coalesce events that arrive together (a Studio save often touches several documents). */
const FLUSH_DELAY_MS = 25
const LOCAL_DELAY_MS = 10
/** Quiet period after the last edit before re-evaluating queries that do not name it. */
const REST_DELAY_MS = 400
const RECENT_EVENTS = 50
/**
 * A Live API refetch of a locally evaluated query is held back while its documents changed in the
 * mirror this recently (a `/listen` mutation or an unsaved edit), and asked again after it. Sanity
 * answers as of a Live event that trails `/listen` by about a second, so applying that answer
 * would put an older result on the page and flicker it back mid-typing.
 */
const SETTLE_MS = 2_000
/** Larger results are announced by key alone; the tab refetches them. */
const MAX_PUSH_BYTES = 256_000
/** Remote query labels kept per held query, and the longest accepted. */
const MAX_LABELS_PER_QUERY = 32
const MAX_LABEL_LENGTH = 2_000
/** Reads one `POST /queries` may carry (the storefront client sends at most 50). */
const MAX_BATCH_READS = 100
/**
 * Pushed results in one message, in total; past this, further keys go without their result and
 * the tab refetches them. A Live `restart` or a long catch-up can name hundreds of keys.
 */
const MAX_MESSAGE_PUSH_BYTES = 1_000_000
/** An unsaved document larger than this is ignored; the saved draft still reaches the hub. */
const MAX_OVERLAY_BYTES = 1_000_000
/**
 * An upstream stream that sends no byte for this long is taken as dead (a connection that died
 * without closing) and reconnected. Sanity sends a `:` comment every 15 s on `/listen` and about
 * every 30 s on the Live Content API when idle (HTTP API reference, 2026-12): three missed.
 */
const LISTENER_STALL_MS = 45_000
const LIVE_STALL_MS = 90_000
const STALL_CHECK_MS = 5_000
/**
 * The reconnect backoff starts over only after a connection lived this long: a stream that
 * connects and fails at once keeps backing off (each Listener reconnect resets the whole mirror).
 */
const STABLE_CONNECTION_MS = 60_000
const RECONNECT_MIN_MS = 1_000
const RECONNECT_MAX_MS = 30_000
/** Sanity queries and the mirror's bulk load are given up after this long. */
const QUERY_TIMEOUT_MS = 30_000
const BULK_TIMEOUT_MS = 60_000
/**
 * Refetches after a Live event run at most this many at a time (a `restart` names every held
 * query). A Durable Object request keeps at most 6 outgoing connections open; the two upstream
 * streams hold two.
 */
const REFETCH_CONCURRENCY = 4
/**
 * A refetch that fails with a 429, a 5xx, a timeout or a network error is retried this many times
 * ({@link RETRY_BASE_DELAY_MS}, doubling, or the `Retry-After` Sanity sent), while the held result
 * is still served. Only then is it dropped and its key published, so tabs refetch.
 */
const REFETCH_RETRIES = 3
const RETRY_BASE_DELAY_MS = 1_000
/** The longest `Retry-After` honoured; Sanity is not asked again before it passes. */
const MAX_RETRY_AFTER_MS = 60_000
/** A first read retries less, and waits at most this long in all: a page is waiting. */
const LOAD_RETRIES = 2
const LOAD_MAX_WAIT_MS = 2_000
/**
 * The hub closes each tab's socket after this long, plus up to {@link SOCKET_MAX_AGE_JITTER_MS}
 * so tabs do not reconnect together. A tab resumes from its cursor on the same instance at no
 * cost; after a deploy it lands on the new version's instance instead (a `reset`, a full refresh),
 * so an old instance never keeps tabs for long.
 */
const SOCKET_MAX_AGE_MS = 15 * 60_000
const SOCKET_MAX_AGE_JITTER_MS = 5 * 60_000
/** Mirror change times older than this no longer matter to {@link SETTLE_MS} checks. */
const CHANGED_AT_TTL_MS = 5 * 60_000
/** A save no instance has started from for this long is deleted (by an alarm). */
const RETENTION_MS = 7 * 24 * 60 * 60_000
/**
 * After a load, the mirror is compared with Sanity's `_rev`s once more, this long after `/listen`
 * connected: a write in the second before it connected can be in neither the load nor the stream
 * (the query API trails `/listen` by ~1 s).
 */
const CONFIRM_DELAY_MS = 3_000

/**
 * Carries `PREVIEW_HUB_SECRET` from the site to the hub Worker. Must match `SECRET_HEADER` in
 * `src/server/preview-hub.ts`.
 */
export const PREVIEW_HUB_SECRET_HEADER = 'x-preview-hub-secret'

/** Cloudflare Worker bindings and vars for the preview hub worker. */
export interface PreviewHubEnv {
  CF_VERSION_METADATA: {id: string}
  SANITY_PROJECT_ID: string
  SANITY_DATASET: string
  SANITY_API_VERSION: string
  SANITY_API_READ_TOKEN: string
  /**
   * Comma-separated document types the mirror does not bulk-load; one is fetched only when a held
   * result references it. Default `product,productVariant`; set to `""` to bulk-load every type.
   */
  PREVIEW_HUB_ON_DEMAND_TYPES?: string
  /**
   * Comma-separated document types left out of the `/listen` stream (and so also on-demand).
   * Default `productVariant`; set to `""` to listen to every type.
   */
  PREVIEW_HUB_LISTEN_EXCLUDED_TYPES?: string
  /**
   * Budget in bytes for the mirror's bulk load (the JSON of every document it holds). Above it the
   * hub runs refetch-only: no local evaluation. Default 16 MB (`16000000`); `0` for no limit.
   */
  PREVIEW_HUB_MIRROR_MAX_BYTES?: string
  /**
   * `off` keeps the mirror in memory only (and one hub instance per deployed version, as before).
   * Default on: the mirror's documents are saved to Durable Object storage so an instance that
   * starts after an eviction or a deploy revalidates them instead of downloading every document,
   * and the instance is named by perspective alone, so a deploy finds the save.
   */
  PREVIEW_HUB_PERSIST?: string
  /**
   * When set, every request must carry it in the `x-preview-hub-secret` header, or gets a 401.
   * Pass the same value as `secret` to `createPreviewHubClient`.
   */
  PREVIEW_HUB_SECRET?: string
  PREVIEW_HUB: {
    getByName(name: string): {fetch(request: Request): Promise<Response>}
  }
}

export class PreviewHub extends DurableObject<PreviewHubEnv> {
  #entries = new Map<string, Entry>()
  #byTag = new Map<string, Set<string>>()
  #inflight = new Map<string, Promise<unknown>>()
  #recentEvents: {at: number; tags: string[]}[] = []
  /** When each base ID last changed in the mirror: a `/listen` mutation or an unsaved edit. */
  #changedAt = new Map<string, number>()
  /**
   * When each base ID last had a saved change reach the mirror (a `/listen` mutation, held or
   * applied, or a revalidation). Unlike {@link #changedAt}, unsaved edits leave it alone.
   */
  #savedAt = new Map<string, number>()
  /** Verifications put off until a newer result arrives from Sanity (see {@link #verify}). */
  #verifyOnFetch = new Set<string>()
  /** Durable Object storage for the mirror's documents (`PREVIEW_HUB_PERSIST`). */
  #persist: HubStore = new HubStore(this.ctx.storage, {
    enabled: persistEnabled(this.env.PREVIEW_HUB_PERSIST),
    config: (): string =>
      JSON.stringify([
        STORE_FORMAT,
        this.env.SANITY_PROJECT_ID,
        this.env.SANITY_DATASET,
        this.env.SANITY_API_VERSION,
        this.#mirror.loadQuery,
      ]),
    retentionMs: RETENTION_MS,
  })
  #mirror: Mirror = new Mirror((query, params, options) => this.#fetchRaw(query, params, options), {
    onDemandTypes: parseTypeList(this.env.PREVIEW_HUB_ON_DEMAND_TYPES),
    listenExcludedTypes: parseTypeList(this.env.PREVIEW_HUB_LISTEN_EXCLUDED_TYPES),
    maxBytes: parseByteCount(this.env.PREVIEW_HUB_MIRROR_MAX_BYTES),
    ...(this.#persist.enabled
      ? {restore: () => this.#persist.load(this.#mirror.maxBytes), journal: this.#persist}
      : {}),
    onLoaded: (sync) => this.#onMirrorLoaded(sync),
  })
  /** Cold-start timings from construction, for `/stats`. */
  #startedAt = performance.now()
  #startup = {
    firstResultMs: null as number | null,
    mirrorReadyMs: null as number | null,
    /** Bytes of Sanity responses (query and mirror fetches) since construction. */
    sanityBytes: 0,
  }
  /** Requests served by this instance (alarms aside). */
  #requests = 0
  /** Resolves when the current `/listen` connection says `welcome`. */
  #welcome = deferred()
  /** Size of the mirror's last bulk load, or where it was given up. */
  #mirrorBytes: number | null = null
  #lastMutationAt = 0
  #lastVerifyNote = ''
  /** Upstream stream health, for diagnostics. */
  #streamStatus: Record<
    string,
    {connects: number; events: number; stalls: number; skipped: number; error: string}
  > = {}
  /** Base IDs mutated since the last local flush. */
  #editedDocs = new Set<string>()

  #upstream: AbortController | null = null
  /** The `/listen` stream alone, stopped when the hub goes refetch-only. */
  #listener: AbortController | null = null
  #lastEventId: string | null = null
  #idleTimer: ReturnType<typeof setInterval> | null = null
  #lastActive = Date.now()

  #pendingTags = new Set<string>()
  #flushTimer: ReturnType<typeof setTimeout> | null = null
  #localTimer: ReturnType<typeof setTimeout> | null = null
  /** Independent task chains, so local updates never wait behind Sanity fetches. */
  #chains: Record<'local' | 'sweep' | 'verify', Promise<void>> = {
    local: Promise.resolve(),
    sweep: Promise.resolve(),
    verify: Promise.resolve(),
  }

  /** Long polls waiting right now. */
  #polling = 0
  /** Wakes the waiting long polls when the log grows. */
  #waiters = new Set<() => void>()
  /** Tabs following this hub over a WebSocket. */
  #sockets = new Set<WebSocket>()
  /** The storefront remote queries (labels) that read each held query, by key. */
  #labels = new Map<string, Set<string>>()

  #label(key: string, label: string) {
    let labels = this.#labels.get(key)
    if (!labels) this.#labels.set(key, (labels = new Set()))
    if (labels.size < MAX_LABELS_PER_QUERY) labels.add(label)
    if (this.#labels.size > MAX_ENTRIES * 2) this.#trimLabels()
  }

  /** Drop the labels of keys the hub no longer holds or loads. */
  #trimLabels() {
    for (const key of this.#labels.keys()) {
      if (!this.#entries.has(key) && !this.#inflight.has(key)) this.#labels.delete(key)
    }
  }
  /** Changes on every instance start, so a `Last-Event-ID` from before a restart is recognised. */
  #epoch = crypto.randomUUID().slice(0, 8)
  #seq = 0
  #warnedRefetchOnly = false

  get #cursor(): string {
    return `${this.#epoch}:${this.#seq}`
  }

  /** A message for tabs, with the hub's notice while it has one. */
  #message(message: EventsMessage): EventsMessage {
    return this.#refetchOnly ? {...message, notice: 'refetch-only'} : message
  }
  #log: {seq: number; chunk: PreviewInvalidation}[] = []

  /** The instance name is `<perspective>|<deployed version id>`; see the default export. */
  get #perspective(): string {
    return (this.ctx.id.name ?? 'drafts').split('|')[0]
  }

  /** Run a GROQ query in this hub's perspective, from memory when the hub already holds it. */
  async query<T = unknown>(query: string, params: QueryParams = {}, label?: string): Promise<T> {
    // Start loading the mirror on the first read, overlapping the network wait with the page.
    this.#warmUp()
    // Reads push verification back until the page load is over.
    if (this.#verifyPending.size) this.#scheduleVerify()

    const key = await fingerprint(query, params)
    if (label) this.#label(key, label)
    const entry = this.#entries.get(key)
    this.#startup.firstResultMs ??= entry ? this.#sinceStart() : null
    if (entry) {
      entry.usedAt = Date.now()
      // A page opening is a good time to give a distrusted query another chance (after the
      // page load, as verification waits for reads to pause).
      if (entry.local === 'off' && entry.usedAt >= entry.retryAt) {
        this.#verifyPending.add(key)
        this.#scheduleVerify()
      }
      return entry.result as T
    }

    let pending = this.#inflight.get(key)
    if (!pending) {
      pending = this.#load(key, query, params).finally(() => this.#inflight.delete(key))
      this.#inflight.set(key, pending)
    }
    const result = await pending
    this.#startup.firstResultMs ??= this.#sinceStart()
    return result as T
  }

  /** Start the upstream streams and the mirror's load, if they are not running yet. */
  #warmUp() {
    this.#touch()
    this.#ensureUpstream()
    if (this.#mirror.state === 'idle') void this.#mirrorReady().catch(() => {})
  }

  #sinceStart(): number {
    return Math.round(performance.now() - this.#startedAt)
  }

  /**
   * The cleanup alarm (set when a save is made or restored): a save no instance has started from
   * for {@link RETENTION_MS} is deleted. An instance busy since it last set the alarm sets it again.
   */
  async alarm(): Promise<void> {
    if (this.#requests > 0 && Date.now() - this.#lastActive < RETENTION_MS) {
      await this.#persist.refreshAlarm()
      return
    }
    await this.#persist.clear()
  }

  /**
   * - `POST /query` `{ query, params, label? }` → `{ result }`. `label` names the storefront's
   *   remote query reading it; events for the query carry it back. The storefront uses this rather than the
   *   `query()` RPC method because Vite dev's platform proxy cannot carry Durable Object RPC.
   * - `POST /queries` `{ queries: [{ query, params, label? }] }` → `{ results: [{ result } |
   *   { error }] }`, in order: reads a page loader starts together, in one round trip.
   * - `GET /socket` (WebSocket upgrade) → invalidation events, pushed as they happen.
   * - `GET /events` → the same events by long poll, for tabs without a WebSocket.
   * - `GET /stats` → entry counts by local state and timings, for debugging.
   */
  async fetch(request: Request): Promise<Response> {
    this.#requests++
    const url = new URL(request.url)
    if (url.pathname === '/query' && request.method === 'POST') {
      const {query, params, label} = (await request.json()) as {
        query: string
        params?: QueryParams
        label?: unknown
      }
      const name = typeof label === 'string' && label.length <= MAX_LABEL_LENGTH ? label : undefined
      return Response.json({result: await this.query(query, params ?? {}, name)})
    }
    if (url.pathname === '/queries' && request.method === 'POST') {
      const {queries} = (await request.json()) as {
        queries?: {query: string; params?: QueryParams; label?: unknown}[]
      }
      if (!Array.isArray(queries) || queries.length > MAX_BATCH_READS) {
        return new Response('Bad request', {status: 400})
      }
      const settled = await Promise.allSettled(
        queries.map(({query, params, label}) =>
          this.query(
            query,
            params ?? {},
            typeof label === 'string' && label.length <= MAX_LABEL_LENGTH ? label : undefined,
          ),
        ),
      )
      return Response.json({
        results: settled.map((read) =>
          read.status === 'fulfilled' ? {result: read.value} : {error: String(read.reason)},
        ),
      })
    }
    if (url.pathname === '/stats') {
      const local: Record<LocalState, number> = {unknown: 0, ok: 0, off: 0}
      for (const entry of this.#entries.values()) local[entry.local]++
      return Response.json({
        entries: this.#entries.size,
        local,
        polling: this.#polling,
        sockets: this.#sockets.size,
        mirror: this.#mirror.loaded,
        mirrorState: this.#mirror.state,
        mirrorBytes: this.#mirrorBytes,
        mirrorMaxBytes: this.#mirror.maxBytes,
        refetchOnly: this.#refetchOnly,
        refetchRetrying: this.#retrying.size,
        sanityPausedMs: Math.max(0, this.#sanityPausedUntil - Date.now()),
        sizes: {
          labels: this.#labels.size,
          changedAt: this.#changedAt.size,
          missing: this.#mirror.missingCount,
        },
        lastLocalFlush: this.#lastLocalFlush,
        upstream: this.#streamStatus,
        lastVerifyNote: this.#lastVerifyNote,
        startup: this.#startup,
        persistence: {
          ...this.#persist.stats,
          restored: this.#mirror.lastSync?.source === 'restore',
          lastSync: this.#mirror.lastSync,
          lastRevalidation: this.#mirror.lastRevalidation,
        },
      })
    }
    if (url.pathname === '/socket') return this.#socket(request)
    if (url.pathname === '/events') return this.#poll(request)
    if (url.pathname === '/overlay' && request.method === 'POST') {
      const body = await request.text()
      if (utf8Length(body) > MAX_OVERLAY_BYTES) return Response.json({applied: false})
      const {document, seq} = JSON.parse(body) as {
        document: {_id: string; _type?: string}
        seq: number
      }
      return Response.json({applied: await this.#applyOverlay(document, seq)})
    }
    if (url.pathname === '/bench') {
      // Debug: evaluate one held query locally (or rebuild the perspective view) and answer.
      // The caller times the request; Workers freezes the clock during computation.
      const key = url.searchParams.get('key')
      if (url.searchParams.has('view')) {
        await this.#mirror.ready()
        this.#mirror.benchView(this.#perspective)
        return Response.json({view: true})
      }
      const entry = key ? this.#entries.get(key) : undefined
      if (!entry) {
        return Response.json({
          keys: [...this.#entries].map(([k, e]) => ({
            key: k,
            local: e.local,
            query: e.query.length,
            mismatches: e.mismatches,
          })),
        })
      }
      const result = await this.#evaluateLocal(entry)
      return Response.json({key, bytes: JSON.stringify(result)?.length ?? 0})
    }
    return new Response('Not found', {status: 404})
  }

  /**
   * What a tab at cursor `after` has missed: `{ cursor, events }`, `reset` when the cursor is from
   * another instance (the hub restarted or was redeployed) or older than the log (refresh
   * everything), or `null` when it is up to date. Without a cursor, the current one, so a new tab
   * starts from now.
   */
  #since(after: string | null): EventsMessage | null {
    const current = `${this.#epoch}:${this.#seq}`
    if (!after) return {cursor: current, events: []}
    const [epoch, raw] = after.split(':')
    const seq = Number(raw)
    const oldest = this.#log[0]?.seq ?? this.#seq + 1
    if (epoch !== this.#epoch || !Number.isInteger(seq) || (seq < this.#seq && seq + 1 < oldest)) {
      return {cursor: current, events: [], reset: true}
    }
    const events = this.#log.filter((event) => event.seq > seq)
    if (!events.length) return null
    return {
      cursor: `${this.#epoch}:${events[events.length - 1].seq}`,
      events: events.map((e) => e.chunk),
    }
  }

  /**
   * WebSocket: `GET /socket?after=<cursor>` sends what the tab missed (or its starting cursor),
   * then each event as {@link #publish} logs it, with no request to wait for. The tab sends
   * `ping` every 20 s to keep the connection open through proxies; the hub answers `pong`.
   *
   * Plain `accept()` rather than hibernation: a hub with open sockets stays in memory with its
   * caches and upstream streams, as it does for waiting long polls.
   */
  #socket(request: Request): Response {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected a WebSocket', {status: 426})
    }
    this.#touch()
    const {0: client, 1: server} = new WebSocketPair()
    ;(server as WebSocket & {accept(): void}).accept()
    // The storefront sets this only after checking the editor's live-edit session; this Worker
    // has no public URL, so a browser cannot send it.
    const edits = request.headers.get(LIVE_EDIT_HEADER) === '1'
    // The Studio opened a document: start the upstream streams and the mirror's load now, so the
    // first keystroke does not wait for them.
    if (edits && this.#perspective === 'drafts') this.#warmUp()
    if (!edits) this.#sockets.add(server)
    // Close it after a while so the tab reconnects (see SOCKET_MAX_AGE_MS). The Studio's edit
    // socket too: its next edit goes as a POST while it reopens.
    const expire = setTimeout(
      () => {
        try {
          server.close(1000, 'Reconnect')
        } catch {
          // Already closed.
        }
        close()
      },
      SOCKET_MAX_AGE_MS + Math.random() * SOCKET_MAX_AGE_JITTER_MS,
    )
    const close = () => {
      clearTimeout(expire)
      this.#sockets.delete(server)
      this.#touch()
    }
    server.addEventListener('close', close)
    server.addEventListener('error', close)
    server.addEventListener('message', (event) => {
      if (event.data === 'ping') {
        server.send('pong')
        return
      }
      if (edits && typeof event.data === 'string') void this.#receiveEdit(event.data)
    })
    if (!edits) {
      const missed = this.#since(new URL(request.url).searchParams.get('after'))
      const message = missed ? this.#withPayloads(missed) : null
      server.send(JSON.stringify(this.#message(message ?? {cursor: this.#cursor, events: []})))
    }
    return new Response(null, {status: 101, webSocket: client} as ResponseInit)
  }

  /** An unsaved Studio edit sent over a live-edit socket: `{ document, seq }`, a draft. */
  async #receiveEdit(data: string) {
    // A string's length never exceeds its UTF-8 size, so the cheap check goes first.
    if (data.length > MAX_OVERLAY_BYTES || this.#perspective !== 'drafts') return
    if (utf8Length(data) > MAX_OVERLAY_BYTES) return
    try {
      const {document, seq} = JSON.parse(data) as {
        document?: {_id?: unknown; _type?: string}
        seq?: unknown
      }
      if (
        typeof document?._id !== 'string' ||
        !document._id.startsWith('drafts.') ||
        typeof seq !== 'number'
      ) {
        return
      }
      await this.#applyOverlay(document as {_id: string; _type?: string}, seq)
    } catch (error) {
      console.warn('[preview-hub] live edit failed', error)
    }
  }

  /**
   * Long poll: `GET /events?after=<cursor>` answers as soon as the log has events after the
   * cursor (see {@link #since}), or with none after {@link POLL_TIMEOUT_MS}.
   *
   * The request stays inside this handler until {@link #publish} wakes it. A streaming response
   * does not work here: once a handler has returned its `Response`, Workers did not run its
   * timers or flush its writes promptly, and SSE events reached tabs 0.7–4 s late (2026-11-23).
   */
  async #poll(request: Request): Promise<Response> {
    this.#touch()
    const after = new URL(request.url).searchParams.get('after')
    const json = (body: unknown) =>
      Response.json(body, {headers: {'cache-control': 'no-store, no-transform'}})

    this.#polling++
    try {
      const deadline = Date.now() + POLL_TIMEOUT_MS
      while (!request.signal?.aborted) {
        const message = this.#since(after)
        if (message) return json(this.#message(this.#withPayloads(message)))
        const left = deadline - Date.now()
        if (left <= 0) break
        await new Promise<void>((resolve) => {
          const wake = () => {
            clearTimeout(timer)
            this.#waiters.delete(wake)
            resolve()
          }
          const timer = setTimeout(wake, left)
          this.#waiters.add(wake)
          request.signal?.addEventListener('abort', wake, {once: true})
        })
      }
      return json(this.#message({cursor: after ?? this.#cursor, events: []}))
    } finally {
      this.#polling--
      this.#touch()
    }
  }

  async #load(key: string, query: string, params: QueryParams): Promise<unknown> {
    let startedAt = Date.now()
    let response = await this.#fetchSanityRetrying(query, params)

    // A Live event that arrived while this fetch was in flight may postdate its result.
    const missed = this.#recentEvents.some(
      (event) =>
        event.at >= startedAt && event.tags.some((tag) => response.syncTags?.includes(tag)),
    )
    if (missed) {
      startedAt = Date.now()
      response = await this.#fetchSanityRetrying(query, params)
    }

    await this.#store(key, query, params, response.result, response.syncTags, startedAt)
    this.#verifyPending.add(key)
    this.#scheduleVerify()
    return response.result
  }

  /**
   * Store a result. Returns whether its hash changed. `tags` defaults to the previous ones;
   * `fetchedAt` is when the request started, for a result from Sanity.
   */
  async #store(
    key: string,
    query: string,
    params: QueryParams,
    result: unknown,
    syncTags?: string[],
    fetchedAt?: number,
  ): Promise<boolean> {
    const previous = this.#entries.get(key)
    if (previous) this.#unindex(key, previous.tags)

    const entry: Entry = {
      query,
      params,
      result,
      hash: await hashJson(result),
      tags: syncTags ?? previous?.tags ?? [],
      docs: documentIds(result, params),
      local: previous?.local ?? 'unknown',
      mismatches: previous?.mismatches ?? 0,
      retryAt: previous?.retryAt ?? 0,
      usedAt: Date.now(),
      fetchedAt: fetchedAt ?? previous?.fetchedAt ?? 0,
    }
    this.#entries.set(key, entry)
    for (const tag of entry.tags) {
      let keys = this.#byTag.get(tag)
      if (!keys) this.#byTag.set(tag, (keys = new Set()))
      keys.add(key)
    }
    this.#evict()
    const changed = previous?.hash !== entry.hash
    // Only Sanity results reach an `off` entry here (local re-evaluation skips them).
    if (changed && entry.local === 'off' && Date.now() >= entry.retryAt) {
      this.#verifyPending.add(key)
      this.#scheduleVerify()
    }
    // The newer result a put-off verification was waiting for.
    if (fetchedAt !== undefined && this.#verifyOnFetch.delete(key)) this.#verifyNow([key])
    return changed
  }

  #unindex(key: string, tags: string[]) {
    for (const tag of tags) {
      const keys = this.#byTag.get(tag)
      keys?.delete(key)
      if (keys && !keys.size) this.#byTag.delete(tag)
    }
  }

  #evict() {
    if (this.#entries.size <= MAX_ENTRIES) return
    const oldest = [...this.#entries].sort((a, b) => a[1].usedAt - b[1].usedAt)
    for (const [key, entry] of oldest.slice(0, this.#entries.size - MAX_ENTRIES)) {
      this.#unindex(key, entry.tags)
      this.#entries.delete(key)
      this.#labels.delete(key)
    }
  }

  /** Run hub work one task at a time per chain; the chains run independently. */
  #queue(chain: 'local' | 'sweep' | 'verify', task: () => Promise<void>) {
    this.#chains[chain] = this.#chains[chain].then(task).catch((error) => {
      console.warn(`[preview-hub] ${chain} task failed`, error)
    })
  }

  /**
   * Wait for the mirror's bulk load. Over its budget, the hub goes refetch-only and this returns
   * `false` (now and until the hub next starts); other failures throw.
   */
  async #mirrorReady(): Promise<boolean> {
    try {
      await this.#mirror.ready()
      return true
    } catch (error) {
      if (!(error instanceof MirrorBudgetError)) throw error
      this.#goRefetchOnly(error)
      return false
    }
  }

  get #refetchOnly(): boolean {
    return this.#mirror.state === 'over-budget'
  }

  /**
   * The documents are too large to hold: stop `/listen` (nothing would apply its mutations) and
   * leave every query to the Live API refetch. Entries stay `unknown`, so none is verified again.
   * The load is tried again when the hub next starts after going idle.
   */
  #goRefetchOnly(error: MirrorBudgetError) {
    this.#listener?.abort()
    if (!this.#warnedRefetchOnly) {
      this.#warnedRefetchOnly = true
      // Loud: everything still works, slower, so nothing else would tell anyone.
      console.error(
        `[preview-hub] The dataset is over PREVIEW_HUB_MIRROR_MAX_BYTES (${error.message}). ` +
          'This hub runs refetch-only: unsaved Studio edits show only once saved, updates take ' +
          'about a second, and nothing is saved for restarts. Add the largest document types to ' +
          'PREVIEW_HUB_ON_DEMAND_TYPES, or raise PREVIEW_HUB_MIRROR_MAX_BYTES (see the README).',
      )
    }
    // Tell the tabs following this hub (they warn in the console).
    const notice = JSON.stringify(this.#message({cursor: this.#cursor, events: []}))
    for (const socket of this.#sockets) {
      try {
        socket.send(notice)
      } catch {
        // Closed meanwhile.
      }
    }
    this.#mirrorBytes = error.bytes
    this.#verifyPending.clear()
    this.#restPending.clear()
    // Nothing to save, and a save over the budget would be loaded again only to be given up.
    void this.#persist.clear()
  }

  /**
   * A mirror load finished: note the timing and, with a store (or when mutations were dropped
   * during the load), revalidate once `/listen` has been connected a while.
   */
  #onMirrorLoaded(sync: MirrorSync) {
    this.#startup.mirrorReadyMs ??= this.#sinceStart()
    if (sync.source === 'restore') this.#mirrorBytes = sync.bytes
    if (!this.#persist.enabled && !this.#mirror.needsRevalidation) return
    const welcome = this.#welcome.promise
    void welcome.then(async () => {
      await sleep(CONFIRM_DELAY_MS)
      this.#queue('sweep', async () => {
        if (this.#mirror.lastSync !== sync) return
        const bases = await this.#mirror.revalidate()
        if (!bases.length) return
        this.#lastMutationAt = Date.now()
        for (const base of bases) {
          this.#changedAt.set(base, this.#lastMutationAt)
          this.#savedAt.set(base, this.#lastMutationAt)
          this.#editedDocs.add(base)
        }
        this.#scheduleLocal()
      })
    })
  }

  /**
   * Evaluate a query locally; `null` when the mirror cannot answer it. With `saved`, without the
   * unsaved Studio edits (the documents as Sanity has them).
   */
  async #evaluateLocal(entry: Entry, options: {saved?: boolean} = {}): Promise<unknown | null> {
    await this.#mirror.ready()
    await this.#mirror.ensure(entry.docs)
    // Products a page references only through a `*[_type == 'product' && _id in …]` scan.
    await this.#mirror.ensure(this.#mirror.referencesOf(entry.docs))
    const run = () => this.#mirror.evaluate(entry.query, entry.params, this.#perspective, options)
    let result = await run()
    // The result may now name documents (products) the mirror does not hold yet.
    const ids = documentIds(result, entry.params)
    if (!this.#mirror.covers(ids)) {
      await this.#mirror.ensure(ids)
      result = await run()
    }
    return result
  }

  /**
   * Whether the mirror's saved documents can be compared with the entry's result from Sanity: no
   * saved change to the documents it names reached the mirror after that result was asked for,
   * or less than {@link SETTLE_MS} before (Sanity's query API shows a write about a second after
   * `/listen` does). Otherwise a difference could only mean the mirror is ahead.
   */
  #comparable(entry: Entry): boolean {
    const since = entry.fetchedAt - SETTLE_MS
    return entry.docs.every((id) => (this.#savedAt.get(id) ?? 0) <= since)
  }

  /**
   * Put a verification off until Sanity answers with a result as new as the mirror: the Live
   * event that follows a save normally refetches it within a second or two; if not, it is
   * refetched once the documents have settled.
   */
  #verifyAfterFetch(key: string, entry: Entry) {
    if (this.#verifyOnFetch.has(key)) return
    this.#verifyOnFetch.add(key)
    const settled = Math.max(0, ...entry.docs.map((id) => this.#savedAt.get(id) ?? 0)) + SETTLE_MS
    setTimeout(
      () => {
        if (!this.#verifyOnFetch.has(key) || !this.#entries.has(key)) return
        this.#queue('sweep', () => this.#refetch([key], 0))
      },
      Math.max(0, settled - Date.now()) + FLUSH_DELAY_MS,
    )
  }

  /**
   * Trust a query's local evaluation only if it reproduces Sanity's result exactly. The mirror is
   * evaluated without unsaved Studio edits (Sanity's result has none), so a query can be verified
   * while an editor types; once trusted, its result with the edits is published at once.
   */
  async #verify(key: string) {
    // Experiment switch: `LOCAL_EVAL = "off"` keeps every query on the Live API refetch path.
    if ((this.env as {LOCAL_EVAL?: string}).LOCAL_EVAL === 'off') return
    const entry = this.#entries.get(key)
    if (!entry || entry.local === 'ok' || this.#refetchOnly) return
    try {
      await this.#mirror.ready()
      // The mirror holds a save Sanity's result may predate: no verdict until a newer result.
      if (!this.#comparable(entry)) {
        this.#verifyAfterFetch(key, entry)
        return
      }
      const local = await this.#evaluateLocal(entry, {saved: true})
      const matches = (await hashJson(local)) === entry.hash
      // A refetch stored a newer result while this one evaluated: judge that one instead.
      if (this.#entries.get(key) !== entry) {
        this.#verifyPending.add(key)
        this.#scheduleVerify()
        return
      }
      // A save reached the mirror while this one evaluated: Sanity's result may predate it.
      if (!this.#comparable(entry)) {
        this.#verifyAfterFetch(key, entry)
        return
      }
      if (matches) {
        entry.local = 'ok'
        entry.mismatches = 0
        entry.retryAt = 0
        // An editor is typing in a document it reads: show the edit now, not after a save.
        if (this.#mirror.overlaid(entry.docs) && (await this.#reevaluate(key, entry))) {
          await this.#publish([key], 'local')
        }
      } else {
        markOff(entry)
        this.#lastVerifyNote = `${key} ${firstDifference(entry.result, local)}`.slice(0, 300)
        console.log(
          '[preview-hub] local result differs; refetch only',
          key,
          firstDifference(entry.result, local),
        )
      }
    } catch (error) {
      if (error instanceof MirrorBudgetError) {
        this.#goRefetchOnly(error)
        return
      }
      markOff(entry)
      this.#lastVerifyNote = `${key} error ${String(error)}`.slice(0, 300)
      console.log('[preview-hub] local evaluation unsupported; refetch only', key, String(error))
    }
  }

  /**
   * After mirror mutations: re-evaluate the trusted queries whose results name an edited
   * document, and publish the ones that changed. Every other trusted query is re-evaluated
   * {@link REST_DELAY_MS} after edits stop: some are slow (the Makers list takes ~600 ms of CPU),
   * and running them now would make the tab's refresh requests, ~100 ms later, wait behind them.
   * The Live API sweep checks them against Sanity too.
   */
  async #flushLocal() {
    const started = Date.now()
    const edited = this.#editedDocs
    this.#editedDocs = new Set()

    const evaluated: string[] = []
    for (const [key, entry] of this.#entries) {
      if (entry.local !== 'ok') continue
      if (!entry.docs.some((id) => edited.has(id))) {
        this.#restPending.add(key)
        continue
      }
      evaluated.push(key)
      this.#restPending.delete(key)
      // Each result goes out as soon as it is ready, not after the slowest query.
      if (await this.#reevaluate(key, entry)) await this.#publish([key], 'local')
    }
    this.#lastLocalFlush = {
      queuedMs: started - this.#lastMutationAt,
      firstMs: Date.now() - started,
      evaluated,
    }

    if (this.#restTimer) clearTimeout(this.#restTimer)
    this.#restTimer = setTimeout(() => {
      this.#restTimer = null
      this.#queue('local', () => this.#flushRest())
    }, REST_DELAY_MS)
  }

  /** Re-evaluate the trusted queries the last edits did not name directly. */
  async #flushRest() {
    const keys = [...this.#restPending]
    this.#restPending.clear()
    const changed: string[] = []
    for (const key of keys) {
      const entry = this.#entries.get(key)
      if (!entry || entry.local !== 'ok') continue
      // `groq-js` runs as one long chain of microtasks; yield between queries so requests and
      // stream writes are not held until every evaluation is done.
      await yieldToEventLoop()
      if (await this.#reevaluate(key, entry)) changed.push(key)
    }
    await this.#publish(changed, 'rest')
  }

  /** Evaluate one trusted query locally and store it. Returns whether its result changed. */
  async #reevaluate(key: string, entry: Entry): Promise<boolean> {
    try {
      const result = await this.#evaluateLocal(entry)
      return await this.#store(key, entry.query, entry.params, result)
    } catch (error) {
      markOff(entry)
      console.warn('[preview-hub] local evaluation failed', key, error)
      return false
    }
  }

  #restPending = new Set<string>()
  #restTimer: ReturnType<typeof setTimeout> | null = null
  #lastLocalFlush: unknown = null

  async #fetchSanity(query: string, params: QueryParams): Promise<QueryResponse> {
    const url = this.#sanityUrl('query')
    url.searchParams.set('perspective', this.#perspective)
    url.searchParams.set('returnQuery', 'false')
    // Ask for results at least as new as the last Live event this hub has seen.
    if (this.#lastEventId) url.searchParams.set('lastLiveEventId', this.#lastEventId)
    return this.#post(url, query, params)
  }

  /**
   * {@link #fetchSanity} for a first read: retried on a 429, a 5xx or a network error, but only
   * within {@link LOAD_MAX_WAIT_MS}, since a page waits on it.
   */
  async #fetchSanityRetrying(query: string, params: QueryParams): Promise<QueryResponse> {
    let waited = 0
    for (let attempt = 0; ; attempt++) {
      const paused = this.#sanityPausedUntil - Date.now()
      if (paused > 0) {
        if (waited + paused > LOAD_MAX_WAIT_MS) throw new Error('Sanity asked the hub to wait')
        waited += paused
        await sleep(paused)
      }
      try {
        return await this.#fetchSanity(query, params)
      } catch (error) {
        const delay = this.#retryDelay(error, attempt)
        if (attempt >= LOAD_RETRIES || delay === null || waited + delay > LOAD_MAX_WAIT_MS) {
          throw error
        }
        waited += delay
        await sleep(delay)
      }
    }
  }

  /** Sanity answered 429 (or 503) with `Retry-After`: no request goes out before this. */
  #sanityPausedUntil = 0

  /**
   * How long to wait before retrying a failed Sanity request, or `null` when retrying cannot help
   * (a 4xx other than 429, the mirror's budget). Records a `Retry-After` for every request.
   */
  #retryDelay(error: unknown, attempt: number): number | null {
    if (error instanceof MirrorBudgetError) return null
    if (error instanceof SanityHttpError) {
      if (error.status !== 429 && error.status < 500) return null
      if (error.retryAfterMs !== null) {
        const until = Date.now() + Math.min(error.retryAfterMs, MAX_RETRY_AFTER_MS)
        this.#sanityPausedUntil = Math.max(this.#sanityPausedUntil, until)
      }
    }
    return Math.max(RETRY_BASE_DELAY_MS * 2 ** attempt, this.#sanityPausedUntil - Date.now())
  }

  /**
   * Raw perspective (published, drafts and versions as stored), for the mirror. With `maxBytes`
   * (the bulk load), the body is measured as it arrives and given up past the budget, before it
   * is parsed.
   */
  async #fetchRaw(
    query: string,
    params: QueryParams = {},
    options?: RawFetchOptions,
  ): Promise<unknown> {
    const url = this.#sanityUrl('query')
    url.searchParams.set('perspective', 'raw')
    url.searchParams.set('returnQuery', 'false')
    if (!options) return (await this.#post(url, query, params)).result
    const bulk = options.kind !== 'manifest'
    try {
      const {result, bytes} = await this.#post(url, query, params, {
        maxBytes: options.maxBytes || Infinity,
        timeoutMs: BULK_TIMEOUT_MS,
      })
      if (bulk) this.#mirrorBytes = bytes ?? null
      return result
    } catch (error) {
      if (error instanceof MirrorBudgetError && bulk) this.#mirrorBytes = error.bytes
      throw error
    }
  }

  async #post(
    url: URL,
    query: string,
    params: QueryParams,
    options: {maxBytes?: number; timeoutMs?: number} = {},
  ): Promise<QueryResponse & {bytes?: number}> {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.env.SANITY_API_READ_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({query, params}),
      signal: AbortSignal.timeout(options.timeoutMs ?? QUERY_TIMEOUT_MS),
    })
    if (!response.ok) {
      throw new SanityHttpError(
        response.status,
        parseRetryAfter(response.headers.get('retry-after')),
        (await response.text()).slice(0, 500),
      )
    }
    if (options.maxBytes === undefined) {
      const text = await response.text()
      this.#startup.sanityBytes += text.length
      return JSON.parse(text) as QueryResponse
    }
    const {text, bytes} = await readLimited(response, options.maxBytes)
    this.#startup.sanityBytes += bytes
    return {...(JSON.parse(text) as QueryResponse), bytes}
  }

  #sanityUrl(path: string): URL {
    const {SANITY_PROJECT_ID, SANITY_DATASET, SANITY_API_VERSION} = this.env
    return new URL(
      `https://${SANITY_PROJECT_ID}.api.sanity.io/v${SANITY_API_VERSION}/data/${path}/${SANITY_DATASET}`,
    )
  }

  #ensureUpstream() {
    if (this.#upstream) return
    const controller = new AbortController()
    const listener = new AbortController()
    controller.signal.addEventListener('abort', () => listener.abort())
    this.#upstream = controller
    this.#listener = listener
    this.#welcome = deferred()
    // Refetch-only already (the mirror's load was given up): `/listen` would serve nothing.
    if (!this.#refetchOnly) void this.#followListener(listener.signal)
    void this.#followLive(controller.signal)

    this.#idleTimer ??= setInterval(() => this.#checkIdle(), IDLE_CHECK_MS)
  }

  /**
   * Keep one Server-Sent Events stream from Sanity open until `signal` aborts, reconnecting with
   * exponential backoff. `onEvent` returns `false` to drop the connection and reconnect; an event
   * it fails on (malformed JSON) is skipped. A connection with no bytes for `stallMs`, keepalive
   * comments included, is dropped and reconnected: a stream that died without closing would
   * otherwise leave the hub serving stale results for good.
   */
  async #follow(
    name: string,
    signal: AbortSignal,
    stallMs: number,
    connect: () => {url: URL; headers?: Record<string, string>},
    onEvent: (event: SseEvent) => boolean | void,
  ) {
    let backoff = RECONNECT_MIN_MS
    const status = (this.#streamStatus[name] = {
      connects: 0,
      events: 0,
      stalls: 0,
      skipped: 0,
      error: '',
    })
    while (!signal.aborted) {
      const connection = new AbortController()
      const abort = () => connection.abort()
      signal.addEventListener('abort', abort)
      let lastByteAt = Date.now()
      let connectedAt = 0
      let stalled = false
      const watchdog = setInterval(
        () => {
          if (Date.now() - lastByteAt < stallMs) return
          stalled = true
          connection.abort()
        },
        Math.min(STALL_CHECK_MS, stallMs),
      )
      try {
        status.connects++
        const {url, headers} = connect()
        const response = await fetch(url, {
          headers: {
            authorization: `Bearer ${this.env.SANITY_API_READ_TOKEN}`,
            accept: 'text/event-stream',
            // Uncompressed: a compressed event stream can be held in the decompressor
            // until more bytes arrive, delaying each event until the next one.
            'accept-encoding': 'identity',
            ...headers,
          },
          signal: connection.signal,
        })
        if (!response.ok || !response.body) {
          throw new Error(`HTTP ${response.status} ${(await response.text()).slice(0, 200)}`)
        }
        connectedAt = lastByteAt = Date.now()
        for await (const event of parseSse(response.body, () => (lastByteAt = Date.now()))) {
          status.events++
          if (event.event === 'channelError') status.error = event.data.slice(0, 200)
          let verdict: boolean | void
          try {
            verdict = onEvent(event)
          } catch (error) {
            status.skipped++
            status.error = `skipped ${event.event} event: ${String(error)}`.slice(0, 200)
            console.warn(`[preview-hub] ${name} event skipped`, error)
            continue
          }
          if (verdict === false) break
        }
      } catch (error) {
        if (signal.aborted) return
        if (stalled) status.stalls++
        status.error = stalled
          ? `stalled: no bytes for ${stallMs / 1000} s`
          : String(error).slice(0, 200)
        console.warn(`[preview-hub] ${name} stream failed`, stalled ? status.error : error)
      } finally {
        clearInterval(watchdog)
        signal.removeEventListener('abort', abort)
        // Release the connection after a clean end or a dropped stream.
        connection.abort()
      }
      if (signal.aborted) return
      if (connectedAt && Date.now() - connectedAt >= STABLE_CONNECTION_MS) {
        backoff = RECONNECT_MIN_MS
      }
      await sleep(backoff)
      backoff = Math.min(backoff * 2, RECONNECT_MAX_MS)
    }
  }

  /** Fast path: `/listen` mutation results, applied to the mirror as soon as they commit. */
  #followListener(signal: AbortSignal) {
    let connected = false
    return this.#follow(
      'Listener',
      signal,
      LISTENER_STALL_MS,
      () => {
        const url = this.#sanityUrl('listen')
        url.searchParams.set('query', this.#mirror.listenQuery)
        url.searchParams.set('includeResult', 'true')
        url.searchParams.set('visibility', 'transaction')
        url.searchParams.set('includeAllVersions', 'true')
        url.searchParams.set('tag', 'preview-hub')
        return {url}
      },
      (event) => {
        if (event.event === 'welcome') {
          // The listener cannot replay what it missed while disconnected: start the mirror
          // over and re-verify every query against Sanity.
          if (connected) this.#resetLocal()
          connected = true
          this.#welcome.resolve()
        } else if (event.event === 'mutation') {
          const {documentId, transition, result, timestamp} = JSON.parse(event.data) as {
            documentId: string
            transition: string
            result?: {_id: string; _type?: string}
            timestamp?: string
          }
          // A save, applied now or (while the mirror loads) held and applied after the load.
          this.#savedAt.set(baseId(documentId), Date.now())
          if (this.#mirror.apply(documentId, result, transition, timestamp)) {
            this.#lastMutationAt = Date.now()
            this.#changedAt.set(baseId(documentId), this.#lastMutationAt)
            this.#editedDocs.add(baseId(documentId))
            this.#scheduleLocal()
          }
        } else if (['reconnect', 'disconnect', 'channelError'].includes(event.event)) {
          if (event.event === 'channelError') {
            console.warn('[preview-hub] Listener channel error', event.data)
          }
          return false
        }
      },
    )
  }

  /** Authority: Live Content API sync tags, ~1 s after each write; replays from its event ID. */
  #followLive(signal: AbortSignal) {
    return this.#follow(
      'Live Content API',
      signal,
      LIVE_STALL_MS,
      () => {
        const url = this.#sanityUrl('live/events')
        url.searchParams.set('includeDrafts', 'true')
        return {
          url,
          headers: this.#lastEventId ? {'last-event-id': this.#lastEventId} : undefined,
        }
      },
      (event) => {
        if (event.id) this.#lastEventId = event.id
        if (event.event === 'message') {
          const {tags} = JSON.parse(event.data) as {tags?: string[]}
          if (tags?.length) this.#onTags(tags)
        } else if (event.event === 'restart') {
          // The API lost track of what changed: refetch everything held.
          this.#onTags([...this.#byTag.keys()])
        } else if (event.event === 'reconnect' || event.event === 'goaway') {
          // `goaway`: Sanity refused the connection (a connection limit, or shutting down).
          return false
        }
      },
    )
  }

  /**
   * Unsaved Studio edits (LF-INIT-21): the `live-edit` Studio plugin posts the open document's
   * form value through the storefront. It shows in the mirror until the saved document catches
   * up or it goes stale, and trusted queries re-evaluate at once.
   */
  async #applyOverlay(doc: {_id: string; _type?: string}, seq: number): Promise<boolean> {
    this.#touch()
    this.#ensureUpstream()
    // Refetch-only: there is no mirror to show the edit in; the saved draft still arrives.
    if (!(await this.#mirrorReady())) return false
    if (!this.#mirror.overlay(doc, seq)) return false
    this.#lastMutationAt = Date.now()
    const base = baseId(doc._id)
    this.#changedAt.set(base, this.#lastMutationAt)
    this.#editedDocs.add(base)
    this.#flushLocalNow()
    // Queries of this document not trusted yet: verify them now rather than after reads pause
    // (an editor is waiting), so the edit shows locally instead of after the next save.
    const untrusted: string[] = []
    for (const [key, entry] of this.#entries) {
      if (!entry.docs.includes(base)) continue
      if (entry.local === 'unknown' || (entry.local === 'off' && Date.now() >= entry.retryAt)) {
        untrusted.push(key)
      }
    }
    if (untrusted.length) this.#verifyNow(untrusted)
    this.#overlayTimer ??= setInterval(() => {
      for (const base of this.#mirror.expireOverlays(OVERLAY_TTL_MS)) this.#editedDocs.add(base)
      if (this.#editedDocs.size) this.#scheduleLocal()
      if (!this.#mirror.overlayCount && this.#overlayTimer) {
        clearInterval(this.#overlayTimer)
        this.#overlayTimer = null
      }
    }, 1_000)
    return true
  }

  #overlayTimer: ReturnType<typeof setInterval> | null = null

  #verifyPending = new Set<string>()
  #verifyTimer: ReturnType<typeof setTimeout> | null = null

  /** Verify these queries on the verify chain's next turn, without waiting for reads to pause. */
  #verifyNow(keys: string[]) {
    for (const key of keys) this.#verifyPending.delete(key)
    this.#queue('verify', async () => {
      for (const key of keys) {
        await yieldToEventLoop()
        await this.#verify(key)
      }
    })
  }

  /** Verify pending queries once reads have paused for VERIFY_DELAY_MS, yielding between them. */
  #scheduleVerify() {
    if (this.#verifyTimer) clearTimeout(this.#verifyTimer)
    this.#verifyTimer = setTimeout(() => {
      this.#verifyTimer = null
      const keys = [...this.#verifyPending]
      this.#verifyPending.clear()
      this.#queue('verify', async () => {
        for (const key of keys) {
          await yieldToEventLoop()
          await this.#verify(key)
        }
      })
    }, VERIFY_DELAY_MS)
  }

  #resetLocal() {
    this.#mirror.clear()
    for (const [key, entry] of this.#entries) {
      entry.local = 'unknown'
      entry.mismatches = 0
      entry.retryAt = 0
      this.#verifyPending.add(key)
    }
    this.#scheduleVerify()
  }

  #localQueued = false

  /**
   * Re-evaluate on the local chain's next turn, with no timer: an editor is typing, and on Workers
   * a Durable Object's timers can fire late. Listener mutations keep {@link #scheduleLocal},
   * which coalesces a save's burst of documents.
   */
  #flushLocalNow() {
    if (this.#localQueued) return
    this.#localQueued = true
    this.#queue('local', async () => {
      this.#localQueued = false
      await this.#flushLocal()
    })
  }

  #scheduleLocal() {
    if (this.#localTimer) return
    this.#localTimer = setTimeout(() => {
      this.#localTimer = null
      this.#queue('local', () => this.#flushLocal())
    }, LOCAL_DELAY_MS)
  }

  #onTags(tags: string[]) {
    this.#recentEvents.push({at: Date.now(), tags})
    if (this.#recentEvents.length > RECENT_EVENTS) this.#recentEvents.shift()

    for (const tag of tags) this.#pendingTags.add(tag)
    if (this.#flushTimer) return
    this.#flushTimer = setTimeout(() => {
      this.#flushTimer = null
      this.#queue('sweep', () => this.#flush())
    }, FLUSH_DELAY_MS)
  }

  /** Refetch the results a Live event's sync tags name, from Sanity. */
  async #flush() {
    const tags = [...this.#pendingTags]
    this.#pendingTags.clear()

    const keys = new Set<string>()
    for (const tag of tags) for (const key of this.#byTag.get(tag) ?? []) keys.add(key)
    if (!keys.size) return
    await this.#refetch([...keys], 0)
  }

  /** Keys with a failed refetch waiting to be retried (see {@link REFETCH_RETRIES}). */
  #retrying = new Set<string>()

  /**
   * Refetch held results from Sanity, {@link REFETCH_CONCURRENCY} at a time, and publish the ones
   * that changed. A failure that may pass is retried later while the held result is still served;
   * `attempt` counts the tries so far.
   */
  async #refetch(keys: string[], attempt: number) {
    // Every matching result is refetched, locally evaluated or not. In production `/listen`
    // events sometimes reach the hub late (2026-11-23), so this refetch is what bounds an
    // update at ~1.4 s when the fast path is held up.
    const changed: string[] = []
    const failed: string[] = []
    const paused: string[] = []
    let delay = 0
    await eachLimited(keys, REFETCH_CONCURRENCY, async (key) => {
      const entry = this.#entries.get(key)
      if (!entry) return
      // A retry is already due, and will fetch the latest result.
      if (attempt === 0 && this.#retrying.has(key)) return
      // The refetch lacks unsaved edits; applying it would flicker the page back mid-typing.
      if (entry.local === 'ok' && this.#mirror.overlaid(entry.docs)) return
      // Sanity asked for a pause (429): wait it out without a request, and without a try.
      const wait = this.#sanityPausedUntil - Date.now()
      if (wait > 0) {
        paused.push(key)
        delay = Math.max(delay, wait)
        return
      }
      try {
        const startedAt = Date.now()
        const response = await this.#fetchSanity(entry.query, entry.params)
        // The mirror moved on while Sanity answered, or just before: its local result, already
        // pushed, is newer than Sanity's answer. Ask Sanity again once the documents settle.
        if (entry.local === 'ok' && this.#changedSince(entry.docs, startedAt - SETTLE_MS)) {
          this.#refetchLater(entry.tags)
          return
        }
        const didChange = await this.#store(
          key,
          entry.query,
          entry.params,
          response.result,
          response.syncTags,
          startedAt,
        )
        if (didChange) changed.push(key)
      } catch (error) {
        const retryIn = this.#retryDelay(error, attempt)
        if (retryIn !== null && attempt < REFETCH_RETRIES) {
          console.warn('[preview-hub] refetch failed; retrying', key, String(error))
          failed.push(key)
          delay = Math.max(delay, retryIn)
          return
        }
        // Drop the entry so the next read refetches instead of serving stale data.
        console.warn('[preview-hub] refetch failed', key, error)
        this.#unindex(key, entry.tags)
        this.#entries.delete(key)
        changed.push(key)
      }
    })
    if (paused.length) this.#retryLater(paused, attempt, delay)
    if (failed.length) this.#retryLater(failed, attempt + 1, delay)
    await this.#publish(changed, 'sweep')
  }

  #retryLater(keys: string[], attempt: number, delay: number) {
    for (const key of keys) this.#retrying.add(key)
    setTimeout(() => {
      for (const key of keys) this.#retrying.delete(key)
      this.#queue('sweep', () => this.#refetch(keys, attempt))
    }, delay)
  }

  /** Whether any of these base IDs changed in the mirror after `since`. */
  #changedSince(ids: string[], since: number): boolean {
    return ids.some((id) => (this.#changedAt.get(id) ?? 0) > since)
  }

  /** Refetch these tags' results once {@link SETTLE_MS} has passed. */
  #refetchLater(tags: string[]) {
    setTimeout(() => {
      for (const tag of tags) this.#pendingTags.add(tag)
      if (this.#flushTimer) return
      this.#flushTimer = setTimeout(() => {
        this.#flushTimer = null
        this.#queue('sweep', () => this.#flush())
      }, FLUSH_DELAY_MS)
    }, SETTLE_MS)
  }

  async #publish(changed: string[], source: 'local' | 'rest' | 'sweep') {
    if (!changed.length) return
    const chunk: PreviewInvalidation = {keys: changed.sort(), at: Date.now(), source}
    const seq = ++this.#seq
    this.#log.push({seq, chunk})
    if (this.#log.length > LOG_SIZE) this.#log.shift()

    // Push to WebSockets at once, with the new results, then wake the waiting long polls.
    if (!this.#sockets.size) {
      for (const wake of [...this.#waiters]) wake()
      return
    }
    const message = JSON.stringify({
      cursor: `${this.#epoch}:${seq}`,
      events: [{...chunk, ...this.#payload(changed, {bytes: MAX_MESSAGE_PUSH_BYTES})}],
    })
    for (const socket of this.#sockets) {
      try {
        socket.send(message)
      } catch {
        this.#sockets.delete(socket)
      }
    }
    for (const wake of [...this.#waiters]) wake()
  }

  /**
   * The current results (each under {@link MAX_PUSH_BYTES}) and labels of changed keys. Results
   * are taken out of `budget`, shared by the events of one message; a key it has no room for goes
   * without its result, and the tab refetches it.
   */
  #payload(
    keys: string[],
    budget: {bytes: number},
  ): Required<Pick<PreviewInvalidation, 'results' | 'labels'>> {
    const results: Record<string, unknown> = {}
    const labels: Record<string, string[]> = {}
    for (const key of keys) {
      const names = this.#labels.get(key)
      if (names?.size) labels[key] = [...names]
      const entry = this.#entries.get(key)
      if (!entry) continue
      const bytes = utf8Length(JSON.stringify(entry.result ?? null))
      if (bytes > MAX_PUSH_BYTES || bytes > budget.bytes) continue
      results[key] = entry.result ?? null
      budget.bytes -= bytes
    }
    return {results, labels}
  }

  /**
   * Logged events (keys alone) with payloads, for a tab catching up. Each key's current result
   * and labels go on the last event that names it: a tab applies events in order, and a later
   * event supersedes an earlier one. The log's events are not modified.
   */
  #withPayloads(message: EventsMessage): EventsMessage {
    const seen = new Set<string>()
    const events: PreviewInvalidation[] = []
    // From the newest event back, so the budget goes to the latest changes first.
    const budget = {bytes: MAX_MESSAGE_PUSH_BYTES}
    for (let i = message.events.length - 1; i >= 0; i--) {
      const event = message.events[i]
      const keys = event.keys.filter((key) => !seen.has(key))
      for (const key of keys) seen.add(key)
      events.unshift({...event, ...this.#payload(keys, budget)})
    }
    return {...message, events}
  }

  #touch() {
    this.#lastActive = Date.now()
  }

  #checkIdle() {
    const now = Date.now()
    for (const [id, at] of this.#changedAt) {
      if (now - at > CHANGED_AT_TTL_MS) this.#changedAt.delete(id)
    }
    for (const [id, at] of this.#savedAt) {
      if (now - at > CHANGED_AT_TTL_MS) this.#savedAt.delete(id)
    }
    this.#trimLabels()
    if (this.#polling > 0 || this.#sockets.size > 0 || now - this.#lastActive < IDLE_MS) {
      return
    }

    this.#upstream?.abort()
    this.#upstream = null
    this.#listener = null
    if (this.#idleTimer) clearInterval(this.#idleTimer)
    this.#idleTimer = null
    this.#entries.clear()
    this.#byTag.clear()
    this.#labels.clear()
    this.#changedAt.clear()
    this.#savedAt.clear()
    this.#verifyOnFetch.clear()
    this.#mirror.clear()
  }
}

/**
 * Stop trusting a query's local evaluation (it differed from Sanity's result, or failed), and
 * back off before checking it again: {@link RETRY_BASE_MS}, doubling per miss.
 */
function markOff(entry: Entry) {
  entry.local = 'off'
  entry.mismatches++
  entry.retryAt = Date.now() + Math.min(RETRY_BASE_MS * 2 ** (entry.mismatches - 1), RETRY_MAX_MS)
}

/**
 * Base IDs of every `_id` and `_ref` anywhere in a result, plus every string in the params
 * (`getSections({ id })` returns no `_id` of its own). A param that is not a document ID only
 * adds a name the mirror marks as missing.
 */
function documentIds(result: unknown, params: QueryParams): string[] {
  const found = new Set<string>()
  const walk = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item)
    } else if (value && typeof value === 'object') {
      for (const [field, child] of Object.entries(value)) {
        if ((field === '_id' || field === '_ref') && typeof child === 'string') {
          found.add(baseId(child))
        } else {
          walk(child)
        }
      }
    }
  }
  walk(result)

  const walkParams = (value: unknown) => {
    if (typeof value === 'string') found.add(baseId(value))
    else if (Array.isArray(value)) value.forEach(walkParams)
    else if (value && typeof value === 'object') Object.values(value).forEach(walkParams)
  }
  walkParams(params)
  return [...found]
}

/** The first path where two JSON values differ, for logging why a local result was rejected. */
function firstDifference(a: unknown, b: unknown, path = '$'): string | null {
  if (canonicalJson(a) === canonicalJson(b)) return null
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)])
    for (const key of keys) {
      const diff = firstDifference(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
        `${path}.${key}`,
      )
      if (diff) return diff
    }
  }
  const show = (value: unknown) => JSON.stringify(value)?.slice(0, 80)
  return `${path}: sanity=${show(a)} local=${show(b)}`
}

function deferred(): {promise: Promise<void>; resolve: () => void} {
  let resolve!: () => void
  const promise = new Promise<void>((done) => (resolve = done))
  return {promise, resolve}
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Run `task` over `items`, at most `limit` at a time. */
async function eachLimited<T>(items: T[], limit: number, task: (item: T) => Promise<void>) {
  let next = 0
  const worker = async () => {
    while (next < items.length) await task(items[next++])
  }
  await Promise.all(Array.from({length: Math.min(limit, items.length)}, worker))
}

/** A non-2xx answer from Sanity's query API. */
class SanityHttpError extends Error {
  readonly status: number
  /** From `Retry-After`, or `null` when absent. */
  readonly retryAfterMs: number | null
  constructor(status: number, retryAfterMs: number | null, body: string) {
    super(`Sanity query failed: HTTP ${status} ${body}`)
    this.name = 'SanityHttpError'
    this.status = status
    this.retryAfterMs = retryAfterMs
  }
}

/** A byte count from a Worker var; unset or not a number → `undefined` (the default applies). */
function parseByteCount(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === '') return undefined
  const bytes = Number(value)
  return Number.isFinite(bytes) ? bytes : undefined
}

/**
 * Read a response body as text, giving up with {@link MirrorBudgetError} once it passes
 * `maxBytes` (or announces more in `content-length`), before the whole body is held.
 */
async function readLimited(
  response: Response,
  maxBytes: number,
): Promise<{text: string; bytes: number}> {
  const announced = Number(response.headers.get('content-length'))
  if (announced > maxBytes) {
    await response.body?.cancel()
    throw new MirrorBudgetError(announced, maxBytes)
  }
  if (!response.body) return {text: await response.text(), bytes: 0}
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const parts: string[] = []
  let bytes = 0
  while (true) {
    const {done, value} = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > maxBytes) {
      await reader.cancel()
      throw new MirrorBudgetError(bytes, maxBytes)
    }
    parts.push(decoder.decode(value, {stream: true}))
  }
  parts.push(decoder.decode())
  return {text: parts.join(''), bytes}
}

async function sha256Hex(input: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input)),
  )
  return Array.from(digest.subarray(0, 8), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Stable key for a query and its params. */
function fingerprint(query: string, params: QueryParams): Promise<string> {
  return sha256Hex(JSON.stringify([query, sortKeys(params)]))
}

/**
 * Hash of a result with object keys sorted. Sanity returns keys sorted and `groq-js` in projection
 * order, so a raw `JSON.stringify` would make every local result look different.
 */
function hashJson(value: unknown): Promise<string> {
  return sha256Hex(canonicalJson(value))
}

function canonicalJson(value: unknown): string {
  return (
    JSON.stringify(value, (_key, child: unknown) =>
      child && typeof child === 'object' && !Array.isArray(child)
        ? Object.fromEntries(Object.entries(child).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : child,
    ) ?? 'undefined'
  )
}

function sortKeys(params: QueryParams): QueryParams {
  return Object.fromEntries(Object.entries(params).sort(([a], [b]) => a.localeCompare(b)))
}

/** Header carrying the preview perspective, e.g. `drafts` or `rABC,drafts`. */
const PERSPECTIVE_HEADER = 'x-preview-perspective'

/**
 * Entry point for the storefront's service binding (this Worker has no public URL). It picks the
 * hub for the request's perspective with `getByName()` here, inside this Worker, so the instance
 * can read its perspective from `ctx.id.name`. Through Vite dev's platform proxy, a Durable
 * Object stub reached directly from the storefront arrives without its name.
 *
 * With `PREVIEW_HUB_SECRET` set, a request without it in {@link PREVIEW_HUB_SECRET_HEADER} gets a
 * 401: a second line of defence should the Worker ever get a public route.
 */
export default {
  async fetch(request: Request, env: PreviewHubEnv): Promise<Response> {
    if (
      env.PREVIEW_HUB_SECRET &&
      !(await sameSecret(request.headers.get(PREVIEW_HUB_SECRET_HEADER), env.PREVIEW_HUB_SECRET))
    ) {
      return new Response('Unauthorized', {status: 401})
    }
    const perspective = request.headers.get(PERSPECTIVE_HEADER) ?? 'drafts'
    if (!/^[\w.,-]{1,256}$/.test(perspective) || ['raw', 'published'].includes(perspective)) {
      return new Response('Invalid perspective', {status: 400})
    }
    // With persistence (the default), one instance per perspective: a deploy restarts it with
    // the new code (at once with `code_update_strategy: immediate`, else within its `max_delay`,
    // 300 s by default), and the new code finds the documents it saved. Without, one instance
    // per deployed version, as before: the old one shuts down once idle.
    const name = persistEnabled(env.PREVIEW_HUB_PERSIST)
      ? perspective
      : `${perspective}|${env.CF_VERSION_METADATA.id}`
    return env.PREVIEW_HUB.getByName(name).fetch(request)
  },
}
