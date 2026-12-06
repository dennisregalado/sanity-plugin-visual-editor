<script lang="ts">
  let {data} = $props()
  let element: HTMLDivElement

  // Remounts when `data` changes, as Next.js's `PreviewBarFrame` does.
  $effect(() => {
    const barData = data
    let cancelled = false
    let unmount: (() => void) | undefined
    import('sanity-plugin-visual-editor/bar').then(({mountPreviewBar}) => {
      if (!cancelled) unmount = mountPreviewBar(element, barData)
    })
    return () => {
      cancelled = true
      unmount?.()
    }
  })
</script>

<div bind:this={element} style="height: 100%"></div>
