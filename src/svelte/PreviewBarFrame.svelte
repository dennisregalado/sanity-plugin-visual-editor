<!--
  The bar's own page, for `src/routes/__visual-editor/+page.svelte`. `data` defaults to the page's
  data (`visualEditor.loadBar`); it carries the server config (the Studio path, the Visual Editor
  tool's name, …), so most sites pass nothing. `options` are the bar's client options
  (`mountPreviewBar`). Re-mounts when `data` changes. React and Sanity UI load only here, from a
  dynamic import.
-->
<script>
  import {page} from '$app/state'

  let {data, options} = $props()

  /** @type {HTMLDivElement} */
  let element

  $effect(() => {
    const barData = data ?? page.data
    const barOptions = options
    let cancelled = false
    /** @type {(() => void) | undefined} */
    let unmount
    import('../bar').then(({mountPreviewBar}) => {
      if (!cancelled) unmount = mountPreviewBar(element, barData, barOptions)
    })
    return () => {
      cancelled = true
      unmount?.()
    }
  })
</script>

<div bind:this={element} style="height: 100%"></div>
