import {DurableObject, WorkerEntrypoint} from 'cloudflare:workers'
import {Mirror, baseId, parseTypeList} from './mirror'
import {parseSse, type SseEvent} from './sse'
import {
  HUB_AUTH_HEADER,
  HUB_POLL_TIMEOUT_MIN_MS,
  sha256,
  verifyHubRequest,
  verifyHubToken,
} from '../core/hub-auth'
import {
  assertLinkTtl,
  isPreviewLinkCode,
  type KVNamespaceLike,
  parsePreviewLinkValue,
  previewLinkKey,
} from '../core/preview-links'

/**
 * Realtime preview hub (LF-INIT-20). One instance per preview perspective, addressed by name
 * (`drafts`, or a release stack such as `rABC,drafts`).
 *
 * - Reads: the storefront calls `POST /query` instead of Sanity. Results are held in memory with
 *   their sync tags, so editors on the same page share one Sanity fetch.
 * - Fast path: a local mirror of the documents (`mirror.ts`) follows `/listen` with
 *   `includeResult`, ~50 ms after each write, and re-evaluates held queries with `groq-js`.
 *   A query uses this path only after its local result matched Sanity's exactly.
 *   Refetching instead would not help: Sanity's query API returns a change only ~1 s after the
 *   write, whatever the request (tested 2026-11-23).
 * - Authority: one Live Content API stream (`includeDrafts`) reports changed sync tags ~1 s after
 *   each write. Matching results are refetched from Sanity, which corrects any local result.
 *   (The `invalidate-tags` Sanity Function never fires for draft edits, tested 2026-11-23.)
 * - Downstream: when a result's hash changes, its key is appended to an in-memory log and sent at
 *   once to every tab's WebSocket (`/socket`); tabs that cannot open one long-poll (`/events`).
 *   A tab resumes from its cursor. Nothing here touches Durable Object storage: on Workers, the
 *   output gate holds a Durable Object's outgoing messages until its storage writes are
 *   confirmed, and with a durable log (`agents/streams`) every update reached the tab ~3 s late
 *   (2026-11-23).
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
/** An unsaved document larger than this is ignored; the saved draft still reaches the hub. */
const MAX_OVERLAY_BYTES = 1_000_000

