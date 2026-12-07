---
'sanity-plugin-visual-editor': patch
---

Next.js: the preview bar no longer ends up in the server build. `PreviewBarFrame` and `PreviewLinkErrorFrame` load the bar from an effect, but Next bundles a client component's dynamic imports into the server output as well, so the bar, Sanity UI and the whole Studio behind the bar's Studio layer were shipped in the site's Worker. `next/client` now imports the bar through a private `package.json` `imports` entry (`#next-bar`) that resolves to the bar under the `browser` condition and to a small stub everywhere else.

The example site's Worker upload drops from 19.8 MiB (4.3 MiB gzipped) to 6.1 MiB (1.25 MiB gzipped), within the Workers Free plan's 3 MiB limit. The browser bundle and the bar are unchanged. No visual changes.
