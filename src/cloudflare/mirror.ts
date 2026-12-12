import {evaluate, parse, type ExprNode} from 'groq-js'
import {useIndexes, type IndexSpec} from './indexes'
import {emulateSanityPruning} from './sanity-compat'

export type Doc = {_id: string; _type?: string; _rev?: string; [field: string]: unknown}
type QueryParams = Record<string, unknown>

/** A perspective's documents, kept current one document at a time. */
interface View {
  stack: {releases: string[]; withDrafts: boolean}
  /** Whether unsaved Studio edits show (see {@link Mirror.evaluate}'s `saved`). */
  overlays: boolean
  /** Base ID → the document the perspective sees, with `_id` set to the base ID. */
  byId: Map<string, Doc>
  /** Rebuilt from `byId` on demand after a change (references only, no copies). */
  docs: Doc[] | null
  byType: Map<string, Doc[]> | null
}

/**
 * Default on-demand types: Shopify-synced types made up ~21 of one dataset's ~22 MB (2026-11-23:
 * 17,235 variants, 2,701 products), and asset documents ~14 of another's 16 MB (2026-12: every
 * uploaded image's metadata, palette and blurhash included). Pages dereference only the assets
 * they show (`asset->`), which the mirror then fetches and keeps current. The mirror holds every
 * other document, and only the products and assets that held results reference.
 */
export const DEFAULT_ON_DEMAND_TYPES = [
  'product',
  'productVariant',
  'sanity.imageAsset',
  'sanity.fileAsset',
]
/** Default types left out of `/listen`. Variants never feed preview queries. */
export const DEFAULT_LISTEN_EXCLUDED_TYPES = ['productVariant']

export interface MirrorOptions {
  /**
   * Types not bulk-loaded: a document of these types is fetched only when a held result
   * references it, then kept current. Defaults to {@link DEFAULT_ON_DEMAND_TYPES}.
   */
  onDemandTypes?: string[]
  /**
   * Types left out of `/listen` (see {@link Mirror.listenQuery}). They are on-demand too, since
   * the mirror could not keep them current. Defaults to {@link DEFAULT_LISTEN_EXCLUDED_TYPES}.
   */
  listenExcludedTypes?: string[]
  /**
   * The bulk load is given up above this many bytes of JSON, and the mirror stays empty
   * ({@link Mirror.state} `over-budget`): the hub then answers from Sanity alone. Defaults to
   * {@link DEFAULT_MAX_BYTES}; `0` or less means no limit.
   */
  maxBytes?: number
  /**
   * Documents saved by an earlier instance (`store.ts`), or `null` when there are none. They are
   * never used as they are: {@link Mirror.ready} first compares their `_rev`s with Sanity's and
   * refetches or drops every one that differs. Throws {@link MirrorBudgetError} when they are over
   * the budget.
   */
  restore?: () => Promise<{docs: Doc[]; bytes: number} | null>
  /** Told of every change to the documents the bulk load covers, so they can be saved. */
  journal?: MirrorJournal
  /** Called when a load completes. */
  onLoaded?: (sync: MirrorSync) => void
}

/**
 * Receives changes to the documents the bulk load covers (not on-demand types, not system
 * documents), so they can be saved for the next instance.
 */
export interface MirrorJournal {
  /** A bulk load's documents: replace everything saved. */
  reset(docs: Doc[]): void
  put(doc: Doc): void
  remove(id: string): void
}

/** How the mirror's last load went, for `/stats`. */
export interface MirrorSync {
  /**
   * `bulk`: every document fetched. `restore`: saved documents revalidated by `_rev`.
   * `restore-reload`: saved documents found too far behind, so every document fetched.
   */
  source: 'bulk' | 'restore' | 'restore-reload'
  /** Documents saved, and of those (or of Sanity's), how many differed, were gone or fetched. */
  stored: number
  changed: number
  removed: number
  fetched: number
  /** `/listen` mutations that arrived during the load, applied after it. */
  buffered: number
  /** Bytes of JSON restored and fetched (a restore only: the raw fetch measures a bulk load). */
  bytes: number
  ms: number
}

