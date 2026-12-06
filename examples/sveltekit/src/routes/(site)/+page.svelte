<script lang="ts">
  import {sanityAttr} from 'sanity-plugin-visual-editor'

  let {data} = $props()
  const preview = $derived(data.preview)
  const pageDoc = $derived(data.pageDoc)
</script>

{#if pageDoc}
  <h1 {...sanityAttr(pageDoc, 'heading', {enabled: preview})}>
    {pageDoc.heading}
  </h1>

  {#each pageDoc.sections ?? [] as section (section._key)}
    <section
      {...sanityAttr(pageDoc, ['sections', {_key: section._key}, 'title'], {enabled: preview})}
    >
      {section.title}
    </section>
  {/each}
{:else}
  <h1>No homepage yet</h1>
{/if}
