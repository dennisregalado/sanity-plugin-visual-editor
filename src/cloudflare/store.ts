import {MirrorBudgetError, type Doc, type MirrorJournal} from './mirror'

/**
 * Durable Object storage for the preview hub's mirror (internal: not exported from
 * `./cloudflare`), so an instance that starts after an eviction or a deploy revalidates the
 * documents an earlier one held instead of downloading the whole dataset again.
 *
 * Only documents are saved, never query results: a restored document is used only after its
 * `_rev` matched Sanity's (`Mirror.ready`). That makes every saved state safe to restore, however
 * old or partial (a write lost, an instance evicted mid-flush): what differs is refetched. So
 * writes are batched, and sent with `allowUnconfirmed`, so the output gate never holds a tab's
 * update behind them; a write that is lost costs a refetch on the next start, nothing more.
 *
 * Uses the key-value API, which works on SQLite-backed classes (`new_sqlite_classes`) and on
 * older key-value-backed ones (`new_classes`), with each backend's value size limit.
 *
 * Keys: `meta` (format and configuration) and `d:<document ID>` (the document's JSON). A
 * document too large for one value is not saved; a restore fetches it like any changed document.
 */

/** Bump when the saved layout changes: an instance discards a save in another format. */
export const STORE_FORMAT = 1

const META_KEY = 'meta'
const DOC_PREFIX = 'd:'
/** Keys per `put()` / `delete()` call: the storage API's limit. */
const BATCH_KEYS = 128
/** Documents read per `list()` call during a restore. */
const LIST_PAGE = 500
/** Changes are written at most this often (each document once, however often it changed). */
export const FLUSH_MS = 2_000
/**
 * Value limits in bytes. SQLite-backed objects allow 8 MB for key and value together, key-value-
 * backed ones 131,072 bytes per value and 2,048 per key, and an oversized `put()` throws before
 * anything is written (Cloudflare Durable Objects limits, 2026-12). The docs do not say how a
 * value's size is measured, so these keep a margin: 2 MB is already larger than almost any document.
 */
const MAX_VALUE_BYTES = {sqlite: 2_000_000, kv: 131_072 - 1_024}
const MAX_KEY_BYTES = 2_048

/** The subset of `DurableObjectStorage` the store uses (the key-value API). */
export interface HubStorage {
  get<T = unknown>(key: string, options?: {allowConcurrency?: boolean}): Promise<T | undefined>
  list<T = unknown>(options: {
    prefix?: string
    startAfter?: string
    limit?: number
    allowConcurrency?: boolean
  }): Promise<Map<string, T>>
  put(entries: Record<string, unknown>, options?: {allowUnconfirmed?: boolean}): Promise<void>
  delete(keys: string[], options?: {allowUnconfirmed?: boolean}): Promise<number>
  deleteAll(options?: {allowUnconfirmed?: boolean}): Promise<void>
  setAlarm(scheduledTime: number, options?: {allowUnconfirmed?: boolean}): Promise<void>
  deleteAlarm(options?: {allowUnconfirmed?: boolean}): Promise<void>
  /** Present (and readable) on SQLite-backed objects only. */
  readonly sql?: {readonly databaseSize: number}
}

interface Meta {
  format: number
  config: string
  savedAt: number
}

/** `/stats` for the store. */
export interface StoreStats {
  mode: 'on' | 'off'
  backend: 'sqlite' | 'kv' | null
  /**
   * `empty`: nothing saved (or a save was discarded); `restored`: this instance started from a
   * save; `saved`: it holds a save it wrote itself; `failed`: storage failed, so the hub runs
   * from memory alone until it next starts.
   */
  status: 'off' | 'empty' | 'restored' | 'saved' | 'failed'
  /** Why a save was discarded: another format, another configuration, or the budget. */
  discarded: string | null
  restoreMs: number | null
  /** Storage rows (keys) read and written by this instance, `setAlarm` and `meta` included. */
  rowsRead: number
  rowsWritten: number
  /** Documents left unsaved because they are over the value limit. */
  skippedLarge: number
  /** Saved values that could not be read (not JSON, or not the document their key names). */
  corrupt: number
  pending: number
  error: string | null
}

/**
 * Writes skip the output gate: a lost write costs a refetch on the next start, never stale content.
 * (`allowConcurrency` is documented for reads only, so writes do not pass it.)
 */
const write = {allowUnconfirmed: true}

/** A `PREVIEW_HUB_PERSIST` value: on unless `off` (or `false`, `0`). */
export function persistEnabled(value: string | undefined): boolean {
  return !['off', 'false', '0', 'no'].includes((value ?? '').trim().toLowerCase())
}

/**
 * The approximate size of a string value once serialized: one byte per character when every
 * character fits in Latin-1, else two (V8's serialization), plus a small header.
 */
export function serializedBytes(text: string): number {
  // eslint-disable-next-line no-control-regex
  return (/[^\u0000-ÿ]/.test(text) ? text.length * 2 : text.length) + 16
}

