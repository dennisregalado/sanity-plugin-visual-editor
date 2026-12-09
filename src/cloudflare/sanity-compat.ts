import type {ExprNode} from 'groq-js'

type Node = {type: string; [field: string]: unknown}

/** Node fields that open a new `@` scope: implicit attribute access inside them is not ours. */
const SCOPED = new Set(['Projection', 'Filter', 'Map', 'FlatMap'])

/**
 * Make `groq-js` match a Sanity query-engine behaviour (observed 2026-11-23): Sanity fetches
 * only the sub-fields a projection names, so when none of them exist the parent object counts as
 * missing and `seo{title, description, image}` returns `null`, even though `seo` is an object
 * (here `{url: …}`). `groq-js` returns `{title: null, …}`.
 *
 * Each projection over a non-document base becomes
 * `select(count(base) != null || defined(base._id) || defined(base._type) || defined(base.f1) || …
 * => base, null){…}`,
 * where `f1…` are the fields the projection reads from `@`. Arrays and documents pass through
 * unchanged; projections over document sets (`*[…]`) are left alone. The hub's verification gate
 * still compares every query with Sanity before trusting it.
 */
export function emulateSanityPruning(tree: ExprNode): ExprNode {
  return rewrite(tree as unknown as Node) as unknown as ExprNode
}

function rewrite(node: Node): Node {
  const copy: Node = {...node}
  for (const [key, value] of Object.entries(node)) {
    if (Array.isArray(value)) copy[key] = value.map((item) => (isNode(item) ? rewrite(item) : item))
    else if (isNode(value)) copy[key] = rewrite(value)
  }
  if (copy.type !== 'Projection') return copy

  const base = copy.base as Node
  const expr = copy.expr as Node
  if (expr.type !== 'Object' || containsEverything(base)) return copy
  const attributes = expr.attributes as Node[]
  if (attributes.some((attribute) => attribute.type !== 'ObjectAttributeValue')) return copy

  const fields = new Set<string>()
  let usesThis = false
  for (const attribute of attributes) {
    usesThis = collectFields(attribute.value as Node, fields) || usesThis
  }
  // A projection that reads `@` itself (`@->title`, `defined(@->)`) makes Sanity fetch the
  // whole object, so nothing is pruned.
  if (usesThis || !fields.size) return copy

  const conditions: Node[] = [
    {
      type: 'OpCall',
      op: '!=',
      left: {type: 'FuncCall', namespace: 'global', name: 'count', args: [base]},
      right: {type: 'Value', value: null},
    },
    // An object with a `_type` is kept even when none of the named fields exist, as Sanity does:
    // the link picker's empty `anchor: {_type: "anchor"}` projects to `{url: null, …}` in Sanity.
    ...['_id', '_type', ...fields].map((name) => ({
      type: 'FuncCall',
      namespace: 'global',
      name: 'defined',
      args: [{type: 'AccessAttribute', base, name}],
    })),
  ]
  const condition = conditions.reduce((left, right) => ({type: 'Or', left, right}))

  return {
    ...copy,
    base: {
      type: 'Select',
      alternatives: [{type: 'SelectAlternative', condition, value: base}],
      fallback: {type: 'Value', value: null},
    },
  }
}

/**
 * Root fields read from `@` (implicit attribute access), not descending into new scopes.
 * Returns whether `@` itself is read.
 */
function collectFields(node: Node, fields: Set<string>): boolean {
  if (node.type === 'AccessAttribute' && node.base === undefined) {
    fields.add(node.name as string)
    return false
  }
  if (node.type === 'This') return true
  let usesThis = false
  for (const [key, value] of Object.entries(node)) {
    // The scoped part of a projection/filter/map is evaluated against a different `@`.
    if (SCOPED.has(node.type) && key === 'expr') continue
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item)) usesThis = collectFields(item, fields) || usesThis
    } else if (isNode(value)) {
      usesThis = collectFields(value, fields) || usesThis
    }
  }
  return usesThis
}

function containsEverything(node: Node): boolean {
  if (node.type === 'Everything') return true
  return Object.values(node).some((value) =>
    Array.isArray(value)
      ? value.some((item) => isNode(item) && containsEverything(item))
      : isNode(value) && containsEverything(value),
  )
}

function isNode(value: unknown): value is Node {
  return !!value && typeof value === 'object' && typeof (value as Node).type === 'string'
}