/** Cloudflare Worker bindings and vars for the preview hub worker. */
export interface PreviewHubEnv {
  CF_VERSION_METADATA: {id: string}
  SANITY_PROJECT_ID: string
  SANITY_DATASET: string
  SANITY_API_VERSION: string
  SANITY_API_READ_TOKEN: string
  /**
   * Set it to give the hub a public URL (a route or `workers.dev`) for sites not on Cloudflare.
   * Every request must then be signed by `remotePreviewHub()` with the same secret, or carry a
   * browser token it minted. Unset, the hub trusts every request: keep it reachable only through
   * service bindings.
   */
  PREVIEW_HUB_SECRET?: string
  /**
   * Optional KV namespace for short preview links (`hubLinkStore()` on the site), for sites with
   * no KV of their own (Oxygen, Vercel, Netlify). Without it, `/links/*` answers 503.
   */
  PREVIEW_LINKS?: KVNamespaceLike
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
  #mirror = new Mirror((query, params) => this.#fetchRaw(query, params), {
    onDemandTypes: parseTypeList(this.env.PREVIEW_HUB_ON_DEMAND_TYPES),
    listenExcludedTypes: parseTypeList(this.env.PREVIEW_HUB_LISTEN_EXCLUDED_TYPES),
  })
  #lastMutationAt = 0
  #lastVerifyNote = ''
  /** Upstream stream health, for diagnostics. */
  #streamStatus: Record<string, {connects: number; events: number; error: string}> = {}
  /** Base IDs mutated since the last local flush. */
  #editedDocs = new Set<string>()

  #upstream: AbortController | null = null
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
  }
  /** Changes on every instance start, so a `Last-Event-ID` from before a restart is recognised. */
  #epoch = crypto.randomUUID().slice(0, 8)
  #seq = 0
  #log: {seq: number; chunk: PreviewInvalidation}[] = []

  /** The instance name is `<perspective>|<deployed version id>`; see the default export. */
  get #perspective(): string {
    return (this.ctx.id.name ?? 'drafts').split('|')[0]
  }

  /** Run a GROQ query in this hub's perspective, from memory when the hub already holds it. */
  async query<T = unknown>(query: string, params: QueryParams = {}, label?: string): Promise<T> {
    this.#touch()
    this.#ensureUpstream()
    // Start loading the mirror on the first read, overlapping the network wait with the page.
    if (!this.#mirror.loaded) void this.#mirror.ready().catch(() => {})
    // Reads push verification back until the page load is over.
    if (this.#verifyPending.size) this.#scheduleVerify()

    const key = await fingerprint(query, params)
    if (label) this.#label(key, label)
    const entry = this.#entries.get(key)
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
    return (await pending) as T
  }

  /**
   * - `POST /query` `{ query, params, label? }` → `{ result }`. `label` names the storefront's
   *   remote query reading it; events for the query carry it back. The storefront uses this rather than the
   *   `query()` RPC method because Vite dev's platform proxy cannot carry Durable Object RPC.
   * - `GET /socket` (WebSocket upgrade) → invalidation events, pushed as they happen.
   * - `GET /events` → the same events by long poll, for tabs without a WebSocket.
   * - `GET /stats` → entry counts by local state and timings, for debugging.
   */
  async fetch(request: Request): Promise<Response> {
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
    if (url.pathname === '/stats') {
      const local: Record<LocalState, number> = {unknown: 0, ok: 0, off: 0}
      for (const entry of this.#entries.values()) local[entry.local]++
      return Response.json({
        entries: this.#entries.size,
        local,
        polling: this.#polling,
        sockets: this.#sockets.size,
        mirror: this.#mirror.loaded,
        lastLocalFlush: this.#lastLocalFlush,
        upstream: this.#streamStatus,
        lastVerifyNote: this.#lastVerifyNote,
      })
    }
    if (url.pathname === '/socket') return this.#socket(request)
    if (url.pathname === '/events') return this.#poll(request)
    if (url.pathname === '/overlay' && request.method === 'POST') {
      const {document, seq} = (await request.json()) as {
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
    // The storefront sets this only after checking the editor's live-edit session. A browser
    // cannot send it: without `PREVIEW_HUB_SECRET` this Worker has no public URL, and with it the
    // entry point sets the header from a signed request or token only.
    const edits = request.headers.get(LIVE_EDIT_HEADER) === '1'
    if (!edits) this.#sockets.add(server)
    const close = () => {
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
      server.send(JSON.stringify(message ?? {cursor: `${this.#epoch}:${this.#seq}`, events: []}))
    }
    return new Response(null, {status: 101, webSocket: client} as ResponseInit)
  }

  /** An unsaved Studio edit sent over a live-edit socket: `{ document, seq }`, a draft. */
  async #receiveEdit(data: string) {
    if (data.length > MAX_OVERLAY_BYTES || this.#perspective !== 'drafts') return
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
    const search = new URL(request.url).searchParams
    const after = search.get('after')
    const json = (body: unknown) =>
      Response.json(body, {headers: {'cache-control': 'no-store, no-transform'}})
    // A poll through a serverless function must answer before the function's own time limit.
    const asked = Number(search.get('timeout'))
    const timeout = Number.isFinite(asked)
      ? Math.min(POLL_TIMEOUT_MS, Math.max(HUB_POLL_TIMEOUT_MIN_MS, asked))
      : POLL_TIMEOUT_MS

    this.#polling++
    try {
      const deadline = Date.now() + timeout
      while (!request.signal?.aborted) {
        const message = this.#since(after)
        if (message) return json(this.#withPayloads(message))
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
      return json({cursor: after, events: []})
    } finally {
      this.#polling--
      this.#touch()
    }
  }

  async #load(key: string, query: string, params: QueryParams): Promise<unknown> {
    const startedAt = Date.now()
    let response = await this.#fetchSanity(query, params)

    // A Live event that arrived while this fetch was in flight may postdate its result.
    const missed = this.#recentEvents.some(
      (event) =>
        event.at >= startedAt && event.tags.some((tag) => response.syncTags?.includes(tag)),
    )
    if (missed) response = await this.#fetchSanity(query, params)

    await this.#store(key, query, params, response.result, response.syncTags)
    this.#verifyPending.add(key)
    this.#scheduleVerify()
    return response.result
  }

  /** Store a result. Returns whether its hash changed. `tags` defaults to the previous ones. */
  async #store(
    key: string,
    query: string,
    params: QueryParams,
    result: unknown,
    syncTags?: string[],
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
    }
  }

  /** Run hub work one task at a time per chain; the chains run independently. */
  #queue(chain: 'local' | 'sweep' | 'verify', task: () => Promise<void>) {
    this.#chains[chain] = this.#chains[chain].then(task).catch((error) => {
      console.warn(`[preview-hub] ${chain} task failed`, error)
    })
  }

  /** Evaluate a query locally; `null` when the mirror cannot answer it. */
  async #evaluateLocal(entry: Entry): Promise<unknown | null> {
    await this.#mirror.ready()
    await this.#mirror.ensure(entry.docs)
    // Products a page references only through a `*[_type == 'product' && _id in …]` scan.
    await this.#mirror.ensure(this.#mirror.referencesOf(entry.docs))
    let result = await this.#mirror.evaluate(entry.query, entry.params, this.#perspective)
    // The result may now name documents (products) the mirror does not hold yet.
    const ids = documentIds(result, entry.params)
    if (!this.#mirror.covers(ids)) {
      await this.#mirror.ensure(ids)
      result = await this.#mirror.evaluate(entry.query, entry.params, this.#perspective)
    }
    return result
  }

  /** Trust a query's local evaluation only if it reproduces Sanity's result exactly. */
  async #verify(key: string) {
    // Sanity's result lacks unsaved edits, so verifying an overlaid query would always fail.
    const overlaid = this.#entries.get(key)
    if (overlaid && this.#mirror.overlaid(overlaid.docs)) {
      this.#verifyPending.add(key)
      this.#scheduleVerify()
      return
    }
    // Experiment switch: `LOCAL_EVAL = "off"` keeps every query on the Live API refetch path.
    if ((this.env as {LOCAL_EVAL?: string}).LOCAL_EVAL === 'off') return
    const entry = this.#entries.get(key)
    if (!entry || entry.local === 'ok') return
    try {
      const local = await this.#evaluateLocal(entry)
      const matches = (await hashJson(local)) === entry.hash
      // A refetch stored a newer result while this one evaluated: judge that one instead.
      if (this.#entries.get(key) !== entry) {
        this.#verifyPending.add(key)
        this.#scheduleVerify()
        return
      }
      if (matches) {
        entry.local = 'ok'
        entry.mismatches = 0
        entry.retryAt = 0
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

  /** Raw perspective (published, drafts and versions as stored), for the mirror. */
  async #fetchRaw(query: string, params: QueryParams = {}): Promise<unknown> {
    const url = this.#sanityUrl('query')
    url.searchParams.set('perspective', 'raw')
    url.searchParams.set('returnQuery', 'false')
    return (await this.#post(url, query, params)).result
  }

  async #post(url: URL, query: string, params: QueryParams): Promise<QueryResponse> {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.env.SANITY_API_READ_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({query, params}),
    })
    if (!response.ok) {
      throw new Error(`Sanity query failed: HTTP ${response.status} ${await response.text()}`)
    }
    return response.json()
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
    this.#upstream = controller
    void this.#followListener(controller.signal)
    void this.#followLive(controller.signal)

    this.#idleTimer ??= setInterval(() => this.#checkIdle(), IDLE_CHECK_MS)
  }

  /**
   * Keep one Server-Sent Events stream from Sanity open until `signal` aborts, reconnecting with
   * exponential backoff. `onEvent` returns `false` to drop the connection and reconnect.
   */
  async #follow(
    name: string,
    signal: AbortSignal,
    connect: () => {url: URL; headers?: Record<string, string>},
    onEvent: (event: SseEvent) => boolean | void,
  ) {
    let backoff = 1_000
    const status = (this.#streamStatus[name] = {connects: 0, events: 0, error: ''})
    while (!signal.aborted) {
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
          signal,
        })
        if (!response.ok || !response.body) {
          throw new Error(`HTTP ${response.status} ${(await response.text()).slice(0, 200)}`)
        }
        backoff = 1_000
        for await (const event of parseSse(response.body)) {
          status.events++
          if (event.event === 'channelError') status.error = event.data.slice(0, 200)
          if (onEvent(event) === false) break
        }
      } catch (error) {
        if (signal.aborted) return
        status.error = String(error).slice(0, 200)
        console.warn(`[preview-hub] ${name} stream failed`, error)
      }
      if (signal.aborted) return
      await new Promise((resolve) => setTimeout(resolve, backoff))
      backoff = Math.min(backoff * 2, 30_000)
    }
  }

  /** Fast path: `/listen` mutation results, applied to the mirror as soon as they commit. */
  #followListener(signal: AbortSignal) {
    let connected = false
    return this.#follow(
      'Listener',
      signal,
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
        } else if (event.event === 'mutation') {
          const {documentId, transition, result} = JSON.parse(event.data) as {
            documentId: string
            transition: string
            result?: {_id: string; _type?: string}
          }
          if (this.#mirror.loaded && this.#mirror.apply(documentId, result, transition)) {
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
        } else if (event.event === 'reconnect') {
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
    await this.#mirror.ready()
    if (!this.#mirror.overlay(doc, seq)) return false
    this.#lastMutationAt = Date.now()
    this.#changedAt.set(baseId(doc._id), this.#lastMutationAt)
    this.#editedDocs.add(baseId(doc._id))
    this.#flushLocalNow()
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

    // Every matching result is refetched, locally evaluated or not. In production `/listen`
    // events sometimes reach the hub late (2026-11-23), so this refetch is what bounds an
    // update at ~1.4 s when the fast path is held up.
    const changed: string[] = []
    await Promise.all(
      [...keys].map(async (key) => {
        const entry = this.#entries.get(key)
        if (!entry) return
        // The refetch lacks unsaved edits; applying it would flicker the page back mid-typing.
        if (entry.local === 'ok' && this.#mirror.overlaid(entry.docs)) return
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
          )
          if (didChange) changed.push(key)
        } catch (error) {
          // Drop the entry so the next read refetches instead of serving stale data.
          console.warn('[preview-hub] refetch failed', key, error)
          this.#unindex(key, entry.tags)
          this.#entries.delete(key)
          changed.push(key)
        }
      }),
    )
    await this.#publish(changed, 'sweep')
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
      events: [{...chunk, ...this.#payload(changed)}],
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

  /** The current results (under {@link MAX_PUSH_BYTES}) and labels of changed keys. */
  #payload(keys: string[]): Required<Pick<PreviewInvalidation, 'results' | 'labels'>> {
    const results: Record<string, unknown> = {}
    const labels: Record<string, string[]> = {}
    for (const key of keys) {
      const names = this.#labels.get(key)
      if (names?.size) labels[key] = [...names]
      const entry = this.#entries.get(key)
      if (!entry) continue
      const json = JSON.stringify(entry.result ?? null)
      if (json.length <= MAX_PUSH_BYTES) results[key] = entry.result ?? null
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
    for (let i = message.events.length - 1; i >= 0; i--) {
      const event = message.events[i]
      const keys = event.keys.filter((key) => !seen.has(key))
      for (const key of keys) seen.add(key)
      events.unshift({...event, ...this.#payload(keys)})
    }
    return {...message, events}
  }

  #touch() {
    this.#lastActive = Date.now()
  }

  #checkIdle() {
    if (this.#polling > 0 || this.#sockets.size > 0 || Date.now() - this.#lastActive < IDLE_MS) {
      return
    }

    this.#upstream?.abort()
    this.#upstream = null
    if (this.#idleTimer) clearInterval(this.#idleTimer)
    this.#idleTimer = null
    this.#entries.clear()
    this.#byTag.clear()
    this.#labels.clear()
    this.#changedAt.clear()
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

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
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
 * Entry point for the storefront's service binding and, with `PREVIEW_HUB_SECRET`, for sites
 * elsewhere and their browsers. It picks the hub for the request's perspective with
 * `getByName()` here, inside this Worker, so the instance can read its perspective from
 * `ctx.id.name`. Through Vite dev's platform proxy, a Durable Object stub reached directly from
 * the storefront arrives without its name.
 */
export default {
  async fetch(request: Request, env: PreviewHubEnv): Promise<Response> {
    if (!env.PREVIEW_HUB_SECRET) return route(request, env, false)
    const result = await authorize(request, env.PREVIEW_HUB_SECRET)
    return result instanceof Response ? result : route(result.request, env, result.cors)
  },
}

/**
 * The entry point for service bindings once the hub also has a public URL: point the binding at
 * it (`"entrypoint": "PreviewHubBinding"` in the storefront's `services`) and its requests need no
 * signature. Only Workers bound to this one can reach it, never the internet.
 */
export class PreviewHubBinding extends WorkerEntrypoint<PreviewHubEnv> {
  fetch(request: Request): Promise<Response> {
    return route(request, this.env, false)
  }
}

async function route(authorized: Request, env: PreviewHubEnv, cors: boolean): Promise<Response> {
  // Short links aren't per perspective, and never open with a browser token (`TOKEN_PATHS`).
  if (new URL(authorized.url).pathname.startsWith(LINKS_PREFIX)) return links(authorized, env)
  const perspective = authorized.headers.get(PERSPECTIVE_HEADER) ?? 'drafts'
  if (!/^[\w.,-]{1,256}$/.test(perspective) || ['raw', 'published'].includes(perspective)) {
    return new Response('Invalid perspective', {status: 400})
  }
  // One instance per deployed version: an instance with open upstream streams is not
  // restarted on deploy and would keep running the old code. The old instance shuts down
  // once it has had no tabs and no reads for IDLE_MS.
  const response = await env.PREVIEW_HUB.getByName(
    `${perspective}|${env.CF_VERSION_METADATA.id}`,
  ).fetch(authorized)
  if (!cors || response.status === 101) return response
  // A browser token is the credential, not a cookie, so any origin may read the answer.
  const headers = new Headers(response.headers)
  headers.set('access-control-allow-origin', '*')
  return new Response(response.body, {status: response.status, headers})
}

const LINKS_PREFIX = '/links/'

/**
 * Short preview links, for `hubLinkStore()`: `PUT /links/<code>` `{ value, ttlSeconds }` → 204,
 * `GET /links/<code>` → the stored value, or 404. The site checks expiry itself as well; KV's
 * TTL removes old links.
 */
async function links(request: Request, env: PreviewHubEnv): Promise<Response> {
  const code = new URL(request.url).pathname.slice(LINKS_PREFIX.length)
  if (!isPreviewLinkCode(code)) return new Response('Invalid link code', {status: 400})
  const kv = env.PREVIEW_LINKS
  if (!kv) return new Response('No PREVIEW_LINKS binding', {status: 503})
  const key = previewLinkKey(code)
  if (request.method === 'GET') {
    const stored = await kv.get(key, 'json')
    return stored
      ? Response.json(stored, {headers: {'cache-control': 'no-store'}})
      : new Response('Not found', {status: 404})
  }
  if (request.method === 'PUT') {
    const body = (await request.json().catch(() => null)) as {
      value?: unknown
      ttlSeconds?: unknown
    } | null
    const value = parsePreviewLinkValue(body?.value)
    const ttl = body?.ttlSeconds
    if (!value || typeof ttl !== 'number') {
      return new Response('Expected { value, ttlSeconds }', {status: 400})
    }
    try {
      assertLinkTtl(ttl)
    } catch {
      return new Response('Invalid ttlSeconds', {status: 400})
    }
    await kv.put(key, JSON.stringify(value), {expirationTtl: ttl})
    return new Response(null, {status: 204})
  }
  return new Response('Method not allowed', {status: 405})
}

/** Browser tokens open only these: a socket for invalidations or live edits, and the long poll. */
const TOKEN_PATHS = new Set(['/socket', '/events'])

/**
 * Checks a request to a hub with a public URL. A server request is signed over its method, path,
 * perspective, live-edit flag and body; a browser request carries a token naming its
 * perspective. Either way the perspective and live-edit headers the hub sees are the signed
 * ones: a browser can't choose them.
 */
async function authorize(
  request: Request,
  secret: string,
): Promise<Response | {request: Request; cors: boolean}> {
  const url = new URL(request.url)
  const token = url.searchParams.get('token')
  if (token !== null) {
    const claims = TOKEN_PATHS.has(url.pathname) && (await verifyHubToken(secret, token))
    if (!claims) {
      return new Response('Invalid or expired token', {
        status: 401,
        headers: {'access-control-allow-origin': '*'},
      })
    }
    url.searchParams.delete('token')
    const headers = new Headers(request.headers)
    headers.delete(HUB_AUTH_HEADER)
    headers.set(PERSPECTIVE_HEADER, claims.perspective)
    if (claims.liveEdit) headers.set(LIVE_EDIT_HEADER, '1')
    else headers.delete(LIVE_EDIT_HEADER)
    return {request: new Request(url, {method: 'GET', headers, signal: request.signal}), cors: true}
  }

  const body = request.method === 'GET' || request.method === 'HEAD' ? '' : await request.text()
  const ok = await verifyHubRequest(secret, request.headers.get(HUB_AUTH_HEADER), {
    method: request.method,
    path: `${url.pathname}${url.search}`,
    perspective: request.headers.get(PERSPECTIVE_HEADER) ?? 'drafts',
    liveEdit: request.headers.get(LIVE_EDIT_HEADER) === '1',
    bodyHash: await sha256(body),
  })
  if (!ok) return new Response('Unauthorized', {status: 401})
  return {
    request: new Request(url, {
      method: request.method,
      headers: request.headers,
      body: body || undefined,
      signal: request.signal,
    }),
    cors: false,
  }
}