export class HubStore implements MirrorJournal {
  readonly #storage: HubStorage | undefined
  readonly #enabled: boolean
  readonly #config: () => string
  readonly #retentionMs: number
  readonly backend: 'sqlite' | 'kv' | null
  #status: StoreStats['status']
  #discarded: string | null = null
  #restoreMs: number | null = null
  #rowsRead = 0
  #rowsWritten = 0
  #skippedLarge = 0
  #corrupt = 0
  #error: string | null = null
  /** Document ID → its JSON to save, or `null` to delete it. */
  #pending = new Map<string, string | null>()
  #flushTimer: ReturnType<typeof setTimeout> | null = null
  #chain: Promise<void> = Promise.resolve()
  #alarmSet = false

  /**
   * `storage` is kept even when disabled, so {@link clear} can remove what an earlier
   * configuration saved. `config` names what the saved documents depend on (project, dataset,
   * API version, the mirror's query): a save made under another is discarded.
   */
  constructor(
    storage: HubStorage | undefined,
    options: {enabled: boolean; config: () => string; retentionMs: number},
  ) {
    this.#storage = storage
    this.#enabled = options.enabled && storage !== undefined
    this.#config = options.config
    this.#retentionMs = options.retentionMs
    this.#status = this.#enabled ? 'empty' : 'off'
    this.backend = storage ? detectBackend(storage) : null
  }

  get enabled(): boolean {
    return this.#enabled && this.#status !== 'failed'
  }

  get stats(): StoreStats {
    return {
      mode: this.#enabled ? 'on' : 'off',
      backend: this.backend,
      status: this.#status,
      discarded: this.#discarded,
      restoreMs: this.#restoreMs,
      rowsRead: this.#rowsRead,
      rowsWritten: this.#rowsWritten,
      skippedLarge: this.#skippedLarge,
      corrupt: this.#corrupt,
      pending: this.#pending.size,
      error: this.#error,
    }
  }

