<!--
  The preview bar for a SvelteKit site's root `+layout.svelte`: mounts the bar in the top window
  (or answers the Studio's Visual Editor in its frame), follows the realtime preview hub, and
  reruns `load` functions when content changes. Renders nothing.

  With no props, it reads `page.data.visualEditor`, which the root `+layout.server.ts` sets from
  `visualEditor.props(event)`. Props override it. Plain JavaScript (types in `index.d.ts`), so it
  compiles with no preprocessor.
-->
<script>
  import * as navigation from '$app/navigation'
  import {page} from '$app/state'

  let {enabled, basePath, direct, socketPath, eventsPath, position, live, onLiveChange} = $props()

  const fromServer = $derived(page.data?.visualEditor ?? {})
  // Primitives, so the bar re-mounts only when one of them changes, not on every navigation.
  const on = $derived((enabled ?? fromServer.enabled) === true)
  const base = $derived(basePath ?? fromServer.basePath)
  const remote = $derived(direct ?? fromServer.direct)
  const socket = $derived(socketPath ?? fromServer.socketPath)
  const events = $derived(eventsPath ?? fromServer.eventsPath)
  const following = $derived(live ?? fromServer.live)
  const edge = $derived(position ?? fromServer.position)

  /** `refreshAll` (Kit 2.27+, Kit 3) also refreshes remote functions; older Kit has `invalidateAll`. */
  function refresh() {
    return (navigation.refreshAll ?? navigation.invalidateAll)()
  }

  /** @type {import('../host').PreviewBarHost | undefined} */
  let host = $state.raw()

  $effect(() => {
    if (!on) return
    const options = {
      enabled: true,
      basePath: base,
      direct: remote,
      socketPath: socket,
      eventsPath: events,
      live: following,
      position: edge,
    }
    let cancelled = false
    /** @type {import('../host').PreviewBarHost | undefined} */
    let mounted
    import('../host').then(({connectVisualEditor}) => {
      if (cancelled) return
      mounted = connectVisualEditor({
        ...options,
        // `load` functions rerun with the new perspective cookie; component state stays.
        refresh,
        navigate: (href) => navigation.goto(href),
        // Read when a change arrives, so a new handler never re-mounts the bar.
        onLiveChange: (change) => (onLiveChange ? onLiveChange(change) : void refresh()),
      })
      host = mounted
    })
    return () => {
      cancelled = true
      mounted?.destroy()
      host = undefined
    }
  })

  // Keep the bar's path current after client-side navigation.
  $effect(() => {
    host?.setPath(page.url.pathname + page.url.search)
  })
</script>
