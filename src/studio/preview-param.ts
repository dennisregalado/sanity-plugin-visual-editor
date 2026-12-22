import {sameOriginPath} from '../core/paths'

/**
 * The page a new `?preview=` asks for, or `null` when the preview should stay where it is.
 *
 * The tool writes `?preview=` itself as the page moves (`synced`), so a value it didn't write
 * came from outside: a document's location link, or the browser's back and forward. With Sanity's
 * `reactActivityMode` that happens to a tool that is already mounted (kept from an earlier visit),
 * which reads the param on mount only, so the frame has to be moved there.
 */
export function previewParamToFollow(
  param: string | null,
  synced: string | null,
  current: string | null,
): string | null {
  // No param (the navbar's link): the page the editor left.
  if (param === null || param === synced) return null
  const next = sameOriginPath(param)
  return next && next !== current ? next : null
}
