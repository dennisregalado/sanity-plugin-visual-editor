import type {ReactNode} from 'react'
import {FormRow} from 'sanity/_dangerously_use_private_internals_that_do_not_follow_semver/lazy'

/**
 * The Studio's `FormRow`, a Studio internal since v7. In its own module so the locations input
 * loads the private `/lazy` entry only when a document form renders, not with the Studio config.
 */
export default function LocationsFormRow({children}: {children: ReactNode}) {
  return <FormRow>{children}</FormRow>
}
