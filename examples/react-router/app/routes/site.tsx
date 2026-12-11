import {Link, Outlet} from 'react-router'

// Site chrome lives in this layout, so the bar's own page (`/__visual-editor`) stays bare.
export default function Site() {
  return (
    <>
      <header>
        <Link to="/">My Store</Link>
      </header>
      <main>
        <Outlet />
      </main>
    </>
  )
}
