---
'sanity-plugin-visual-editor': patch
---

A bar placed at the top (`position: 'top'`) no longer disappears after a menu closes. Opening a menu focuses its selected row before the bar reports the menu open, while the bar's wrapper still clips the frame, so the browser scrolled the wrapper to reveal that row; once the menu closed, the bar sat outside its own strip. The wrapper now never scrolls. Timing-dependent, so not every switch showed it; found by the new browser tests. No change to the bar's look otherwise.
