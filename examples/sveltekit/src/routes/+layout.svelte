<script lang="ts">
  import {goto, refreshAll} from '$app/navigation'
  import {page} from '$app/state'
  import type {PreviewBarHost} from 'sanity-plugin-visual-editor/host'

  let {data, children} = $props()
  const preview = $derived(data.preview)

  let host: PreviewBarHost | undefined = $state.raw()
  $effect(() => {
    if (!preview) return
    let cancelled = false
    import('sanity-plugin-visual-editor/host').then(({connectVisualEditor}) => {
      if (cancelled) return
      host = connectVisualEditor({
        enabled: true,
        position: 'top',
        refresh: refreshAll,
        navigate: (href) => goto(href),
      })
    })
    return () => {
      cancelled = true
      host?.destroy()
      host = undefined
    }
  })
  $effect(() => host?.setPath(page.url.pathname + page.url.search))
</script>

{@render children()}
