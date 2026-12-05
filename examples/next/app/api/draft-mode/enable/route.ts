// The Studio's `previewMode.enable`. In place of next-sanity's `defineEnableDraftMode`: it checks
// the preview URL the same way, then marks the session as an editor's, which sharing links needs.
import {visualEditor} from '@/lib/visual-editor'

export const GET = visualEditor.enableDraftMode
