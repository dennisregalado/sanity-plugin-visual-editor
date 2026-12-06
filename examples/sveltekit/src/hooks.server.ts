import {sequence} from '@sveltejs/kit/hooks'
import {handleSanity} from '$sanity/client.server'
import {visualEditor} from '$lib/server/visual-editor'

export const handle = sequence(handleSanity, visualEditor.handle)
