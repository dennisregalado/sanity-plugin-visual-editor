import type {ExprNode} from 'groq-js'

type Node = {type: string; [field: string]: unknown}

/** A precomputed document list that replaces `*` in one filter. */
export interface IndexSpec {
  /** Name of the hidden parameter holding the list. */
  param: string
  kind: 'type' | 'id'
  values: string[]
}

/**
 * Index emulation for `groq-js`, which scans every document for each `*[…]`. A filter over `*`
 * whose condition has a top-level conjunct `_id == "…"`, `_type == "…"` or `_type in [...]`
 * (params are already inlined at parse time) gets its `*` replaced by a hidden parameter that
 * holds just those documents. The full condition still runs on that list, so the result is the
 * same; only documents that could never match are skipped. Lists keep the dataset's order.
 */
export function useIndexes(tree: ExprNode): {tree: ExprNode; indexes: IndexSpec[]} {
  const indexes = new Map<string, IndexSpec>()
  const rewritten = rewrite(tree as unknown as Node, indexes)
  return {tree: rewritten as unknown as ExprNode, indexes: [...indexes.values()]}
}

function rewrite(node: Node, indexes: Map<string, IndexSpec>): Node {
  const copy: Node = {...node}
  for (const [key, value] of Object.entries(node)) {
    if (Array.isArray(value)) {
      copy[key] = value.map((item) => (isNode(item) ? rewrite(item, indexes) : item))
    } else if (isNode(value)) {
      copy[key] = rewrite(value, indexes)
    }
  }
  if (copy.type !== 'Filter' || (copy.base as Node).type !== 'Everything') return copy

  const spec = indexFor(conjuncts(copy.expr as Node))
  if (!spec) return copy
  const param = `__index_${spec.kind}_${spec.values.join('|')}`
  indexes.set(param, {param, ...spec})
  return {...copy, base: {type: 'Parameter', name: param}}
}

/** Top-level `&&` operands, through groups. */
function conjuncts(node: Node): Node[] {
  if (node.type === 'And')
    return [...conjuncts(node.left as Node), ...conjuncts(node.right as Node)]
  if (node.type === 'Group') return conjuncts(node.base as Node)
  return [node]
}

function indexFor(nodes: Node[]): Omit<IndexSpec, 'param'> | null {
  let byType: Omit<IndexSpec, 'param'> | null = null
  for (const node of nodes) {
    if (node.type !== 'OpCall') continue
    const field = attributeName(node.left as Node)
    if (node.op === '==' && field === '_id') {
      const value = stringValue(node.right as Node)
      if (value !== null) return {kind: 'id', values: [value]}
    }
    if (field !== '_type' || byType) continue
    if (node.op === '==') {
      const value = stringValue(node.right as Node)
      if (value !== null) byType = {kind: 'type', values: [value]}
    } else if (node.op === 'in') {
      const values = stringArray(node.right as Node)
      if (values) byType = {kind: 'type', values}
    }
  }
  return byType
}

/** The name of an implicit attribute access (`_type`, not `foo._type`). */
function attributeName(node: Node): string | null {
  return node.type === 'AccessAttribute' && node.base === undefined ? (node.name as string) : null
}

function stringValue(node: Node): string | null {
  return node.type === 'Value' && typeof node.value === 'string' ? node.value : null
}

function stringArray(node: Node): string[] | null {
  if (node.type !== 'Array') return null
  const values: string[] = []
  for (const element of node.elements as Node[]) {
    if (element.isSplat) return null
    const value = stringValue(element.value as Node)
    if (value === null) return null
    values.push(value)
  }
  return values
}

function isNode(value: unknown): value is Node {
  return !!value && typeof value === 'object' && typeof (value as Node).type === 'string'
}
