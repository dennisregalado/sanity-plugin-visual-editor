/** Fields that change on save without changing what a page shows. */
const SYSTEM_FIELDS = new Set(['_rev', '_updatedAt', '_createdAt', '_system'])

/** The document a form value belongs to, and its content as last seen. */
export type Baseline = {document: string; json: string}

/** The published ID of a draft (`drafts.x`) or release version (`versions.r.x`) ID. */
function publishedId(id: string): string {
  return id.replace(/^(drafts\.|versions\.[^.]+\.)/, '')
}

/**
 * Whether a form value is an edit to send, and the baseline to compare the next one with.
 *
 * The first value of a document is what the editor opened, published or draft, and is not sent.
 * `_id` is left out of the comparison: a document with no draft opens as the published one and
 * the first keystroke turns it into the draft, so that keystroke counts as an edit. Saves change
 * only system fields and are not edits. Only drafts are sent (the hub overlays drafts).
 */
export function trackEdit(
  last: Baseline | null,
  value: {_id: string},
): {last: Baseline; send: boolean} {
  const document = publishedId(value._id)
  const json = JSON.stringify(value, (key, field: unknown) =>
    SYSTEM_FIELDS.has(key) || key === '_id' ? undefined : field,
  )
  if (last?.document !== document) return {last: {document, json}, send: false}
  if (json === last.json) return {last, send: false}
  return {last: {document, json}, send: value._id.startsWith('drafts.')}
}