/** A revalidation of the loaded mirror against Sanity's `_rev`s, for `/stats`. */
export interface MirrorRevalidation {
  checked: number
  changed: number
  removed: number
  ms: number
  at: number
}

/**
 * Default budget for the bulk load. A Worker isolate has 128 MB, shared by the Durable Objects it
 * hosts, and parsed documents take several times their JSON size: 16 MB of JSON leaves room for
 * the views, held results and a second perspective instance in the same isolate.
 */
export const DEFAULT_MAX_BYTES = 16_000_000

/**
 * Thrown by the raw fetch when the bulk load would exceed the mirror's budget. `bytes` is how much
 * had arrived when the load was given up (or the announced `content-length`).
 */
export class MirrorBudgetError extends Error {
  readonly bytes: number
  readonly maxBytes: number
  constructor(bytes: number, maxBytes: number) {
    super(`Mirror bulk load exceeds ${maxBytes} bytes (${bytes} read)`)
    this.name = 'MirrorBudgetError'
    this.bytes = bytes
    this.maxBytes = maxBytes
  }
}

/**
 * Options for the bulk load's raw fetch: give up (with {@link MirrorBudgetError}) above
 * `maxBytes` (`0`: no limit).
 */
export interface RawFetchOptions {
  maxBytes?: number
  /** `manifest`: a `{_id, _rev}` list, not the mirror's documents (not counted as its size). */
  kind?: 'bulk' | 'manifest'
}

export type RawFetch = (
  query: string,
  params?: QueryParams,
  options?: RawFetchOptions,
) => Promise<unknown>

/** `idle` before the first load, `over-budget` when the bulk load was given up. */
export type MirrorState = 'idle' | 'loading' | 'loaded' | 'over-budget'

/**
 * Base IDs remembered as missing. String params (a slug, a search term) land here too, so the set
 * is cleared when it grows past this; a cleared name costs one more fetch when it is next seen.
 */
const MAX_MISSING = 10_000
/** `/listen` mutations held while the mirror loads; past this the load is revalidated instead. */
const MAX_BUFFERED = 5_000
/** Changed documents fetched per request when revalidating. */
const FETCH_BATCH = 500
/**
 * A restore with more than this share of its documents changed (and more than
 * {@link RELOAD_MIN_CHANGED}) fetches everything at once instead of in batches.
 */
const RELOAD_RATIO = 0.5
const RELOAD_MIN_CHANGED = 200
/**
 * `/listen` delivers a write about a second before Sanity's query API shows it (2026-11-23). A
 * revalidation leaves alone documents `/listen` changed this recently before its manifest was
 * asked for: they are newer than the manifest.
 */
const LISTEN_LEAD_MS = 5_000
/** How long `/listen` change times are kept for {@link LISTEN_LEAD_MS}. */
const APPLIED_AT_TTL_MS = 10 * 60_000

/** Parse a comma-separated type list (a Worker var). Unset → `undefined`, so defaults apply. */
export function parseTypeList(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined
  return value
    .split(',')
    .map((type) => type.trim())
    .filter(Boolean)
}

/** `*[...]` over documents not of these types, leaving out system documents (`_.`). */
function filterQuery(excluded: string[]): string {
  const system = '!(_id in path("_.**"))'
  return excluded.length
    ? `*[!(_type in ${JSON.stringify(excluded)}) && ${system}]`
    : `*[${system}]`
}

/** Strip the `drafts.` or `versions.<release>.` prefix so every variant maps to one ID. */
export function baseId(id: string): string {
  return id.replace(/^drafts\./, '').replace(/^versions\.[^.]+\./, '')
}

/**
 * A local copy of the documents preview queries read (raw: published, `drafts.` and
 * `versions.` IDs), kept current from `/listen` mutation results. It evaluates GROQ with
 * `groq-js` against a perspective view built here, since `groq-js` has no perspectives.
 *
 * Production CPU is much slower than a laptop (2026-11-23: rebuilding the view took 0.2–0.55 s and
 * a page query with a product scan ~3 s), so views update one document at a time, and scans
 * filtered by `_type` or `_id` read precomputed lists instead of every document (`indexes.ts`).
 */
