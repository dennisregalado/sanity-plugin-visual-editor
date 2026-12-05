<script lang="ts">
  import {createSanityAttr} from 'sanity-plugin-visual-editor'

  let {data} = $props()
  const attr = $derived(createSanityAttr(data.pageDoc, {enabled: data.preview}))
</script>

<h1 {...attr('title')}>{data.pageDoc.title}</h1>
