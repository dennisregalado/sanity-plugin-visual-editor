// The Studio's `previewMode.enable`: next-sanity turns draft mode on for a valid preview URL.
import {defineEnableDraftMode} from 'next-sanity/draft-mode'

import {client, token} from '@/lib/sanity'

export const {GET} = defineEnableDraftMode({client: client.withConfig({token})})
