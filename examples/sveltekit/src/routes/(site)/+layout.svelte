<script lang="ts">
  // Site chrome lives in this group, so the bar's own page (`/__visual-editor`) stays bare.
  let {children} = $props()
</script>

<header><a href="/">My Store</a></header>
<main>{@render children()}</main>
