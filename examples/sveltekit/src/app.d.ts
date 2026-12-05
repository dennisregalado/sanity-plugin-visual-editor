import type {SanityLocals} from '@sanity/sveltekit'

declare global {
  namespace App {
    // `handlePreviewMode` sets `locals.sanity`; the Visual Editor's handle reads and updates it.
    interface Locals extends SanityLocals {}
  }
}

export {}
