import {evaluate, parse, type ExprNode} from 'groq-js'
import {useIndexes, type IndexSpec} from './indexes'
import {emulateSanityPruning} from './sanity-compat'

type Doc = {_id: string; _type?: string; [field: string]: unknown}
type QueryParams = Record<string, unknown>

/** A perspective's documents, kept current one document at a time. */
interface View {
  stack: {releases: string[]; withDrafts: boolean}
  /** Base ID → the document the perspective sees, with `_id` set to the base ID. */
  byId: Map<string, Doc>
  /** Rebuilt from `byId` on demand after a change (references only, no copies). */
  docs: Doc[] | null
  byType: Map<string, Doc[]> | null
}

/**
 * Default on-demand types: Shopify-synced types made up ~21 of one dataset's ~22 MB (2026-11-23:
 * 17,235 variants, 2,701 products). The mirror holds every other document, and only the products
 * that held results reference.
 */
export const DEFAULT_ON_DEMAND_TYPES = ['product', 'productVariant']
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
   * Load every document not of an on-demand type once. Concurrent callers share one load. Over
   * the budget, this and every later call reject with {@link MirrorBudgetError} until
   * {@link clear}: the load is not retried on each evaluation.
   */
  ready(): Promise<void> {
    if (this.#overBudget) return Promise.reject(this.#overBudget)
    this.#ready ??= (async () => {
      // Always with options, so the fetch measures the load (`0`: no limit).
      const docs = (await this.#fetchRaw(this.#baseQuery, {}, {maxBytes: this.maxBytes})) as Doc[]
      for (const doc of docs) this.#put(doc)
      this.#views.clear()
      this.#loaded = true
    })().catch((error) => {
      this.#ready = null
      if (error instanceof MirrorBudgetError) this.#overBudget = error
      throw error
    })
    return this.#ready
  }

  clear() {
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
    }
    if (this.#missing.size > MAX_MISSING) this.#missing.clear()
    for (const id of wanted) if (!found.has(id)) this.#missing.add(id)
    for (const base of found) this.#refresh(base)
  }

  /**
   * Apply one `/listen` mutation (`includeResult=true`). Returns whether the mirror changed.
   * On-demand documents the mirror does not track are ignored.
   */
  apply(documentId: string, result: Doc | undefined, transition: string): boolean {
    const base = baseId(documentId)
    if (transition === 'disappear' || !result) {
      if (!this.#remove(documentId)) return false
    } else {
      if (this.#onDemand(result._type) && !this.#tracked.has(base)) return false
      this.#put(result)
      this.#missing.delete(base)
    }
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
   */
  async evaluate(query: string, params: QueryParams, perspective: string): Promise<unknown> {
    const {tree, indexes} = this.#parse(query, params)
    const view = this.#view(perspective)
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
  #choose(base: string, stack: View['stack']): Doc | undefined {
    let chosen: Doc | undefined
    const versions = this.#versions.get(base)
    for (const release of stack.releases) {
      chosen ??= this.#overlays.get(`versions.${release}.${base}`)?.doc ?? versions?.get(release)
    }
    if (stack.withDrafts) {
      chosen ??= this.#overlays.get(`drafts.${base}`)?.doc ?? this.#docs.get(`drafts.${base}`)
    }
    chosen ??= this.#docs.get(base)
    return chosen && {...chosen, _id: base, _originalId: chosen._id}
  }

  /** Re-choose one base ID in every built view. */
  #refresh(base: string) {
    for (const view of this.#views.values()) {
      const doc = this.#choose(base, view.stack)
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
  #view(perspective: string): View {
    const cached = this.#views.get(perspective)
    if (cached) return cached

    const names = perspective.split(',')
    const stack = {
      releases: names.filter((name) => name !== 'drafts' && name !== 'published'),
      withDrafts: names.includes('drafts'),
    }
    const view: View = {stack, byId: new Map(), docs: null, byType: null}
    const seen = new Set<string>()
    for (const id of this.#docs.keys()) {
      const base = baseId(id)
      if (seen.has(base)) continue
      seen.add(base)
      const doc = this.#choose(base, stack)
      if (doc) view.byId.set(base, doc)
    }
    this.#views.set(perspective, view)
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
