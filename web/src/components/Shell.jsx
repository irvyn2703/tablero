import { useEffect, useLayoutEffect, useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigate, useOutletContext, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { brandVars, isAdmin } from '../lib/format'
import { toggleTheme } from '../lib/theme'
import { Alert, useFeedback } from './ui'

const links = [
  ['', 'Tablero', 'board'],
  ['calendario', 'Calendario', 'calendar'],
  ['versiones', 'Versiones', 'versions'],
]

const railKey = 'tablero-rail'

const adminLinks = [
  ['estados', 'Estados', 'states'],
  ['miembros', 'Miembros', 'people'],
  ['repos', 'Repos', 'repos'],
  ['ligas', 'Ligas', 'links'],
  ['automatizacion', 'Automatización', 'auto'],
  ['diseno', 'Diseño', 'design'],
]

export function Shell() {
  const { session } = useOutletContext()
  const { companyId } = useParams()
  const navigate = useNavigate()
  const [company, setCompany] = useState(null)
  const [role, setRole] = useState('')
  const [error, setError] = useState('')
  const [menuOpen, setMenuOpen] = useState(false)
  const [railHidden, setRailHidden] = useState(() => {
    try { return localStorage.getItem(railKey) === 'hidden' } catch { return false }
  })
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme || 'light')
  const [logoUrl, setLogoUrl] = useState('')
  const { pathname } = useLocation()
  const { busy, run } = useFeedback()

  useEffect(() => { setMenuOpen(false) }, [pathname])

  useLayoutEffect(() => {
    const root = document.documentElement
    const style = brandVars(company, theme)
    for (const [key, value] of Object.entries(style)) root.style.setProperty(key, value)
    return () => {
      for (const key of Object.keys(style)) root.style.removeProperty(key)
    }
  }, [company, theme])

  useEffect(() => {
    if (!company?.logo_path) {
      setLogoUrl('')
      return undefined
    }
    let alive = true
    supabase.storage.from('company-logos').createSignedUrl(company.logo_path, 3600).then(({ data }) => {
      if (alive) setLogoUrl(data?.signedUrl || '')
    })
    return () => { alive = false }
  }, [company?.logo_path])

  useEffect(() => {
    if (!menuOpen) return undefined
    function onKey(event) {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [menuOpen])

  useEffect(() => {
    let alive = true
    supabase
      .from('company_members')
      .select('role, companies(id, name, slug, policy, ticket_prefix, brand_color, accent_color, background_color, logo_path)')
      .eq('company_id', companyId)
      .eq('user_id', session.user.id)
      .maybeSingle()
      .then(({ data, error: loadError }) => {
        if (!alive) return
        if (loadError || !data?.companies) {
          setError('No perteneces a esta empresa.')
          return
        }
        setRole(data.role)
        setCompany(data.companies)
      })
    return () => { alive = false }
  }, [companyId, session.user.id])

  function hideRail(hidden) {
    setRailHidden(hidden)
    try { localStorage.setItem(railKey, hidden ? 'hidden' : 'shown') } catch { /* sigue en esta visita */ }
  }

  function signOut() {
    return run('leave', async () => {
      await supabase.auth.signOut()
      navigate('/entrar')
    })
  }

  if (error) {
    return <main className="main"><Alert>{error}</Alert></main>
  }
  if (!company) {
    return <main className="main"><p className="quiet">Un momento.</p></main>
  }

  const items = isAdmin(role) ? [...links, ...adminLinks] : links

  return (
    <div className={railHidden ? 'shell is-collapsed' : 'shell'}>
      {menuOpen && <button className="menu-shade" type="button" aria-label="Cerrar menú" onClick={() => setMenuOpen(false)} />}
      <aside className={menuOpen ? 'rail is-open' : 'rail'}>
        <button
          className="rail-fold"
          type="button"
          aria-expanded={!railHidden}
          aria-label={railHidden ? 'Mostrar menú' : 'Ocultar menú'}
          onClick={() => hideRail(!railHidden)}
        >
          <RailIcon name="chevron" />
        </button>
        <div className="rail-top">
          <NavLink to="/" className="mark">
            {logoUrl ? <img className="mark-logo" src={logoUrl} alt="" /> : <i aria-hidden="true" />}
            <div className="mark-copy">
              <strong>Tablero</strong>
              <span>{company.name}</span>
            </div>
          </NavLink>
        </div>
        <button
          className="menu-toggle"
          type="button"
          aria-expanded={menuOpen}
          aria-controls="company-nav"
          onClick={() => setMenuOpen((open) => !open)}
        >
          <span className="menu-bars" aria-hidden="true" />
          <span className="menu-label">{menuOpen ? 'Cerrar menú' : 'Abrir menú'}</span>
        </button>
        <div className="drawer" id="company-nav">
          <nav className="nav">
            {items.map(([path, label, icon]) => (
              <NavLink
                key={label}
                to={path}
                end={path === ''}
                title={label}
                className={({ isActive }) => (isActive ? 'active' : undefined)}
                onClick={() => setMenuOpen(false)}
              >
                <RailIcon name={icon} />
                <span className="nav-label">{label}</span>
              </NavLink>
            ))}
          </nav>
          <div className="rail-foot">
            <button
              className="btn quiet rail-action"
              type="button"
              aria-label={theme === 'dark' ? 'Modo claro' : 'Modo oscuro'}
              onClick={() => setTheme(toggleTheme())}
            >
              <RailIcon name={theme === 'dark' ? 'sun' : 'moon'} />
              <span className="foot-label">{theme === 'dark' ? 'Modo claro' : 'Modo oscuro'}</span>
            </button>
            <button
              className="btn quiet rail-action"
              type="button"
              aria-label="Salir"
              disabled={Boolean(busy)}
              aria-busy={busy === 'leave' || undefined}
              onClick={signOut}
            >
              <RailIcon name="leave" />
              <span className="foot-label">{busy === 'leave' ? 'Saliendo…' : 'Salir'}</span>
            </button>
          </div>
        </div>
      </aside>
      <div className="main">
        <Outlet context={{ session, company, role, patchCompany: (partial) => setCompany((current) => ({ ...current, ...partial })) }} />
      </div>
    </div>
  )
}

function RailIcon({ name }) {
  return (
    <svg className="rail-icon" viewBox="0 0 18 18" aria-hidden="true">
      {railGlyph[name]}
    </svg>
  )
}

const railGlyph = {
  board: (
    <>
      <rect x="2.6" y="3.1" width="3.5" height="11.8" rx="0.7" />
      <rect x="7.25" y="3.1" width="3.5" height="7.2" rx="0.7" />
      <rect x="11.9" y="3.1" width="3.5" height="11.8" rx="0.7" />
    </>
  ),
  calendar: (
    <>
      <rect x="2.7" y="3.6" width="12.6" height="11" rx="1.2" />
      <path d="M2.7 7.3h12.6M6.2 2.5v2.6M11.8 2.5v2.6" />
    </>
  ),
  versions: (
    <>
      <path d="M3.1 8.3 8 3.5h5.4v5.4L8.6 14.2Z" />
      <circle className="dot" cx="11.2" cy="6.4" r="0.85" />
    </>
  ),
  states: (
    <>
      <path d="M6.3 5h8.2M6.3 9h8.2M6.3 13h6" />
      <circle className="dot" cx="3.5" cy="5" r="1" />
      <circle className="dot" cx="3.5" cy="9" r="1" />
      <circle className="dot" cx="3.5" cy="13" r="1" />
    </>
  ),
  people: (
    <>
      <circle cx="9" cy="5.8" r="2.15" />
      <path d="M4.1 14.4c.6-2.5 2.4-3.7 4.9-3.7s4.3 1.2 4.9 3.7" />
    </>
  ),
  repos: <path d="M2.7 6.3V14.3h12.6V6.3H9.5L8 4.2H2.7Z" />,
  links: (
    <>
      <path d="M7.3 10.7 5.7 12.3a2.15 2.15 0 1 1-3-3L4.3 7.7" />
      <path d="M10.7 7.3 12.3 5.7a2.15 2.15 0 1 1 3 3l-1.6 1.6" />
      <path d="M7.1 10.9 10.9 7.1" />
    </>
  ),
  auto: <path d="M10.1 2.3 4.7 10h3.9l-.9 5.7 5.7-7.8H9.6Z" />,
  design: (
    <>
      <path d="M11.1 2.8 15.2 6.9 7.1 15H3.1v-4Z" />
      <path d="M9.3 4.6 13.4 8.7" />
    </>
  ),
  moon: <path d="M12.7 11.6A5.1 5.1 0 1 1 6.2 3.4a4.2 4.2 0 0 0 6.5 8.2Z" />,
  sun: (
    <>
      <circle cx="9" cy="9" r="2.5" />
      <path d="M9 2.4v1.7M9 13.9V15.6M2.4 9h1.7M13.9 9h1.7M4.3 4.3l1.2 1.2M12.5 12.5l1.2 1.2M13.7 4.3l-1.2 1.2M5.5 12.5l-1.2 1.2" />
    </>
  ),
  leave: (
    <>
      <path d="M7.3 3.2H3.5v11.6h3.8" />
      <path d="M8 9h7.1" />
      <path d="M12.3 6.1 15.2 9l-2.9 2.9" />
    </>
  ),
  chevron: <path d="M11.1 4.1 6.3 9l4.8 4.9" />,
}