export class Mirror {
  #docs = new Map<string, Doc>()
  /** Base ID → release name → version document. */
  #versions = new Map<string, Map<string, Doc>>()
  /** Base IDs of on-demand documents the mirror tracks. */
  #tracked = new Set<string>()
  /** Base IDs known not to exist, so they are not fetched again for every evaluation. */
  #missing = new Set<string>()
  /**
   * Unsaved Studio edits (LF-INIT-21), keyed by draft or version ID. They sit above the saved
   * document until the saved content catches up, or until they go stale.
   */
  #overlays = new Map<string, {doc: Doc; seq: number; at: number}>()
  #trees = new Map<string, {tree: ExprNode; indexes: IndexSpec[]}>()
  #views = new Map<string, View>()
  #ready: Promise<void> | null = null
  #fetchRaw: RawFetch
  #loaded = false
  #maxBytes: number
  #overBudget: MirrorBudgetError | null = null
  #onDemandTypes: Set<string>
  #baseQuery: string
  #restore: MirrorOptions['restore']
  #journal: MirrorJournal | undefined
  #onLoaded: MirrorOptions['onLoaded']
  /** `/listen` mutations that arrived while loading, or `null` when not loading. */
  #buffer:
    {documentId: string; result: Doc | undefined; transition: string; timestamp?: string}[] | null =
    null
  #bufferOverflow = false
  /** When `/listen` last changed each document (raw ID), for {@link revalidate}. */
  #appliedAt = new Map<string, number>()
  /** Bumped by {@link clear}, so a load or revalidation that was in flight changes nothing. */
  #generation = 0
  #lastSync: MirrorSync | null = null
  #lastRevalidation: MirrorRevalidation | null = null
  /** `/listen` filter: everything the mirror can hold. */
  readonly listenQuery: string

