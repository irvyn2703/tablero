import { useEffect, useState } from 'react'
import { Link, useOutletContext, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { canEdit, messageFrom, ticketKey } from '../lib/format'
import { laneLabel, suggestVersionBranch } from '../lib/route'
import { ActionButton, Alert, Done, HotfixTape, useFeedback } from '../components/ui'

const UNCATEGORIZED = 'none'
const LANES = ['hotfix', 'small', 'large']

function catStorageKey(userId, companyId) {
  return `tablero-version-cats:${userId}:${companyId}`
}

function readPickedCats(userId, companyId) {
  try {
    const parsed = JSON.parse(localStorage.getItem(catStorageKey(userId, companyId)) || '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.filter((id) => id === UNCATEGORIZED || (typeof id === 'string' && id.length > 0))
  } catch {
    return []
  }
}

function storePickedCats(userId, companyId, next) {
  try {
    localStorage.setItem(catStorageKey(userId, companyId), JSON.stringify(next))
  } catch {
    // The choice still holds for this visit.
  }
}

function dayLabel(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || '')
  if (!match) return ''
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', year: 'numeric' }).format(date)
}

function versionWhen(version) {
  const start = dayLabel(version.starts_on)
  const end = dayLabel(version.ends_on)
  if (start && end) return `${start} al ${end}`
  if (start) return `Desde ${start}`
  if (end) return `Hasta ${end}`
  return 'Sin fechas'
}

export function Versions() {
  const { companyId } = useParams()
  const { company, role, session } = useOutletContext()
  const userId = session.user.id
  const editable = canEdit(role)
  const [versions, setVersions] = useState([])
  const [categories, setCategories] = useState([])
  const [pickedCats, setPickedCats] = useState(() => readPickedCats(userId, companyId))
  const [tickets, setTickets] = useState([])
  const [name, setName] = useState('')
  const [starts, setStarts] = useState('')
  const [ends, setEnds] = useState('')
  const [branch, setBranch] = useState('')
  const [branchTouched, setBranchTouched] = useState(false)
  const [categoryName, setCategoryName] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [picked, setPicked] = useState({})
  const [error, setError] = useState('')
  const { busy, done, mark, run } = useFeedback()

  const categoryLabel = categories.find((item) => item.id === categoryId)?.name || ''
  const suggestedBranch = suggestVersionBranch(categoryLabel, name)

  async function load() {
    const forUser = userId
    const forCompany = companyId
    const [versionRes, categoryRes, ticketRes] = await Promise.all([
      supabase.from('versions').select('id, name, category_id, starts_on, ends_on, branch_name, created_at').eq('company_id', companyId).order('created_at', { ascending: false }),
      supabase.from('version_categories').select('id, name').eq('company_id', companyId).order('name'),
      supabase.from('ticket_rows').select('id, public_number, title, status_kind, status_name, version_id, rank, parent_id, hotfix, lane, is_large').eq('company_id', companyId).order('rank'),
    ])
    const failed = [versionRes, categoryRes, ticketRes].find((item) => item.error)
    if (failed) setError(messageFrom(failed.error))
    else {
      setVersions(versionRes.data ?? [])
      setCategories(categoryRes.data ?? [])
      setTickets(ticketRes.data ?? [])
      const known = new Set((categoryRes.data ?? []).map((item) => item.id))
      setPickedCats((current) => {
        const next = current.filter((id) => id === UNCATEGORIZED || known.has(id))
        if (next.length !== current.length) storePickedCats(forUser, forCompany, next)
        return next
      })
    }
  }

  useEffect(() => {
    setPickedCats(readPickedCats(userId, companyId))
    load()
  }, [companyId, userId])

  function toggleCat(id) {
    setPickedCats((current) => {
      const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
      storePickedCats(userId, companyId, next)
      return next
    })
  }

  function inside(versionId) {
    return tickets.filter((ticket) => ticket.version_id === versionId && !ticket.parent_id)
  }

  function childrenOf(parentId) {
    return tickets.filter((ticket) => ticket.parent_id === parentId)
  }

  function available() {
    return tickets.filter((ticket) => ticket.status_kind === 'close' && !ticket.version_id && !ticket.parent_id)
  }

  async function addCategory(event) {
    event.preventDefault()
    await run('front', async () => {
      setError('')
      if (!categoryName.trim()) {
        setError('La categoría lleva nombre.')
        return false
      }
      const { data, error: insertError } = await supabase.from('version_categories').insert({
        company_id: companyId,
        name: categoryName.trim(),
      }).select('id').single()
      if (insertError) {
        setError(insertError.code === '23505' ? 'Ya existe esa categoría de versión.' : messageFrom(insertError))
        return false
      }
      setCategoryName('')
      setCategoryId(data.id)
      await load()
    }, 'Categoría creada.')
  }

  function removeCategory(id) {
    return run(`front-${id}`, async () => {
      setError('')
      const { error: deleteError } = await supabase
        .from('version_categories')
        .delete()
        .eq('id', id)
        .eq('company_id', companyId)
      if (deleteError) {
        setError(messageFrom(deleteError))
        return false
      }
      if (categoryId === id) setCategoryId('')
      setPickedCats((current) => {
        const next = current.filter((item) => item !== id)
        if (next.length !== current.length) storePickedCats(userId, companyId, next)
        return next
      })
      await load()
    }, 'Categoría quitada. Las versiones quedan sin categoría.')
  }

  async function addVersion(event) {
    event.preventDefault()
    await run('add', async () => {
      setError('')
      if (!categoryId) {
        setError('Elige la categoría de la versión. Así no se mezcla móvil con dash.')
        return false
      }
      if (!name.trim()) {
        setError('La versión lleva nombre.')
        return false
      }
      if (!starts || !ends) {
        setError('La versión lleva inicio y fin.')
        return false
      }
      if (ends < starts) {
        setError('El fin va después del inicio.')
        return false
      }
      const branchName = (branchTouched ? branch : suggestedBranch).trim()
      if (!branchName) {
        setError('La versión lleva el nombre de su rama temporal.')
        return false
      }
      if (!/^[A-Za-z0-9._/-]+$/.test(branchName)) {
        setError('La rama temporal solo lleva letras, números, punto, guion o diagonal.')
        return false
      }
      const { error: insertError } = await supabase.from('versions').insert({
        company_id: companyId,
        name: name.trim(),
        category_id: categoryId,
        starts_on: starts,
        ends_on: ends,
        branch_name: branchName,
      })
      if (insertError) {
        setError(insertError.code === '23505' ? 'Ya existe esa versión o esa rama en esa categoría.' : messageFrom(insertError))
        return false
      }
      setName('')
      setStarts('')
      setEnds('')
      setBranch('')
      setBranchTouched(false)
      await load()
    }, 'Versión agregada.')
  }

  function saveSpan(version, startsOn, endsOn) {
    const start = startsOn || null
    const end = endsOn || null
    if (start && end && end < start) {
      setError('El fin va después del inicio.')
      return
    }
    return run(`dates-${version.id}`, async () => {
      setError('')
      const { error: updateError } = await supabase
        .from('versions')
        .update({ starts_on: start, ends_on: end })
        .eq('id', version.id)
        .eq('company_id', companyId)
      if (updateError) {
        setError(messageFrom(updateError))
        return false
      }
      await load()
    }, 'Fechas guardadas.')
  }

  function place(versionId) {
    const ticketId = picked[versionId]
    if (!ticketId) return
    return run(`place-${versionId}`, async () => {
      setError('')
      const { error: updateError } = await supabase
        .from('tickets')
        .update({ version_id: versionId })
        .eq('id', ticketId)
        .eq('company_id', companyId)
      if (updateError) {
        setError(messageFrom(updateError))
        return false
      }
      setPicked((current) => ({ ...current, [versionId]: '' }))
      await load()
    }, 'Ticket metido en la versión.')
  }

  function takeOut(ticketId) {
    return run(`out-${ticketId}`, async () => {
      setError('')
      const { error: updateError } = await supabase
        .from('tickets')
        .update({ version_id: null })
        .eq('id', ticketId)
        .eq('company_id', companyId)
      if (updateError) {
        setError(messageFrom(updateError))
        return false
      }
      await load()
    }, 'Ticket fuera de la versión.')
  }

  function moveCategory(versionId, nextCategoryId) {
    return run(`category-${versionId}`, async () => {
      setError('')
      const { error: updateError } = await supabase
        .from('versions')
        .update({ category_id: nextCategoryId || null })
        .eq('id', versionId)
        .eq('company_id', companyId)
      if (updateError) {
        setError(updateError.code === '23505' ? 'Ya existe esa versión en esa categoría.' : messageFrom(updateError))
        return false
      }
      await load()
    }, 'Categoría guardada.')
  }

  function saveBranch(versionId, nextBranch, currentBranch) {
    const branchName = nextBranch.trim()
    if (!branchName || branchName === currentBranch) return
    if (!/^[A-Za-z0-9._/-]+$/.test(branchName)) {
      setError('La rama temporal solo lleva letras, números, punto, guion o diagonal.')
      return
    }
    return run(`branch-${versionId}`, async () => {
      setError('')
      const { error: updateError } = await supabase
        .from('versions')
        .update({ branch_name: branchName })
        .eq('id', versionId)
        .eq('company_id', companyId)
      if (updateError) {
        setError(updateError.code === '23505' ? 'Ya existe esa rama temporal.' : messageFrom(updateError))
        return false
      }
      await load()
    }, 'Rama temporal guardada.')
  }

  function removeVersion(versionId) {
    return run(`remove-${versionId}`, async () => {
      setError('')
      const { error: clearError } = await supabase
        .from('tickets')
        .update({ version_id: null })
        .eq('version_id', versionId)
        .eq('company_id', companyId)
      if (clearError) {
        setError(messageFrom(clearError))
        return false
      }
      const { error: deleteError } = await supabase
        .from('versions')
        .delete()
        .eq('id', versionId)
        .eq('company_id', companyId)
      if (deleteError) {
        setError(messageFrom(deleteError))
        return false
      }
      await load()
    }, 'Versión quitada.')
  }

  const loose = available()
  const lanes = [
    ...categories.map((category) => ({
      key: category.id,
      name: category.name,
      versions: versions.filter((version) => version.category_id === category.id),
    })),
    {
      key: 'none',
      name: 'Sin categoría',
      versions: versions.filter((version) => !version.category_id),
    },
  ].filter((lane) => lane.key === 'none' ? lane.versions.length : true)
  const visibleLanes = lanes.filter((lane) => pickedCats.length === 0 || pickedCats.includes(lane.key))
  const showCatFilter = categories.length > 0 || versions.some((version) => !version.category_id)

  function renderTicket(ticket) {
    return (
      <li key={ticket.id}>
        <div>
          <Link to={`/e/${companyId}/t/${ticket.id}`}>
            <em>{ticketKey(company.ticket_prefix, ticket.public_number)}</em>
            {ticket.hotfix && <HotfixTape where="key" />}
            <span>{ticket.title}</span>
          </Link>
          {childrenOf(ticket.id).length > 0 && (
            <p className="release-kids">
              {childrenOf(ticket.id).map((child) => (
                <Link key={child.id} to={`/e/${companyId}/t/${child.id}`}>
                  {child.hotfix && <HotfixTape where="key" />}
                  {ticketKey(company.ticket_prefix, child.public_number)} {child.status_name}
                </Link>
              ))}
            </p>
          )}
        </div>
        {editable && (
          <ActionButton
            name={`out-${ticket.id}`}
            busy={busy}
            pending="…"
            className="text-btn"
            type="button"
            onClick={() => takeOut(ticket.id)}
          >
            Quitar
          </ActionButton>
        )}
      </li>
    )
  }

  return (
    <section className="page">
      <div className="release-head">
        <div>
          <p className="kicker">Versiones</p>
          <h1>Lo que salió en cada entrega.</h1>
        </div>
        {editable && (
          <div className="release-forms">
          <form className="release-new" onSubmit={addCategory}>
            <label className="field">
              <span>Categoría de versión</span>
              <input
                value={categoryName}
                placeholder="Móvil, Dash"
                maxLength={40}
                onChange={(event) => setCategoryName(event.target.value)}
                required
              />
            </label>
            <ActionButton name="front" busy={busy} pending="Creando…" className="btn" type="submit">
              Crear
            </ActionButton>
          </form>
          <form className="release-new" onSubmit={addVersion}>
            <label className="field">
              <span>Categoría</span>
              <select value={categoryId} onChange={(event) => setCategoryId(event.target.value)} required>
                <option value="">{categories.length === 0 ? 'Crea Móvil o Dash' : 'Elegir'}</option>
                {categories.map((category) => (
                  <option key={category.id} value={category.id}>{category.name}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Nueva versión</span>
              <input
                value={name}
                placeholder="Nombre"
                maxLength={80}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </label>
            <label className="field">
              <span>Inicio</span>
              <input type="date" value={starts} onChange={(event) => setStarts(event.target.value)} required />
            </label>
            <label className="field">
              <span>Fin</span>
              <input type="date" value={ends} onChange={(event) => setEnds(event.target.value)} required />
            </label>
            <label className="field">
              <span>Rama temporal</span>
              <input
                value={branchTouched ? branch : suggestedBranch}
                placeholder={suggestedBranch || 'rama-temporal'}
                maxLength={120}
                onChange={(event) => {
                  setBranchTouched(true)
                  setBranch(event.target.value)
                }}
              />
            </label>
            <ActionButton name="add" busy={busy} pending="Agregando…" className="btn" type="submit">
              Agregar
            </ActionButton>
          </form>
          </div>
        )}
      </div>
      <Done name="front" mark={mark}>{done}</Done>
      <Done name={mark.startsWith('front-') ? mark : ''} mark={mark}>{done}</Done>
      <Done name="add" mark={mark}>{done}</Done>
      <Alert>{error}</Alert>
      {showCatFilter && (
        <div className="cat-bar">
          <div className="cat-list" role="group" aria-label="Filtrar por categoría">
            <button
              className={pickedCats.includes(UNCATEGORIZED) ? 'cat on' : 'cat'}
              type="button"
              aria-pressed={pickedCats.includes(UNCATEGORIZED)}
              onClick={() => toggleCat(UNCATEGORIZED)}
            >
              Sin categoría
            </button>
            {categories.map((category) => (
              <button
                className={pickedCats.includes(category.id) ? 'cat on' : 'cat'}
                type="button"
                key={category.id}
                aria-pressed={pickedCats.includes(category.id)}
                onClick={() => toggleCat(category.id)}
              >
                {category.name}
              </button>
            ))}
          </div>
        </div>
      )}
      {versions.length === 0 && categories.length === 0 && <p className="quiet">Todavía no hay versiones.</p>}
      {pickedCats.length > 0 && visibleLanes.length === 0 && <p className="quiet">Nada en esas categorías.</p>}
      {visibleLanes.map((lane) => (
      <section className="release-group" key={lane.key}>
        <header className="release-lane">
          <p className="kicker">{lane.name}</p>
          {editable && lane.key !== 'none' && (
            <ActionButton
              name={`front-${lane.key}`}
              busy={busy}
              pending="…"
              className="text-btn"
              type="button"
              onClick={() => removeCategory(lane.key)}
            >
              Quitar categoría
            </ActionButton>
          )}
        </header>
        {lane.versions.length === 0 && <p className="quiet">Todavía no hay versiones en {lane.name}.</p>}
      <div className="releases">
        {lane.versions.map((version) => {
          const held = inside(version.id)
          const count = held.length === 1 ? '1 ticket' : `${held.length} tickets`
          return (
            <article className="release" key={version.id}>
              <header>
                <div>
                  {editable
                    ? (
                      <label className="field">
                        <span className="quiet">Categoría</span>
                        <select
                          value={version.category_id || ''}
                          onChange={(event) => moveCategory(version.id, event.target.value)}
                        >
                          <option value="">Sin categoría</option>
                          {categories.map((category) => (
                            <option key={category.id} value={category.id}>{category.name}</option>
                          ))}
                        </select>
                      </label>
                    )
                    : <p className="kicker">{lane.name}</p>}
                  <h2>{version.name}</h2>
                  {editable
                    ? (
                      <>
                        <div className="release-dates">
                          <label className="field">
                            <span className="quiet">Inicio</span>
                            <input
                              type="date"
                              value={version.starts_on || ''}
                              onChange={(event) => saveSpan(version, event.target.value, version.ends_on)}
                            />
                          </label>
                          <label className="field">
                            <span className="quiet">Fin</span>
                            <input
                              type="date"
                              value={version.ends_on || ''}
                              onChange={(event) => saveSpan(version, version.starts_on, event.target.value)}
                            />
                          </label>
                        </div>
                        <label className="field">
                          <span className="quiet">Rama temporal</span>
                          <input
                            key={version.branch_name}
                            defaultValue={version.branch_name}
                            maxLength={120}
                            onBlur={(event) => saveBranch(version.id, event.target.value, version.branch_name)}
                          />
                        </label>
                      </>
                    )
                    : (
                      <>
                        <p className="release-when">{versionWhen(version)}</p>
                        <p className="quiet">Rama temporal {version.branch_name}</p>
                      </>
                    )}
                  <Done name={`dates-${version.id}`} mark={mark}>{done}</Done>
                </div>
                <span className="release-count">{count}</span>
              </header>
              {held.length === 0
                ? <p className="quiet">Mete aquí los tickets que se resolvieron en esta entrega.</p>
                : LANES.map((group) => {
                  const rows = held.filter((ticket) => (ticket.lane || 'small') === group)
                  return (
                    <div className="release-split" key={group}>
                      <p className="kicker">{laneLabel(group)}</p>
                      {rows.length === 0
                        ? <p className="quiet">Ninguno.</p>
                        : <ul>{rows.map(renderTicket)}</ul>}
                    </div>
                  )
                })}
              {editable && (
                <form className="release-add" onSubmit={(event) => { event.preventDefault(); place(version.id) }}>
                  <label className="field">
                    <span>Ticket resuelto</span>
                    <select
                      value={picked[version.id] || ''}
                      onChange={(event) => setPicked((current) => ({ ...current, [version.id]: event.target.value }))}
                    >
                      <option value="">{loose.length === 0 ? 'No hay pendientes' : 'Elegir'}</option>
                      {loose.map((ticket) => (
                        <option key={ticket.id} value={ticket.id}>
                          {ticket.hotfix ? 'Hot-fix · ' : ''}{ticketKey(company.ticket_prefix, ticket.public_number)} {ticket.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <ActionButton
                    name={`place-${version.id}`}
                    busy={busy}
                    pending="Metiendo…"
                    className="btn"
                    type="submit"
                    disabled={!picked[version.id]}
                  >
                    Meter
                  </ActionButton>
                </form>
              )}
              {editable && (
                <ActionButton
                  name={`remove-${version.id}`}
                  busy={busy}
                  pending="Quitando…"
                  className="text-btn release-remove"
                  type="button"
                  onClick={() => removeVersion(version.id)}
                >
                  Quitar versión
                </ActionButton>
              )}
            </article>
          )
        })}
      </div>
      </section>
      ))}
    </section>
  )
}
