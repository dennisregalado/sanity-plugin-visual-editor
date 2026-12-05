import type {LayoutServerLoad} from './$types'

/** The README layout's `preview`: whether this request is in preview mode. */
export const load: LayoutServerLoad = ({locals}) => ({preview: locals.sanity.previewEnabled})