  constructor(fetchRaw: RawFetch, options: MirrorOptions = {}) {
    this.#fetchRaw = fetchRaw
    this.#maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
    const excluded = options.listenExcludedTypes ?? DEFAULT_LISTEN_EXCLUDED_TYPES
    this.#onDemandTypes = new Set([
      ...(options.onDemandTypes ?? DEFAULT_ON_DEMAND_TYPES),
      ...excluded,
    ])
    this.#baseQuery = filterQuery([...this.#onDemandTypes])
    this.listenQuery = filterQuery(excluded)
    this.#restore = options.restore
    this.#journal = options.journal
    this.#onLoaded = options.onLoaded
  }

  /** The bulk load's query: which documents the mirror holds (and a journal saves). */
  get loadQuery(): string {
    return this.#baseQuery
  }

  /** How the last load went; `null` before the first. */
  get lastSync(): MirrorSync | null {
    return this.#lastSync
  }

  get lastRevalidation(): MirrorRevalidation | null {
    return this.#lastRevalidation
  }

  /**
   * Whether the last load could not apply every `/listen` mutation that arrived meanwhile (too
   * many), so it should be {@link revalidate}d.
   */
  get needsRevalidation(): boolean {
    return this.#bufferOverflow
  }

  /** A document the bulk load covers, and so one a journal saves. */
  #persistable(doc: Doc): boolean {
    return !this.#onDemand(doc._type) && !doc._id.startsWith('_.')
  }

  #onDemand(type: string | undefined): boolean {
    return type !== undefined && this.#onDemandTypes.has(type)
  }

  get loaded(): boolean {
    return this.#loaded
  }

  get state(): MirrorState {
    if (this.#overBudget) return 'over-budget'
    if (this.#loaded) return 'loaded'
    return this.#ready ? 'loading' : 'idle'
  }

  /** The bulk load's budget in bytes (`0`: none). */
  get maxBytes(): number {
    return this.#maxBytes > 0 ? this.#maxBytes : 0
  }

  /** Why the bulk load was given up, while {@link state} is `over-budget`. */
  get overBudget(): MirrorBudgetError | null {
    return this.#overBudget
  }

  /**
   * Load every document not of an on-demand type once: from the saved documents when there are
   * some (revalidated against Sanity's `_rev`s first), else from Sanity. Concurrent callers share
   * one load. `/listen` mutations that arrive meanwhile are applied after it, newest wins. Over the
   * budget, this and every later call reject with {@link MirrorBudgetError} until {@link clear}:
   * the load is not retried on each evaluation.
   */
  ready(): Promise<void> {
    if (this.#overBudget) return Promise.reject(this.#overBudget)
    if (this.#ready) return this.#ready
    const generation = this.#generation
    this.#buffer = []
    this.#bufferOverflow = false
    this.#ready = (async () => {
      const started = Date.now()
      const saved = this.#restore ? await this.#restore() : null
      this.#checkGeneration(generation)
      const sync = saved?.docs.length
        ? await this.#catchUp(saved.docs, saved.bytes, generation)
        : await this.#bulkLoad(generation)
      this.#views.clear()
      const buffer = this.#buffer ?? []
      this.#buffer = null
      for (const event of buffer) this.#applyBuffered(event)
      this.#loaded = true
      this.#lastSync = {...sync, buffered: buffer.length, ms: Date.now() - started}
      this.#onLoaded?.(this.#lastSync)
    })().catch((error) => {
      if (generation === this.#generation) {
        this.#ready = null
        this.#buffer = null
        if (error instanceof MirrorBudgetError) this.#overBudget = error
      }
      throw error
    })
    return this.#ready
  }

  #checkGeneration(generation: number) {
    if (generation !== this.#generation) throw new Error('Mirror cleared during its load')
  }

  /** Fetch every document the mirror holds, and hand them to the journal. */
  async #bulkLoad(
    generation: number,
    source: MirrorSync['source'] = 'bulk',
    stored = 0,
  ): Promise<Omit<MirrorSync, 'buffered' | 'ms'>> {
    // Always with options, so the fetch measures the load (`0`: no limit).
    const docs = (await this.#fetchRaw(this.#baseQuery, {}, {maxBytes: this.maxBytes})) as Doc[]
    this.#checkGeneration(generation)
    for (const doc of docs) this.#put(doc)
    this.#journal?.reset(docs.filter((doc) => this.#persistable(doc)))
    return {
      source,
      stored,
      changed: 0,
      removed: 0,
      fetched: docs.length,
      // Measured by the raw fetch; re-serializing the whole load here would cost CPU.
      bytes: 0,
    }
  }

  /**
   * Bring saved documents up to date: ask Sanity for every document's `_rev` (one small query),
   * refetch those whose `_rev` differs or that were not saved, and drop those Sanity no longer has.
   * Nothing is put in the mirror until every fetch has succeeded.
   */
  async #catchUp(
    saved: Doc[],
    savedBytes: number,
    generation: number,
  ): Promise<Omit<MirrorSync, 'buffered' | 'ms'>> {
    const stored = new Map(saved.map((doc) => [doc._id, doc]))
    const manifest = await this.#manifest()
    this.#checkGeneration(generation)
    const current = new Set<string>()
    const changed: string[] = []
    for (const {_id, _rev} of manifest) {
      current.add(_id)
      // A document without a `_rev` cannot be compared: always refetched.
      if (typeof _rev !== 'string' || stored.get(_id)?._rev !== _rev) changed.push(_id)
    }
    if (changed.length > Math.max(RELOAD_MIN_CHANGED, manifest.length * RELOAD_RATIO)) {
      return this.#bulkLoad(generation, 'restore-reload', stored.size)
    }
    const removed = [...stored.keys()].filter((id) => !current.has(id))
    const fetched = await this.#fetchIds(changed)
    this.#checkGeneration(generation)

    const unchanged = new Set(changed)
    for (const [id, doc] of stored) {
      if (current.has(id) && !unchanged.has(id)) this.#put(doc)
    }
    const arrived = new Set<string>()
    for (const doc of fetched) {
      arrived.add(doc._id)
      this.#put(doc)
      if (this.#persistable(doc)) this.#journal?.put(doc)
    }
    // Gone between the manifest and the fetch, or no longer in Sanity at all.
    for (const id of changed) if (!arrived.has(id) && stored.has(id)) this.#journal?.remove(id)
    for (const id of removed) this.#journal?.remove(id)
    const fetchedBytes = approximateBytes(fetched)
    return {
      source: 'restore',
      stored: stored.size,
      changed: changed.length,
      removed: removed.length,
      fetched: fetched.length,
      bytes: savedBytes + fetchedBytes,
    }
  }

  /** `_id` and `_rev` of every document the bulk load covers. */
  async #manifest(): Promise<{_id: string; _rev?: unknown}[]> {
    return (await this.#fetchRaw(
      `${this.#baseQuery}{_id, _rev}`,
      {},
      {maxBytes: this.maxBytes, kind: 'manifest'},
    )) as {_id: string; _rev?: unknown}[]
  }

  /** Fetch documents by exact ID (raw), in batches. */
  async #fetchIds(ids: string[]): Promise<Doc[]> {
    const docs: Doc[] = []
    for (let i = 0; i < ids.length; i += FETCH_BATCH) {
      const batch = ids.slice(i, i + FETCH_BATCH)
      docs.push(...((await this.#fetchRaw('*[_id in $ids]', {ids: batch})) as Doc[]))
    }
    return docs
  }

  /**
   * Compare the loaded mirror with Sanity's `_rev`s again, and refetch or drop what differs. It
   * closes the gap between a load's query and the `/listen` stream: a write in the second before
   * `/listen` connected can be in neither. Documents `/listen` changed shortly before the manifest
   * was asked for are newer than it, and are left alone. Returns the base IDs that changed.
   */
  async revalidate(now = () => Date.now()): Promise<string[]> {
    if (!this.#loaded) return []
    const generation = this.#generation
    const started = now()
    const since = started - LISTEN_LEAD_MS
    for (const [id, at] of this.#appliedAt) {
      if (started - at > APPLIED_AT_TTL_MS) this.#appliedAt.delete(id)
    }
    const recent = (id: string) => (this.#appliedAt.get(id) ?? 0) >= since

    const manifest = await this.#manifest()
    if (generation !== this.#generation) return []
    const current = new Set<string>()
    const changed: string[] = []
    for (const {_id, _rev} of manifest) {
      current.add(_id)
      if (recent(_id)) continue
      if (typeof _rev !== 'string' || this.#docs.get(_id)?._rev !== _rev) changed.push(_id)
    }
    const removed: string[] = []
    for (const [id, doc] of this.#docs) {
      if (this.#persistable(doc) && !current.has(id) && !recent(id)) removed.push(id)
    }
    const fetched = await this.#fetchIds(changed)
    if (generation !== this.#generation) return []

    const bases = new Set<string>()
    const arrived = new Set<string>()
    for (const doc of fetched) {
      arrived.add(doc._id)
      if (recent(doc._id)) continue
      this.#put(doc)
      if (this.#persistable(doc)) this.#journal?.put(doc)
      bases.add(baseId(doc._id))
    }
    for (const id of [...removed, ...changed.filter((id) => !arrived.has(id))]) {
      if (recent(id) || !this.#remove(id)) continue
      this.#journal?.remove(id)
      bases.add(baseId(id))
    }
    for (const base of bases) this.#refresh(base)
    this.#bufferOverflow = false
    this.#lastRevalidation = {
      checked: manifest.length,
      changed: changed.length,
      removed: removed.length,
      ms: now() - started,
      at: started,
    }
    return [...bases]
  }

  clear() {
    this.#generation++
    this.#buffer = null
    this.#bufferOverflow = false
    this.#appliedAt.clear()
    this.#overlays.clear()
    this.#docs.clear()
    this.#versions.clear()
    this.#tracked.clear()
    this.#missing.clear()
    this.#views.clear()
    this.#ready = null
    this.#loaded = false
    this.#overBudget = null
  }

  /** Fetch the published and draft variants of any base IDs the mirror lacks. */
  async ensure(ids: string[]): Promise<void> {
    const wanted = ids.filter((id) => !this.#knows(id))
    if (!wanted.length) return
    const docs = (await this.#fetchRaw('*[_id in $ids]', {
      ids: wanted.flatMap((id) => [id, `drafts.${id}`]),
    })) as Doc[]
    const found = new Set<string>()
    for (const doc of docs) {
      const base = baseId(doc._id)
      found.add(base)
      this.#put(doc)
      if (this.#onDemand(doc._type)) this.#tracked.add(base)
      else if (this.#loaded && this.#persistable(doc)) this.#journal?.put(doc)
    }
    if (this.#missing.size > MAX_MISSING) this.#missing.clear()
    for (const id of wanted) if (!found.has(id)) this.#missing.add(id)
    for (const base of found) this.#refresh(base)
  }

  /**
   * Apply one `/listen` mutation (`includeResult=true`). Returns whether the mirror changed.
   * On-demand documents the mirror does not track are ignored. While the mirror loads, the
   * mutation is held and applied after the load (see {@link ready}); this returns `false`.
   */
  apply(
    documentId: string,
    result: Doc | undefined,
    transition: string,
    timestamp?: string,
  ): boolean {
    if (!this.#loaded) {
      if (this.#buffer) {
        if (this.#buffer.length < MAX_BUFFERED) {
          this.#buffer.push({documentId, result, transition, timestamp})
        } else this.#bufferOverflow = true
      }
      return false
    }
    return this.#applyNow(documentId, result, transition)
  }

  /**
   * A mutation held during the load. The load's query may already show it, or a later write:
   * `/listen` runs ahead of the query API. It applies unless the mirror's copy is the same
   * revision or newer (`_updatedAt`, which Sanity sets on every write).
   */
  #applyBuffered(event: {
    documentId: string
    result: Doc | undefined
    transition: string
    timestamp?: string
  }) {
    const current = this.#docs.get(event.documentId)
    if (current) {
      if (event.result && typeof current._rev === 'string' && current._rev === event.result._rev) {
        return
      }
      const have = Date.parse(String(current._updatedAt))
      const incoming = Date.parse(String(event.result?._updatedAt ?? event.timestamp))
      if (Number.isFinite(have) && Number.isFinite(incoming) && incoming < have) return
    }
    this.#applyNow(event.documentId, event.result, event.transition)
  }

  #applyNow(documentId: string, result: Doc | undefined, transition: string): boolean {
    const base = baseId(documentId)
    if (transition === 'disappear' || !result) {
      const removed = this.#docs.get(documentId)
      if (!this.#remove(documentId)) return false
      if (removed && this.#persistable(removed)) this.#journal?.remove(documentId)
    } else {
      if (this.#onDemand(result._type) && !this.#tracked.has(base)) return false
      this.#put(result)
      this.#missing.delete(base)
      if (this.#persistable(result)) this.#journal?.put(result)
    }
    this.#appliedAt.set(documentId, Date.now())
    // The saved document has caught up with (or replaced) the unsaved edits.
    const overlay = this.#overlays.get(documentId)
    if (overlay && (!result || transition === 'disappear' || sameContent(overlay.doc, result))) {
      this.#overlays.delete(documentId)
    }
    this.#refresh(base)
    return true
  }

  /**
   * Show an unsaved Studio edit in place of the saved draft or version. `seq` orders updates
   * from one editor; an older one is ignored. Returns whether the mirror changed.
   */
  overlay(doc: Doc, seq: number, now = Date.now()): boolean {
    if (!/^(drafts|versions)\./.test(doc._id)) return false
    const base = baseId(doc._id)
    if (this.#onDemand(doc._type) && !this.#tracked.has(base)) return false
    const current = this.#overlays.get(doc._id)
    if (current && current.seq >= seq) return false
    this.#overlays.set(doc._id, {doc, seq, at: now})
    this.#refresh(base)
    return true
  }

  /** Drop overlays with no update for `ttl` ms. Returns the base IDs that changed. */
  expireOverlays(ttl: number, now = Date.now()): string[] {
    const expired: string[] = []
    for (const [id, overlay] of this.#overlays) {
      if (now - overlay.at < ttl) continue
      this.#overlays.delete(id)
      const base = baseId(id)
      this.#refresh(base)
      expired.push(base)
    }
    return expired
  }

  /** Base IDs remembered as missing (bounded by {@link MAX_MISSING}). */
  get missingCount(): number {
    return this.#missing.size
  }

  get overlayCount(): number {
    return this.#overlays.size
  }

  /** Whether any of these base IDs currently show unsaved edits. */
  overlaid(ids: string[]): boolean {
    if (!this.#overlays.size) return false
    const bases = new Set([...this.#overlays.keys()].map(baseId))
    return ids.some((id) => bases.has(id))
  }

  /** Base IDs referenced (`_ref`) by any variant of the given documents. */
  referencesOf(ids: string[]): string[] {
    const found = new Set<string>()
    const walk = (value: unknown) => {
      if (Array.isArray(value)) value.forEach(walk)
      else if (value && typeof value === 'object') {
        for (const [field, child] of Object.entries(value)) {
          if (field === '_ref' && typeof child === 'string') found.add(baseId(child))
          else walk(child)
        }
      }
    }
    for (const id of ids) {
      for (const doc of this.#variants(id)) walk(doc)
    }
    return [...found]
  }

  /** Debug: rebuild one perspective view from scratch. */
  benchView(perspective: string) {
    this.#views.delete(perspective)
    this.#lists(this.#view(perspective))
  }

  /** Whether every ID is in the mirror (or known not to exist). */
  covers(ids: string[]): boolean {
    return ids.every((id) => this.#knows(id))
  }

  /**
   * Evaluate a GROQ query against the given perspective. `->` looks documents up by ID and
   * fetches any the mirror does not hold yet (on-demand types), so references resolve as on Sanity.
   * With `saved`, unsaved Studio edits are left out: the documents as Sanity has them, to compare
   * with a result from Sanity while an editor types.
   */
  async evaluate(
    query: string,
    params: QueryParams,
    perspective: string,
    {saved = false}: {saved?: boolean} = {},
  ): Promise<unknown> {
    const {tree, indexes} = this.#parse(query, params)
    // With no unsaved edits at all, the saved documents are the usual view.
    const view = this.#view(perspective, !saved || !this.#overlays.size)
    const lists = this.#lists(view)
    const indexParams: QueryParams = {}
    for (const index of indexes) {
      if (index.kind === 'id') {
        const doc = view.byId.get(index.values[0])
        indexParams[index.param] = doc ? [doc] : []
      } else if (index.values.length === 1) {
        indexParams[index.param] = lists.byType.get(index.values[0]) ?? []
      } else {
        // Several types: keep the dataset's order, as a full scan would.
        const types = new Set(index.values)
        indexParams[index.param] = lists.docs.filter((doc) => types.has(doc._type ?? ''))
      }
    }
    const value = await evaluate(tree, {
      dataset: lists.docs,
      params: {...params, ...indexParams},
      dereference: async ({_ref}) => {
        const id = baseId(_ref)
        const known = view.byId.get(id)
        if (known || this.#missing.has(id)) return known ?? null
        await this.ensure([id])
        return view.byId.get(id) ?? null
      },
    })
    return value.get()
  }

  #parse(query: string, params: QueryParams) {
    const key = JSON.stringify([query, params])
    let parsed = this.#trees.get(key)
    if (!parsed) {
      parsed = useIndexes(emulateSanityPruning(parse(query, {params})))
      if (this.#trees.size > 1_000) this.#trees.clear()
      this.#trees.set(key, parsed)
    }
    return parsed
  }

  #knows(id: string): boolean {
    return this.#missing.has(id) || this.#docs.has(id) || this.#docs.has(`drafts.${id}`)
  }

  #put(doc: Doc) {
    this.#docs.set(doc._id, doc)
    if (doc._id.startsWith('versions.')) {
      const base = baseId(doc._id)
      let versions = this.#versions.get(base)
      if (!versions) this.#versions.set(base, (versions = new Map()))
      versions.set(doc._id.split('.')[1], doc)
    }
  }

  #remove(id: string): boolean {
    if (!this.#docs.delete(id)) return false
    if (id.startsWith('versions.')) this.#versions.get(baseId(id))?.delete(id.split('.')[1])
    return true
  }

  #variants(base: string): Doc[] {
    const docs: Doc[] = []
    const published = this.#docs.get(base)
    const draft = this.#overlays.get(`drafts.${base}`)?.doc ?? this.#docs.get(`drafts.${base}`)
    if (published) docs.push(published)
    if (draft) docs.push(draft)
    for (const version of this.#versions.get(base)?.values() ?? []) docs.push(version)
    for (const [id, overlay] of this.#overlays) {
      if (id.startsWith('versions.') && baseId(id) === base) docs.push(overlay.doc)
    }
    return docs
  }

  /** The document a perspective sees for one base ID, or `undefined`. */
  #choose(base: string, stack: View['stack'], overlays = true): Doc | undefined {
    let chosen: Doc | undefined
    const versions = this.#versions.get(base)
    const overlay = (id: string) => (overlays ? this.#overlays.get(id)?.doc : undefined)
    for (const release of stack.releases) {
      chosen ??= overlay(`versions.${release}.${base}`) ?? versions?.get(release)
    }
    if (stack.withDrafts) {
      chosen ??= overlay(`drafts.${base}`) ?? this.#docs.get(`drafts.${base}`)
    }
    chosen ??= this.#docs.get(base)
    return chosen && {...chosen, _id: base, _originalId: chosen._id}
  }

  /** Re-choose one base ID in every built view. */
  #refresh(base: string) {
    for (const view of this.#views.values()) {
      const doc = this.#choose(base, view.stack, view.overlays)
      if (doc) view.byId.set(base, doc)
      else view.byId.delete(base)
      view.docs = null
      view.byType = null
    }
  }

  /**
   * The documents as a perspective sees them: per base ID, the first of the release versions
   * (in stack order), the draft (if `drafts` is in the stack) and the published document, with
   * `_id` set to the base ID and `_originalId` to the document chosen.
   */
  #view(perspective: string, overlays = true): View {
    // Without overlays: built for the first check made while an editor types, then kept current
    // like the others (it holds references, not copies).
    const name = overlays ? perspective : `${perspective}|saved`
    const cached = this.#views.get(name)
    if (cached) return cached

    const names = perspective.split(',')
    const stack = {
      releases: names.filter((name) => name !== 'drafts' && name !== 'published'),
      withDrafts: names.includes('drafts'),
    }
    const view: View = {stack, overlays, byId: new Map(), docs: null, byType: null}
    const seen = new Set<string>()
    for (const id of this.#docs.keys()) {
      const base = baseId(id)
      if (seen.has(base)) continue
      seen.add(base)
      const doc = this.#choose(base, stack, overlays)
      if (doc) view.byId.set(base, doc)
    }
    this.#views.set(name, view)
    return view
  }

  #lists(view: View): {docs: Doc[]; byType: Map<string, Doc[]>} {
    if (!view.docs || !view.byType) {
      view.docs = [...view.byId.values()]
      view.byType = new Map()
      for (const doc of view.docs) {
        const type = doc._type ?? ''
        let list = view.byType.get(type)
        if (!list) view.byType.set(type, (list = []))
        list.push(doc)
      }
    }
    return {docs: view.docs, byType: view.byType}
  }
}

/** The JSON size of documents, for `/stats` (UTF-16 length: close to UTF-8 for most content). */
function approximateBytes(docs: Doc[]): number {
  let bytes = 2
  for (const doc of docs) bytes += JSON.stringify(doc).length + 1
  return bytes
}

/** System fields that differ between the Studio's form value and the saved document. */
const SYSTEM_FIELDS = new Set(['_rev', '_updatedAt', '_createdAt', '_system', '_originalId'])

/** Whether two documents hold the same content, ignoring system fields and key order. */
function sameContent(a: Doc, b: Doc): boolean {
  const canonical = (doc: Doc) =>
    JSON.stringify(
      Object.fromEntries(Object.entries(doc).filter(([key]) => !SYSTEM_FIELDS.has(key))),
      (_key, value: unknown) =>
        value && typeof value === 'object' && !Array.isArray(value)
          ? Object.fromEntries(
              Object.entries(value).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)),
            )
          : value,
    )
  return canonical(a) === canonical(b)
}
