import { useEffect, useState } from 'react'
import { Link, useNavigate, useOutletContext, useParams } from 'react-router-dom'
import { absolutePath, supabase } from '../lib/supabase'
import { autonomyLabel, canEdit, cleanApproxTime, estimateLabel, formatProgress, formatWhen, memberName, messageFrom, priorityLabel, ticketKey } from '../lib/format'
import { discardTicket, openTicketFile, takeFiles, uploadTicketFiles } from '../lib/files'
import { useLogoUrl } from '../lib/logo'
import { FilePicker, SavedFiles } from '../components/Files'
import { RepoChecks } from '../components/RepoChecks'
import { SprintField, VersionField } from '../components/PlanFields'
import { laneLabel } from '../lib/route'
import { Thread } from '../components/Thread'
import { ActionButton, Alert, Done, GithubFace, HotfixTape, Progress, Secret, TicketChips, useFeedback, writeClipboard } from '../components/ui'

function ChildComposer({ ticketId, members, busy, mark, done, run, onError, onCreated }) {
  const [title, setTitle] = useState('')
  const [estimate, setEstimate] = useState('m')
  const [priority, setPriority] = useState('3')
  const [autonomy, setAutonomy] = useState('suggest')
  const [assignee, setAssignee] = useState('')

  function create(event) {
    event.preventDefault()
    return run('child', async () => {
      onError('')
      const { error } = await supabase.rpc('create_child_ticket', {
        p_parent_id: ticketId,
        p_title: title.trim(),
        p_estimate: estimate,
        p_priority: Number(priority),
        p_autonomy: autonomy,
        p_assignee_id: assignee || null,
      })
      if (error) {
        onError(messageFrom(error))
        return false
      }
      setTitle('')
      onCreated()
    }, 'Hijo creado.')
  }

  return (
    <form className="panel" style={{ marginTop: '0.8rem' }} onSubmit={create}>
      <span className="quiet">Nuevo hijo</span>
      <div className="grid-2" style={{ marginTop: '0.6rem' }}>
        <label className="field">
          <span>Título</span>
          <input value={title} onChange={(event) => setTitle(event.target.value)} required disabled={Boolean(busy)} />
        </label>
        <label className="field">
          <span>Tamaño</span>
          <select value={estimate} onChange={(event) => setEstimate(event.target.value)} disabled={Boolean(busy)}>
            {Object.entries(estimateLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="field">
          <span>Prioridad</span>
          <select value={priority} onChange={(event) => setPriority(event.target.value)} disabled={Boolean(busy)}>
            {Object.entries(priorityLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="field">
          <span>Autonomía</span>
          <select value={autonomy} onChange={(event) => setAutonomy(event.target.value)} disabled={Boolean(busy)}>
            {Object.entries(autonomyLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="field">
          <span>Asignado</span>
          <select value={assignee} onChange={(event) => setAssignee(event.target.value)} disabled={Boolean(busy)}>
            <option value="">Sin asignar</option>
            {members.map((member) => <option key={member.user_id} value={member.user_id}>{memberName(member)}</option>)}
          </select>
        </label>
      </div>
      <p className="quiet">Nace en el primer estado. La rama y los repos se completan en su ficha.</p>
      <ActionButton name="child" busy={busy} pending="Creando…" className="btn" type="submit" style={{ marginTop: '0.8rem' }}>
        Crear hijo
      </ActionButton>
      <Done name="child" mark={mark}>{done}</Done>
    </form>
  )
}

export function Ticket() {
  const navigate = useNavigate()
  const { companyId, ticketId } = useParams()
  const { company, role } = useOutletContext()
  const logoUrl = useLogoUrl(company?.logo_path)
  const editable = canEdit(role)
  const [ticket, setTicket] = useState(null)
  const [statuses, setStatuses] = useState([])
  const [members, setMembers] = useState([])
  const [sprints, setSprints] = useState([])
  const [savedSprintId, setSavedSprintId] = useState(null)
  const [versions, setVersions] = useState([])
  const [versionCategories, setVersionCategories] = useState([])
  const [repos, setRepos] = useState([])
  const [chosenRepos, setChosenRepos] = useState([])
  const [categories, setCategories] = useState([])
  const [chosenCategories, setChosenCategories] = useState([])
  const [events, setEvents] = useState([])
  const [messages, setMessages] = useState([])
  const [pulls, setPulls] = useState([])
  const [savedFiles, setSavedFiles] = useState([])
  const [picked, setPicked] = useState([])
  const [error, setError] = useState('')
  const [tracking, setTracking] = useState(null)
  const [children, setChildren] = useState([])
  const [parentTicket, setParentTicket] = useState(null)
  const { busy, done, mark, run } = useFeedback()

  async function load() {
    const [ticketRes, statusRes, memberRes, sprintRes, versionRes, versionCategoryRes, repoRes, linkRes, categoryRes, categoryLinkRes, eventRes, messageRes, pullRes, fileRes, childRes] = await Promise.all([
      supabase.from('ticket_rows').select('*').eq('id', ticketId).maybeSingle(),
      supabase.from('statuses').select('id, name, allows_delete').eq('company_id', companyId).order('position'),
      supabase.from('company_members').select('user_id, alias, github').eq('company_id', companyId),
      supabase.from('sprints').select('id, name, starts_on, ends_on').eq('company_id', companyId).order('starts_on'),
      supabase.from('versions').select('id, name, category_id, branch_name').eq('company_id', companyId).order('created_at', { ascending: false }),
      supabase.from('version_categories').select('id, name').eq('company_id', companyId).order('name'),
      supabase.from('repos').select('id, github_full_name, source_branch, default_branch').eq('company_id', companyId),
      supabase.from('ticket_repos').select('repo_id').eq('ticket_id', ticketId),
      supabase.from('categories').select('id, name').eq('company_id', companyId).order('name'),
      supabase.from('ticket_categories').select('category_id').eq('ticket_id', ticketId),
      supabase.from('ticket_events').select('id, body, visibility, created_at').eq('ticket_id', ticketId).order('created_at'),
      supabase.from('ticket_messages').select('id, side, author_label, body, created_at').eq('ticket_id', ticketId).order('created_at'),
      supabase.from('pull_requests').select('id, url, created_at').eq('ticket_id', ticketId).order('created_at'),
      supabase.from('ticket_files').select('id, name, mime, byte_size, object_path, created_at').eq('ticket_id', ticketId).order('created_at'),
      supabase.from('ticket_rows').select('id, public_number, title, progress, status_name').eq('parent_id', ticketId).order('public_number'),
    ])
    const failed = [ticketRes, statusRes, memberRes, sprintRes, versionRes, versionCategoryRes, repoRes, linkRes, categoryRes, categoryLinkRes, eventRes, messageRes, pullRes, fileRes, childRes].find((item) => item.error)
    if (failed) {
      setError(messageFrom(failed.error))
      return
    }
    const row = ticketRes.data
    setTicket(row)
    setSavedSprintId(row?.sprint_id || null)
    setChildren(childRes.data ?? [])
    if (row?.parent_id) {
      const parentRes = await supabase.from('ticket_rows').select('id, public_number, title').eq('id', row.parent_id).maybeSingle()
      if (parentRes.error) {
        setError(messageFrom(parentRes.error))
        return
      }
      setParentTicket(parentRes.data)
    } else {
      setParentTicket(null)
    }
    setStatuses(statusRes.data ?? [])
    setMembers(memberRes.data ?? [])
    setSprints(sprintRes.data ?? [])
    setVersions(versionRes.data ?? [])
    setVersionCategories(versionCategoryRes.data ?? [])
    setRepos(repoRes.data ?? [])
    setChosenRepos((linkRes.data ?? []).map((link) => link.repo_id))
    setCategories(categoryRes.data ?? [])
    setChosenCategories((categoryLinkRes.data ?? []).map((link) => link.category_id))
    setEvents(eventRes.data ?? [])
    setMessages((messageRes.data ?? []).map((message) => ({
      id: message.id,
      side: message.side,
      name: message.author_label,
      body: message.body,
      at: message.created_at,
    })))
    setPulls(pullRes.data ?? [])
    setSavedFiles(fileRes.data ?? [])
  }

  useEffect(() => { load() }, [ticketId, companyId])

  useEffect(() => { setTracking(null) }, [ticketId])

  function discard() {
    const key = ticketKey(company.ticket_prefix, ticket.public_number)
    return run('delete', async () => {
      setError('')
      const result = await discardTicket(ticketId, key)
      if (result.cancelled) return false
      if (result.error) {
        setError(messageFrom(result.error))
        return false
      }
      navigate(`/e/${companyId}`)
    }, 'Ticket eliminado.')
  }

  function copyTracking() {
    return run('tracking', async () => {
      setError('')
      let next = tracking
      if (!next?.url) {
        const { data, error: linkError } = await supabase.rpc('tracking_link', { p_ticket_id: ticketId })
        if (linkError || !data?.token) {
          setError(messageFrom(linkError))
          return false
        }
        next = { url: absolutePath(`/t/${data.token}`), renewed: Boolean(data.renewed) }
        setTracking(next)
      }
      await writeClipboard(next.url)
    }, 'Liga copiada.')
  }

  function sendMessage(body) {
    return run('message', async () => {
      setError('')
      const { error: sendError } = await supabase.rpc('post_ticket_message', {
        p_ticket_id: ticketId,
        p_body: body,
      })
      if (sendError) {
        setError(messageFrom(sendError))
        return false
      }
      load()
    }, 'Mensaje enviado.')
  }

  function patch(partial) {
    setTicket((current) => ({ ...current, ...partial }))
  }

  async function saveFields(event) {
    event.preventDefault()
    if (!editable) return
    await run('fields', async () => {
      setError('')
      const { error: updateError } = await supabase.from('tickets').update({
        title: ticket.title,
        body: ticket.body,
        priority: Number(ticket.priority),
        estimate: ticket.estimate,
        autonomy: ticket.autonomy,
        approx_time: cleanApproxTime(ticket.approx_time),
        hotfix: Boolean(ticket.hotfix),
        assignee_id: ticket.assignee_id || null,
        sprint_id: ticket.parent_id ? null : (ticket.sprint_id || null),
        version_id: ticket.parent_id ? null : (ticket.version_id || null),
        is_large: Boolean(ticket.is_large),
      }).eq('id', ticketId)
      if (updateError) {
        setError(messageFrom(updateError))
        return false
      }
      const { error: clearError } = await supabase.from('ticket_repos').delete().eq('ticket_id', ticketId).eq('company_id', companyId)
      if (clearError) {
        setError(messageFrom(clearError))
        return false
      }
      if (chosenRepos.length > 0) {
        const { error: linkError } = await supabase.from('ticket_repos').insert(
          chosenRepos.map((repoId) => ({ company_id: companyId, ticket_id: ticketId, repo_id: repoId })),
        )
        if (linkError) {
          setError(messageFrom(linkError))
          return false
        }
      }
      const { error: clearCategories } = await supabase.from('ticket_categories').delete().eq('ticket_id', ticketId).eq('company_id', companyId)
      if (clearCategories) {
        setError(messageFrom(clearCategories))
        return false
      }
      if (chosenCategories.length === 0) {
        setSavedSprintId(ticket.sprint_id || null)
        load()
        return
      }
      const { error: categoryError } = await supabase.from('ticket_categories').insert(
        chosenCategories.map((categoryId) => ({ company_id: companyId, ticket_id: ticketId, category_id: categoryId })),
      )
      if (categoryError) {
        setError(messageFrom(categoryError))
        return false
      }
      setSavedSprintId(ticket.sprint_id || null)
      load()
    }, 'Ficha guardada.')
  }

  async function saveProgress(event) {
    event.preventDefault()
    if (!editable) return
    await run('progress', async () => {
      setError('')
      const { error: progressError } = await supabase.rpc('set_ticket_progress', {
        p_ticket_id: ticketId,
        p_status_id: ticket.status_id,
        p_local: Number(ticket.local_percent),
      })
      if (progressError) {
        setError(messageFrom(progressError))
        return false
      }
      load()
    }, 'Avance guardado.')
  }

  const hasChildren = children.length > 0

  if (!ticket) {
    return (
      <section className="page">
        <Alert>{error}</Alert>
        {!error && <p className="quiet">Un momento.</p>}
      </section>
    )
  }

  const assigned = members.find((member) => member.user_id === ticket.assignee_id)

  return (
    <section className="page">
      <p className="brand-name">
        {logoUrl && <img className="report-logo" src={logoUrl} alt="" />}
        <Link className="kicker" to={`/e/${companyId}`}>{company.name}</Link>
      </p>
      {ticket.hotfix && <HotfixTape where="page" />}
      <div className="row">
        <h1>{ticketKey(company.ticket_prefix, ticket.public_number)} {ticket.title}</h1>
        <div className="cluster">
          {editable && (
            <ActionButton name="tracking" busy={busy} pending="Copiando…" className="btn quiet" type="button" onClick={copyTracking}>
              Copiar liga de seguimiento
            </ActionButton>
          )}
          {editable && !hasChildren && statuses.some((status) => status.id === ticket.status_id && status.allows_delete) && (
            <button className="btn danger" type="button" disabled={Boolean(busy)} onClick={discard}>
              Eliminar
            </button>
          )}
        </div>
      </div>
      <Secret
        label="Liga de seguimiento"
        value={tracking?.url || ''}
        copyLabel="Copiar liga"
        hint={tracking?.renewed
          ? 'La liga anterior ya no abre. Comparte esta.'
          : 'Es la misma liga de cuando se reportó.'}
      />
      <Done name="tracking" mark={mark}>{done}</Done>
      {parentTicket && (
        <p className="quiet">
          Hijo de <Link to={`/e/${companyId}/t/${parentTicket.id}`}>{ticketKey(company.ticket_prefix, parentTicket.public_number)} {parentTicket.title}</Link>
        </p>
      )}
      {(ticket.contact_name || ticket.contact_email) && (
        <p className="quiet">
          {ticket.contact_name && <>Lo pidió {ticket.contact_name}</>}
          {ticket.contact_name && ticket.contact_email && ' · '}
          {ticket.contact_email}
        </p>
      )}
      <TicketChips priority={ticket.priority} estimate={ticket.estimate} />
      <p className="quiet">
        {laneLabel(ticket.lane)}. La rama {ticketKey(company.ticket_prefix, ticket.public_number)} nace de {ticket.from_branch || 'main'}. El primer pull apunta a develop.
      </p>
      <Progress value={ticket.progress} />
      <Alert>{error}</Alert>
      <form onSubmit={saveFields} className="panel" style={{ marginTop: '1rem' }}>
        <div className="grid-2">
          <label className="field">
            <span>Título</span>
            <input value={ticket.title} onChange={(event) => patch({ title: event.target.value })} required disabled={!editable} />
          </label>
          <label className="field">
            <span>Prioridad</span>
            <select value={ticket.priority} onChange={(event) => patch({ priority: event.target.value })} disabled={!editable}>
              {Object.entries(priorityLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Tamaño</span>
            <select value={ticket.estimate} onChange={(event) => patch({ estimate: event.target.value })} disabled={!editable}>
              {Object.entries(estimateLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Tiempo aproximado</span>
            <input
              value={ticket.approx_time ?? ''}
              onChange={(event) => patch({ approx_time: event.target.value })}
              maxLength={40}
              placeholder="1 semana y 2 días"
              disabled={!editable}
            />
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              checked={Boolean(ticket.hotfix)}
              onChange={(event) => patch({ hotfix: event.target.checked })}
              disabled={!editable}
            />
            <span>Hot-fix</span>
          </label>
          <label className="field">
            <span>Autonomía</span>
            <select value={ticket.autonomy} onChange={(event) => patch({ autonomy: event.target.value })} disabled={!editable}>
              {Object.entries(autonomyLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <div className="assignee-pick">
            <GithubFace login={assigned?.github} name={memberName(assigned)} linked />
            <label className="field">
              <span>Asignado</span>
              <select value={ticket.assignee_id || ''} onChange={(event) => patch({ assignee_id: event.target.value })} disabled={!editable}>
                <option value="">Sin asignar</option>
                {members.map((member) => <option key={member.user_id} value={member.user_id}>{memberName(member)}</option>)}
              </select>
            </label>
          </div>
          {!ticket.parent_id && (
            <SprintField
              sprints={sprints}
              value={ticket.sprint_id}
              keepId={savedSprintId}
              disabled={!editable}
              onChange={(sprintId) => patch({ sprint_id: sprintId })}
            />
          )}
          {!ticket.parent_id && (
            <VersionField
              versions={versions}
              categories={versionCategories}
              value={ticket.version_id}
              disabled={!editable}
              onChange={(versionId) => patch({ version_id: versionId })}
            />
          )}
        </div>
        {!ticket.parent_id && (
          <label className="check-row" style={{ marginTop: '0.8rem' }}>
            <input
              type="checkbox"
              checked={Boolean(ticket.is_large)}
              disabled={!editable}
              onChange={(event) => patch({ is_large: event.target.checked })}
            />
            <span>Cambio grande</span>
          </label>
        )}
        <RepoChecks
          repos={repos}
          chosen={chosenRepos}
          disabled={!editable}
          onChange={(repoId, checked) => setChosenRepos((current) => (
            checked ? [...current, repoId] : current.filter((id) => id !== repoId)
          ))}
        />
        <div className="field" style={{ marginTop: '0.8rem' }}>
          <span>Categorías</span>
          {categories.length === 0
            ? <p className="quiet">Agrégalas en el tablero. Un ticket puede llevar varias.</p>
            : categories.map((category) => (
              <label className="check-row" key={category.id}>
                <input
                  type="checkbox"
                  checked={chosenCategories.includes(category.id)}
                  disabled={!editable}
                  onChange={(event) => setChosenCategories((current) => (
                    event.target.checked
                      ? [...current, category.id]
                      : current.filter((id) => id !== category.id)
                  ))}
                />
                <span>{category.name}</span>
              </label>
            ))}
        </div>
        <label className="field" style={{ marginTop: '0.8rem' }}>
          <span>Descripción</span>
          <textarea value={ticket.body || ''} onChange={(event) => patch({ body: event.target.value })} disabled={!editable} />
        </label>
        {editable && (
          <ActionButton name="fields" busy={busy} pending="Guardando…" className="btn" type="submit" style={{ marginTop: '0.8rem' }}>
            Guardar ficha
          </ActionButton>
        )}
        <Done name="fields" mark={mark}>{done}</Done>
      </form>
      <SavedFiles
        files={savedFiles}
        editable={editable}
        busy={busy}
        onOpen={async (file) => {
          try {
            await openTicketFile(file)
          } catch (openError) {
            setError(messageFrom(openError))
          }
        }}
        onRemove={(file) => run(file.id, async () => {
          setError('')
          const removed = await supabase.storage.from('ticket-files').remove([file.object_path])
          if (removed.error) {
            setError(messageFrom(removed.error))
            return false
          }
          const { error: removeError } = await supabase.rpc('remove_ticket_file', { p_file_id: file.id })
          if (removeError) {
            setError(messageFrom(removeError))
            return false
          }
          load()
        }, 'Archivo quitado.')}
      />
      {editable && (
        <form className="panel" style={{ marginTop: '0.8rem' }} onSubmit={(event) => {
          event.preventDefault()
          run('upload', async () => {
            setError('')
            const failed = await uploadTicketFiles({ ticketId, files: picked })
            setPicked(failed.map((item) => item.file))
            if (failed.length) {
              setError(failed.map((item) => `${item.file.name}: ${item.error}`).join(' '))
              return false
            }
            load()
          }, 'Archivos subidos.')
        }}
        >
          <FilePicker
            files={picked}
            disabled={Boolean(busy)}
            onPick={(list) => {
              const next = takeFiles(picked, list)
              setPicked(next.files)
              setError(next.error)
            }}
            onRemove={(index) => setPicked((current) => current.filter((_, item) => item !== index))}
          />
          {picked.length > 0 && (
            <ActionButton name="upload" busy={busy} pending="Subiendo…" className="btn" type="submit" style={{ marginTop: '0.8rem' }}>
              Subir archivos
            </ActionButton>
          )}
          <Done name="upload" mark={mark}>{done}</Done>
        </form>
      )}
      {hasChildren && (
        <div className="panel" style={{ marginTop: '0.8rem' }}>
          <span className="quiet">Hijos</span>
          <ul className="child-list">
            {children.map((child) => (
              <li key={child.id}>
                <Link to={`/e/${companyId}/t/${child.id}`}>
                  <em>{ticketKey(company.ticket_prefix, child.public_number)}</em>
                  <span>{child.title}</span>
                </Link>
                <span>{child.status_name}</span>
                <span>{formatProgress(child.progress)}%</span>
              </li>
            ))}
          </ul>
          <p className="quiet">El estado lo marca el hijo que va más adelante. El cierre llega cuando ningún hijo sigue en un estado de trabajo; una pausa no lo detiene. La barra es el promedio de los hijos.</p>
        </div>
      )}
      {editable && !ticket.parent_id && (
        <ChildComposer
          ticketId={ticketId}
          members={members}
          busy={busy}
          mark={mark}
          done={done}
          run={run}
          onError={setError}
          onCreated={load}
        />
      )}
      {!hasChildren && (
      <form onSubmit={saveProgress} className="panel" style={{ marginTop: '0.8rem' }}>
        <div className="grid-2">
          <label className="field">
            <span>Estado</span>
            <select value={ticket.status_id} onChange={(event) => patch({ status_id: event.target.value })} disabled={!editable}>
              {statuses.map((status) => <option key={status.id} value={status.id}>{status.name}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Porcentaje del estado</span>
            <input
              type="number"
              min="0"
              max="100"
              value={ticket.local_percent}
              disabled={!editable}
              onChange={(event) => patch({ local_percent: event.target.value })}
            />
          </label>
        </div>
        {editable && (
          <ActionButton name="progress" busy={busy} pending="Guardando…" className="btn quiet" type="submit" style={{ marginTop: '0.8rem' }}>
            Guardar avance
          </ActionButton>
        )}
        <Done name="progress" mark={mark}>{done}</Done>
      </form>
      )}
      <Thread
        messages={messages}
        canWrite={editable}
        reporterLabel={ticket.contact_name || 'Reporte'}
        statusName={statuses.find((status) => status.id === ticket.status_id)?.name}
        busy={busy}
        mark={mark}
        done={done}
        onSend={sendMessage}
      />
      {pulls.length > 0 && (
        <section style={{ marginTop: '1.4rem' }}>
          <h2>Pulls</h2>
          <ul className="timeline">
            {pulls.map((pull) => (
              <li key={pull.id}><a href={pull.url}>{pull.url}</a></li>
            ))}
          </ul>
        </section>
      )}
      <section style={{ marginTop: '1.4rem' }}>
        <h2>Proceso</h2>
        <ul className="timeline">
          {events.map((item) => (
            <li key={item.id}>
              <span className="quiet">{formatWhen(item.created_at)} · {item.visibility === 'public' ? 'Público' : 'Interno'}</span>
              <div>{item.body}</div>
            </li>
          ))}
        </ul>
      </section>
    </section>
  )
}
