// `$app/state` for the SvelteKit component tests: a `page` whose fields are reactive when
// reassigned, like Kit's (`$state.raw`, so its data isn't proxied).
class Page {
  data = $state.raw({})
  url = $state.raw(new URL('https://shop.example/'))
}

export const page = new Page()
