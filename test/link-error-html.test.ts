import {describe, expect, it} from 'vitest'
import {renderPreviewLinkErrorHtml} from '../src/server/link-error-html'

describe('renderPreviewLinkErrorHtml', () => {
  it('renders an escaped, noindex Presentation ErrorCard HTML page', () => {
    const expired = renderPreviewLinkErrorHtml({
      expired: true,
      brand: {title: 'Acme <Store>'},
      studioPath: '/studio',
    })
    expect(expired).toContain('<meta name="robots" content="noindex" />')
    expect(expired).toContain('Preview link expired · Acme &lt;Store&gt;')
    expect(expired).toContain('This preview link has expired')
    expect(expired).toContain('Preview links open for 2 days.')
    expect(expired).toContain('href="/studio">Open Studio</a>')

    const unavailable = renderPreviewLinkErrorHtml({
      expired: false,
      brand: {title: 'Acme'},
    })
    expect(unavailable).toContain('Preview link error · Acme')
    expect(unavailable).toContain('This preview link couldn’t be opened')
    expect(unavailable).toContain('Something went wrong on our side.')
  })
})