  /**
   * The saved documents, or `null` when there are none usable. Throws {@link MirrorBudgetError}
   * (after clearing them) when they are over `maxBytes`. Storage failures return `null`: the hub
   * then loads from Sanity, as without a store.
   */
  async load(maxBytes: number): Promise<{docs: Doc[]; bytes: number} | null> {
    if (!this.enabled) return null
    let result: {docs: Doc[]; bytes: number} | null = null
    let overBudget: MirrorBudgetError | null = null
    await this.#run(async () => {
      await this.#flush()
      const storage = this.#storage!
      const started = Date.now()
      const meta = await storage.get<Meta>(META_KEY, {allowConcurrency: true})
      this.#rowsRead++
      if (!meta) return
      if (meta.format !== STORE_FORMAT || meta.config !== this.#config()) {
        this.#discarded = meta.format !== STORE_FORMAT ? 'format' : 'config'
        await this.#deleteAll()
        return
      }
      const docs: Doc[] = []
      const corrupt: string[] = []
      let bytes = 0
      let startAfter: string | undefined
      while (true) {
        const page = await storage.list<unknown>({
          prefix: DOC_PREFIX,
          startAfter,
          limit: LIST_PAGE,
          allowConcurrency: true,
        })
        this.#rowsRead += page.size
        for (const [key, value] of page) {
          startAfter = key
          const doc = parseDoc(key, value)
          if (!doc) {
            corrupt.push(key)
            continue
          }
          bytes += (value as string).length
          docs.push(doc)
        }
        if (maxBytes > 0 && bytes > maxBytes) {
          overBudget = new MirrorBudgetError(bytes, maxBytes)
          this.#discarded = 'over-budget'
          await this.#deleteAll()
          return
        }
        if (page.size < LIST_PAGE) break
        // Parsing a page takes CPU: let a page's first query be answered in between.
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
      this.#corrupt += corrupt.length
      if (corrupt.length) await this.#delete(corrupt)
      this.#restoreMs = Date.now() - started
      if (docs.length) {
        this.#status = 'restored'
        result = {docs, bytes}
        await this.#ensureAlarm()
      }
    })
    if (overBudget) throw overBudget
    return result
  }

  /** A bulk load's documents: replace everything saved. */
  reset(docs: Doc[]) {
    if (!this.enabled) return
    this.#pending.clear()
    const values = new Map<string, string>()
    for (const doc of docs) {
      const json = this.#encode(doc)
      if (json !== null) values.set(doc._id, json)
    }
    void this.#run(async () => {
      await this.#deleteAll()
      const keys = [...values.keys()]
      for (let i = 0; i < keys.length; i += BATCH_KEYS) {
        const entries: Record<string, string> = {}
        for (const id of keys.slice(i, i + BATCH_KEYS)) entries[DOC_PREFIX + id] = values.get(id)!
        await this.#storage!.put(entries, write)
        this.#rowsWritten += Object.keys(entries).length
      }
      // Last, so a save cut short reads as none.
      await this.#writeMeta()
      this.#status = 'saved'
      await this.#ensureAlarm()
    })
  }

  put(doc: Doc) {
    if (!this.enabled) return
    this.#pending.set(doc._id, this.#encode(doc))
    this.#schedule()
  }

  remove(id: string) {
    if (!this.enabled) return
    this.#pending.set(id, null)
    this.#schedule()
  }

  /** Delete everything saved, and the cleanup alarm (the mirror went over budget, or retired). */
  clear(): Promise<void> {
    this.#pending.clear()
    if (!this.#storage) return Promise.resolve()
    return this.#run(async () => {
      await this.#deleteAll()
      await this.#storage!.deleteAlarm(write)
      this.#alarmSet = false
      if (this.#status !== 'off') this.#status = 'empty'
    }, true)
  }

  /** Write pending changes now (tests; the hub flushes on its own after {@link FLUSH_MS}). */
  flushNow(): Promise<void> {
    return this.#run(() => this.#flush())
  }

  /**
   * Schedule the cleanup alarm {@link retentionMs} from now, once per instance (and again when
   * asked), so a save that is no longer used is deleted.
   */
  async refreshAlarm(): Promise<void> {
    this.#alarmSet = false
    await this.#run(() => this.#ensureAlarm())
  }

  #encode(doc: Doc): string | null {
    const json = JSON.stringify(doc)
    const limit = this.backend === 'sqlite' ? MAX_VALUE_BYTES.sqlite : MAX_VALUE_BYTES.kv
    if (serializedBytes(json) > limit || serializedBytes(DOC_PREFIX + doc._id) > MAX_KEY_BYTES) {
      this.#skippedLarge++
      // `null` deletes an older, smaller copy: the restore will fetch the document instead.
      return null
    }
    return json
  }

  #schedule() {
    this.#flushTimer ??= setTimeout(() => {
      this.#flushTimer = null
      void this.#run(() => this.#flush())
    }, FLUSH_MS)
  }

  async #flush() {
    if (this.#flushTimer) {
      clearTimeout(this.#flushTimer)
      this.#flushTimer = null
    }
    if (!this.#pending.size) return
    if (this.#status === 'empty') {
      // Nothing usable is saved (a save was discarded, or never made): changes to it are moot.
      this.#pending.clear()
      return
    }
    const pending = this.#pending
    this.#pending = new Map()
    const puts: [string, string][] = []
    const deletes: string[] = []
    for (const [id, json] of pending) {
      if (json === null) deletes.push(DOC_PREFIX + id)
      else puts.push([DOC_PREFIX + id, json])
    }
    for (let i = 0; i < puts.length; i += BATCH_KEYS) {
      const batch = puts.slice(i, i + BATCH_KEYS)
      await this.#storage!.put(Object.fromEntries(batch), write)
      this.#rowsWritten += batch.length
    }
    await this.#delete(deletes)
  }

  async #delete(keys: string[]) {
    for (let i = 0; i < keys.length; i += BATCH_KEYS) {
      const batch = keys.slice(i, i + BATCH_KEYS)
      await this.#storage!.delete(batch, write)
      this.#rowsWritten += batch.length
    }
  }

  async #deleteAll() {
    await this.#storage!.deleteAll(write)
    if (this.#status !== 'off') this.#status = 'empty'
  }

  async #writeMeta() {
    const meta: Meta = {format: STORE_FORMAT, config: this.#config(), savedAt: Date.now()}
    await this.#storage!.put({[META_KEY]: meta}, write)
    this.#rowsWritten++
  }

  async #ensureAlarm() {
    if (this.#alarmSet) return
    this.#alarmSet = true
    await this.#storage!.setAlarm(Date.now() + this.#retentionMs, write)
    this.#rowsWritten++
  }

  /**
   * Run storage work one task at a time. A failure turns the store off for this instance (the hub
   * goes on from memory) and tries to delete what was saved, so no later instance builds on it.
   * `force` runs even after a failure (clearing).
   */
  #run(task: () => Promise<void>, force = false): Promise<void> {
    const run = async () => {
      if (!force && !this.enabled) return
      try {
        await task()
      } catch (error) {
        this.#fail(error)
      }
    }
    const next = this.#chain.then(run)
    this.#chain = next
    return next
  }

  #fail(error: unknown) {
    if (this.#status === 'failed') return
    console.warn('[preview-hub] storage failed; running from memory', error)
    this.#status = 'failed'
    this.#error = String(error).slice(0, 300)
    this.#pending.clear()
    if (this.#flushTimer) clearTimeout(this.#flushTimer)
    this.#flushTimer = null
    // Best effort; a later instance would revalidate whatever is left anyway.
    this.#storage?.deleteAll(write).catch(() => {})
  }
}

function detectBackend(storage: HubStorage): 'sqlite' | 'kv' {
  try {
    return typeof storage.sql?.databaseSize === 'number' ? 'sqlite' : 'kv'
  } catch {
    // Key-value-backed objects throw when `sql` is used.
    return 'kv'
  }
}

/** A saved document, or `null` when the value is not one (corrupt, or another layout). */
function parseDoc(key: string, value: unknown): Doc | null {
  if (typeof value !== 'string') return null
  try {
    const doc = JSON.parse(value) as Doc
    if (!doc || typeof doc !== 'object' || doc._id !== key.slice(DOC_PREFIX.length)) return null
    return doc
  } catch {
    return null
  }
}
