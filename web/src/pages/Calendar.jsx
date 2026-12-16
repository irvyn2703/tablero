import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useOutletContext, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { groupDayMarks, marksByDay } from '../lib/calendarMarks'
import { builtInPaper, canEdit, formatProgress, laneVars, localDateKey, memberName, messageFrom, paperReads, sprintSpan, statusText, ticketKey } from '../lib/format'
import { bucketStays, objectiveAnchors, objectiveLanes, sizeLine } from '../lib/sprintStory'
import { Alert, GithubFace, HotfixTape, Progress, TicketChips } from '../components/ui'

const weekday = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom']

function mondayOf(date) {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7))
  return start
}

function weeksOf(year, month) {
  const start = mondayOf(new Date(year, month, 1))
  return Array.from({ length: 6 }, (_, week) => (
    Array.from({ length: 7 }, (_, day) => {
      const date = new Date(start)
      date.setDate(start.getDate() + week * 7 + day)
      return date
    })
  ))
}

function currentWeekSpan(now) {
  const start = mondayOf(now)
  const end = new Date(start)
  end.setDate(start.getDate() + 6)
  return sprintSpan({ starts_on: localDateKey(start), ends_on: localDateKey(end) })
}

function StoryLine({ ticket, company, assignee, github, extra, done, status }) {
  const name = status?.name || 'Sin estado'
  return (
    <>
      <Link className={done ? 'story-line is-done' : 'story-line'} to={`../t/${ticket.id}`}>
        <span className="closed-key">{ticketKey(company.ticket_prefix, ticket.public_number)}</span>
        {ticket.hotfix && <HotfixTape where="key" />}
        <span className="sprint-copy">
          <span className="sprint-title">{ticket.title}</span>
          <span className="sprint-meta quiet">
            <span className="sprint-who">
              <GithubFace login={github} name={assignee} />
              <span>{assignee}</span>
            </span>
            {String(ticket.approx_time || '').trim() && <span>{ticket.approx_time.trim()}</span>}
            {extra && <span className="story-next">{extra}</span>}
          </span>
        </span>
      </Link>
      <TicketChips priority={ticket.priority} estimate={ticket.estimate} />
      <span className="story-status" style={laneVars(status?.color)} title={name}>
        <span className="status-dot" aria-hidden="true" />
        <span>{name}</span>
      </span>
      <Progress value={ticket.progress} />
    </>
  )
}

function Bucket({ title, tickets, company, assigneeOf, statusOf, done, extraFor, kidsOf }) {
  if (!tickets.length) return null
  return (
    <div>
      <span className="quiet">{title}</span>
      <ul className="sprint-tickets">
        {tickets.map((ticket) => {
          const kids = kidsOf ? kidsOf(ticket.id) : []
          const who = assigneeOf(ticket)
          return (
            <li key={ticket.id}>
              <StoryLine
                ticket={ticket}
                company={company}
                assignee={who.name}
                github={who.github}
                status={statusOf(ticket)}
                done={done}
                extra={extraFor ? extraFor(ticket) : ''}
              />
              {kids.length > 0 && (
                <details className="story-kids">
                  <summary>{kids.length === 1 ? '1 hijo' : `${kids.length} hijos`}</summary>
                  <ul>
                    {kids.map((child) => {
                      const status = statusOf(child)
                      const name = status?.name || 'Sin estado'
                      return (
                        <li key={child.id}>
                          <Link className="story-line" to={`../t/${child.id}`}>
                            <span className="closed-key">{ticketKey(company.ticket_prefix, child.public_number)}</span>
                            {child.hotfix && <HotfixTape where="key" />}
                            <span className="sprint-title">{child.title}</span>
                          </Link>
                          <span className="story-status" style={laneVars(status?.color)} title={name}>
                            <span className="status-dot" aria-hidden="true" />
                            <span>{name}</span>
                          </span>
                          <span className="story-kid-percent">{formatProgress(child.progress)}%</span>
                        </li>
                      )
                    })}
                  </ul>
                </details>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function PercentShift({ from, to }) {
  const start = formatProgress(from)
  const end = formatProgress(to)
  if (start === end) return <span className="closed-percent">{end}%</span>
  return (
    <span className="percent-shift" aria-label={`de ${start}% a ${end}%`}>
      <span className="percent-from">{start}</span>
      <span className="percent-arrow" aria-hidden="true">→</span>
      <span className="percent-to">{end}%</span>
    </span>
  )
}

function ticketKeys(tickets, company) {
  return tickets.map((ticket) => ticketKey(company.ticket_prefix, ticket.public_number))
}

function BarMarks({ buckets, company }) {
  const groups = [
    ['open', 'Comprometido', buckets.open],
    ['done', 'Completo', buckets.done],
    ['carried', 'Sigue', buckets.carried],
  ].filter(([, , tickets]) => tickets.length)
  if (!groups.length) return null
  return (
    <span className="bar-marks">
      {groups.map(([key, title, tickets]) => (
        <span key={key} className={`bar-mark mark-${key}`}>
          <span className="bar-mark-name">{title}</span>
          {tickets.map((ticket) => (
            <span key={ticket.id} className="hotfix-pair">
              <span className="closed-key">{ticketKey(company.ticket_prefix, ticket.public_number)}</span>
              {ticket.hotfix && <HotfixTape where="key" />}
            </span>
          ))}
        </span>
      ))}
    </span>
  )
}

function placeSprint(sprint, days) {
  let from = -1
  let to = -1
  days.forEach((day, index) => {
    const key = localDateKey(day)
    if (key >= sprint.starts_on && key <= sprint.ends_on) {
      if (from < 0) from = index
      to = index
    }
  })
  if (from < 0) return null
  return { from, to }
}

function weekHolds(date, days) {
  return date >= localDateKey(days[0]) && date <= localDateKey(days[6])
}

function revealWeek(node, behavior) {
  if (!node) return
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  node.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : behavior })
}

function ticketProgress(ticket) {
  const n = Number(ticket.progress)
  return Number.isFinite(n) ? n : 0
}

function briefStats(story) {
  const open = story.buckets.open.length
  const done = story.buckets.done.length
  const carried = story.buckets.carried.length
  const tickets = [...story.buckets.open, ...story.buckets.done, ...story.buckets.carried]
  if (!tickets.length) return { percent: null, counts: '' }
  const percent = tickets.reduce((sum, ticket) => sum + ticketProgress(ticket), 0) / tickets.length
  return {
    percent,
    counts: `${open} comprometido · ${done} completo · ${carried} sigue`,
  }
}

function laneTone(categoryName) {
  const name = String(categoryName || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
  if (name === 'movil' || name === 'mobile') return 'brass'
  return 'pine'
}

function SprintDetail({ sprint, span, buckets, tone, editable, company, assigneeOf, statusOf, sprintById, kidsOf }) {
  const filled = [buckets.open, buckets.done, buckets.carried].filter((tickets) => tickets.length).length
  return (
    <div className={`bar-detail tone-${tone}`}>
      <div className="cluster">
        <strong>{span || sprint.name}</strong>
        {editable && <Link className="text-btn" to={`s/${sprint.id}`}>Editar</Link>}
      </div>
      {filled === 0
        ? <div className="quiet">Sin tickets. Asígnale este sprint en la ficha.</div>
        : (
          <div className={`sprint-buckets cols-${filled}`}>
            <Bucket title="Comprometido" tickets={buckets.open} company={company} assigneeOf={assigneeOf} statusOf={statusOf} kidsOf={kidsOf} />
            <Bucket title="Completo" tickets={buckets.done} company={company} assigneeOf={assigneeOf} statusOf={statusOf} kidsOf={kidsOf} done />
            <Bucket
              title="Sigue"
              tickets={buckets.carried}
              company={company}
              assigneeOf={assigneeOf}
              statusOf={statusOf}
              kidsOf={kidsOf}
              extraFor={(ticket) => {
                const next = sprintById.get(ticket.sprint_id)
                if (!next || next.id === sprint.id) return ''
                return sprintSpan(next) || next.name
              }}
            />
          </div>
        )}
    </div>
  )
}

export function Calendar() {
  const { companyId } = useParams()
  const { company, role } = useOutletContext()
  const editable = canEdit(role)
  const today = new Date()
  const todayKey = localDateKey(today)
  const todayLabel = new Intl.DateTimeFormat('es-MX', { weekday: 'long', day: 'numeric', month: 'long' }).format(today)
  const weekLabel = currentWeekSpan(today)
  const currentWeekRef = useRef(null)
  const landedOnWeek = useRef(false)
  const pendingTodayScroll = useRef(false)
  const [cursor, setCursor] = useState({ year: today.getFullYear(), month: today.getMonth() })
  const [sprints, setSprints] = useState([])
  const [objectives, setObjectives] = useState([])
  const [categories, setCategories] = useState([])
  const [stays, setStays] = useState([])
  const [tickets, setTickets] = useState([])
  const [statuses, setStatuses] = useState([])
  const [events, setEvents] = useState([])
  const [members, setMembers] = useState([])
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const location = useLocation()
  const [notice, setNotice] = useState('')
  const [openSprintId, setOpenSprintId] = useState(null)

  async function load() {
    const [sprintRes, objectiveRes, categoryRes, stayRes, ticketRes, statusRes, eventRes, memberRes] = await Promise.all([
      supabase.from('sprints').select('id, name, starts_on, ends_on, objective_id').eq('company_id', companyId).order('starts_on'),
      supabase.from('objectives').select('id, name, category_id').eq('company_id', companyId).order('name'),
      supabase.from('categories').select('id, name').eq('company_id', companyId).order('name'),
      supabase.from('ticket_sprint_stays').select('ticket_id, sprint_id, outcome').eq('company_id', companyId),
      supabase.from('ticket_rows').select('id, public_number, title, sprint_id, progress, assignee_id, priority, estimate, approx_time, hotfix, status_id, status_name, parent_id').eq('company_id', companyId),
      supabase.from('statuses').select('id, name, color').eq('company_id', companyId),
      supabase.from('ticket_events').select('ticket_id, body, created_at').eq('company_id', companyId).order('created_at'),
      supabase.from('company_members').select('user_id, alias, github').eq('company_id', companyId),
    ])
    const failed = [sprintRes, objectiveRes, categoryRes, stayRes, ticketRes, statusRes, eventRes, memberRes].find((item) => item.error)
    if (failed) setError(messageFrom(failed.error))
    else {
      setSprints(sprintRes.data ?? [])
      setObjectives(objectiveRes.data ?? [])
      setCategories(categoryRes.data ?? [])
      setStays(stayRes.data ?? [])
      setTickets(ticketRes.data ?? [])
      setStatuses(statusRes.data ?? [])
      setEvents(eventRes.data ?? [])
      setMembers(memberRes.data ?? [])
    }
    setReady(true)
  }

  useEffect(() => {
    landedOnWeek.current = false
    setReady(false)
    load()
  }, [companyId])

  useEffect(() => {
    const text = location.state?.notice
    if (!text) return undefined
    setNotice(text)
    const timer = window.setTimeout(() => setNotice(''), 3200)
    return () => window.clearTimeout(timer)
  }, [location.state])

  const weeks = useMemo(() => weeksOf(cursor.year, cursor.month), [cursor])

  useLayoutEffect(() => {
    const week = currentWeekRef.current
    if (!ready || !week) return
    if (pendingTodayScroll.current) {
      pendingTodayScroll.current = false
      revealWeek(week, 'smooth')
      return
    }
    if (landedOnWeek.current) return
    landedOnWeek.current = true
    revealWeek(week, 'auto')
  }, [ready, weeks, sprints, tickets])
  const marks = useMemo(() => marksByDay(tickets, events, localDateKey), [tickets, events])
  const memberById = useMemo(
    () => new Map(members.map((member) => [member.user_id, member])),
    [members],
  )
  const ticketsById = useMemo(() => new Map(tickets.map((ticket) => [ticket.id, ticket])), [tickets])
  const childrenByParent = useMemo(() => {
    const map = new Map()
    tickets.forEach((ticket) => {
      if (!ticket.parent_id) return
      const list = map.get(ticket.parent_id) || []
      list.push(ticket)
      map.set(ticket.parent_id, list)
    })
    map.forEach((list) => list.sort((a, b) => a.public_number - b.public_number))
    return map
  }, [tickets])
  const statusById = useMemo(() => new Map(statuses.map((status) => [status.id, status])), [statuses])
  const theme = document.documentElement.dataset.theme || 'light'
  const statusTone = useMemo(() => {
    const paper = theme === 'dark' ? '#171512' : (paperReads(company?.background_color) ? company.background_color : builtInPaper)
    return new Map(statuses.map((status) => [status.name, statusText(status.color, paper)]))
  }, [statuses, company?.background_color, theme])
  const sprintById = useMemo(() => new Map(sprints.map((sprint) => [sprint.id, sprint])), [sprints])
  const storyBySprintId = useMemo(() => {
    const staysBySprint = new Map()
    for (const stay of stays) {
      const list = staysBySprint.get(stay.sprint_id) || []
      list.push(stay)
      staysBySprint.set(stay.sprint_id, list)
    }
    return new Map(sprints.map((sprint) => {
      const buckets = bucketStays(staysBySprint.get(sprint.id) || [], ticketsById)
      const counted = [...buckets.open, ...buckets.done, ...buckets.carried]
      return [sprint.id, {
        buckets,
        span: sprintSpan(sprint),
        size: sizeLine(counted.map((ticket) => ticket.estimate)),
      }]
    }))
  }, [sprints, stays, ticketsById])
  const anchorByObjectiveId = useMemo(() => {
    const [year, month, day] = todayKey.split('-').map(Number)
    const start = mondayOf(new Date(year, month - 1, day))
    const end = new Date(start)
    end.setDate(start.getDate() + 6)
    return objectiveAnchors(sprints, todayKey, localDateKey(start), localDateKey(end))
  }, [sprints, todayKey])
  const categoryById = useMemo(() => new Map(categories.map((category) => [category.id, category])), [categories])
  const monthTitle = new Intl.DateTimeFormat('es-MX', { month: 'long', year: 'numeric' }).format(new Date(cursor.year, cursor.month, 1))
  const title = monthTitle.charAt(0).toLocaleUpperCase('es-MX') + monthTitle.slice(1)

  function assigneeOf(ticket) {
    const member = memberById.get(ticket.assignee_id)
    return {
      name: member ? memberName(member) : 'Sin asignar',
      github: member?.github || '',
    }
  }

  function statusOf(ticket) {
    const row = statusById.get(ticket.status_id)
    return { name: row?.name || ticket.status_name || 'Sin estado', color: row?.color || '' }
  }

  function shift(delta) {
    const next = new Date(cursor.year, cursor.month + delta, 1)
    setCursor({ year: next.getFullYear(), month: next.getMonth() })
  }

  function goToday() {
    const now = new Date()
    const same = cursor.year === now.getFullYear() && cursor.month === now.getMonth()
    if (!same) {
      pendingTodayScroll.current = true
      setCursor({ year: now.getFullYear(), month: now.getMonth() })
      return
    }
    revealWeek(currentWeekRef.current, 'smooth')
  }

  return (
    <section className="page">
      <div className="calendar-head">
        <div>
          <p className="kicker">Calendario</p>
          <h1>{title}</h1>
          <p className="week-caption">Hoy, {todayLabel}. Esta semana, <strong>{weekLabel}</strong>.</p>
        </div>
        <div className="calendar-tools">
          {editable && <Link className="btn" to="nuevo">Nuevo sprint</Link>}
          <div className="month-nav">
            <button type="button" onClick={() => shift(-1)}>Anterior</button>
            <button type="button" onClick={goToday}>Hoy</button>
            <button type="button" onClick={() => shift(1)}>Siguiente</button>
          </div>
        </div>
      </div>
      <Alert>{error}</Alert>
      {notice && <p className="done" role="status">{notice}</p>}
      <div className="ledger">
      <div className="days" style={{ marginBottom: '0.4rem' }}>
        {weekday.map((day) => <span key={day} className="quiet">{day}</span>)}
      </div>
      {weeks.map((days) => {
        const current = weekHolds(todayKey, days)
        const range = sprintSpan({ starts_on: localDateKey(days[0]), ends_on: localDateKey(days[6]) })
        return (
        <div
          className={current ? 'calendar-week is-current' : 'calendar-week'}
          key={localDateKey(days[0])}
          ref={current ? currentWeekRef : null}
        >
          <div className="days">
            {current && <p className="week-now">Esta semana · {range}</p>}
            {days.map((day) => {
              const key = localDateKey(day)
              const isToday = key === todayKey
              const inMonth = day.getMonth() === cursor.month
              return (
                <div
                  key={key}
                  className={['day', inMonth ? '' : 'out', isToday ? 'is-today' : ''].filter(Boolean).join(' ')}
                  aria-current={isToday ? 'date' : undefined}
                >
                  <span>{day.getDate()}{isToday && <span className="menu-label">, hoy</span>}</span>
                  <div className="marks">
                    {groupDayMarks(marks.get(key) ?? []).map((group) => {
                      const shifts = group.tickets.map((mark) => `${formatProgress(mark.from)}→${formatProgress(mark.percent)}`)
                      const shared = shifts.every((shift) => shift === shifts[0])
                      const closed = group.tickets.every((mark) => Number(mark.percent) >= 100)
                      const sample = group.tickets[0]
                      return (
                        <div key={group.statusName} className={closed ? 'mark closed' : 'mark moved'}>
                          <span className="mark-line">
                            <span className="closed-title" style={{ color: statusTone.get(group.statusName) }}>{group.statusName}</span>
                            {shared && <PercentShift from={sample.from} to={sample.percent} />}
                          </span>
                          <span className="mark-keys">
                            {group.tickets.map((mark) => {
                              const parent = mark.parent_id ? ticketsById.get(mark.parent_id) : null
                              return (
                                <Link key={mark.id} className={parent ? 'is-child' : ''} to={`../t/${mark.id}`}>
                                  {parent && (
                                    <>
                                      <span className="kin-parent">{ticketKey(company.ticket_prefix, parent.public_number)}</span>
                                      <span className="kin-arrow" aria-hidden="true">→</span>
                                    </>
                                  )}
                                  <span className="closed-key">{ticketKey(company.ticket_prefix, mark.public_number)}</span>
                                  {mark.hotfix && <HotfixTape where="key" />}
                                  {!shared && <PercentShift from={mark.from} to={mark.percent} />}
                                </Link>
                              )
                            })}
                          </span>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>
          {objectiveLanes(sprints, objectives, localDateKey(days[0]), localDateKey(days[6])).map((lane) => {
            const category = lane.objective ? categoryById.get(lane.objective.category_id) : null
            const tone = laneTone(category?.name)
            const anchor = lane.objective ? anchorByObjectiveId.get(lane.objective.id) || '' : ''
            const namedHere = Boolean(lane.objective) && Boolean(anchor) && weekHolds(anchor, days)
            const weekKey = localDateKey(days[0])
            const place = current ? 'now' : localDateKey(days[6]) < todayKey ? 'past' : 'next'
            const bars = lane.sprints.flatMap((sprint) => {
              const placed = placeSprint(sprint, days)
              const story = storyBySprintId.get(sprint.id)
              return placed && story ? [{ sprint, placed, story }] : []
            })
            const openBar = bars.find((bar) => openSprintId === `${bar.sprint.id}:${weekKey}`)
            return (
            <div className={namedHere || !lane.objective ? 'bar-row' : 'bar-row is-continued'} key={lane.key}>
              {namedHere && (
                <div className={`objective-head tone-${tone}${place === 'past' ? ' is-past' : ''}`}>
                  <strong>{lane.objective.name}</strong>
                  {category?.name && <span className="quiet">{category.name}</span>}
                </div>
              )}
              {bars.map(({ sprint, placed, story }) => {
                const open = openBar?.sprint.id === sprint.id
                const brief = place !== 'now'
                const stats = briefStats(story)
                const label = [
                  [sprint.name, story.span].filter((part, index, list) => part && list.indexOf(part) === index).join(' '),
                  stats.percent == null ? '' : `${formatProgress(stats.percent)}%`,
                  brief ? stats.counts : '',
                  story.size,
                  !brief && story.buckets.open.length ? `comprometido ${ticketKeys(story.buckets.open, company).join(' ')}` : '',
                  !brief && story.buckets.done.length ? `completo ${ticketKeys(story.buckets.done, company).join(' ')}` : '',
                  !brief && story.buckets.carried.length ? `sigue ${ticketKeys(story.buckets.carried, company).join(' ')}` : '',
                ].filter(Boolean).join(', ')
                return (
                  <button
                    key={sprint.id}
                    type="button"
                    className={`bar slim tone-${tone}${brief ? ` is-${place}` : ''}${open ? ' is-open' : ''}`}
                    style={{ gridColumn: `${placed.from + 1} / ${placed.to + 2}` }}
                    aria-expanded={open}
                    aria-label={label}
                    onClick={() => setOpenSprintId(open ? null : `${sprint.id}:${weekKey}`)}
                  >
                    <span className="bar-when">
                      <span className="bar-sprint">{sprint.name || story.span}</span>
                      {!brief && story.span && story.span !== sprint.name && <span className="bar-span">{story.span}</span>}
                    </span>
                    {!brief && story.size && <span className="bar-size">{story.size}</span>}
                    {stats.percent != null && <Progress value={stats.percent} />}
                    {!brief && <BarMarks buckets={story.buckets} company={company} />}
                    {brief && (stats.counts || story.size) && (
                      <span className="bar-glance">
                        {stats.counts && <span className="bar-brief">{stats.counts}</span>}
                        {story.size && <span className="bar-size">{story.size}</span>}
                      </span>
                    )}
                  </button>
                )
              })}
              {openBar && (
                <SprintDetail
                  sprint={openBar.sprint}
                  span={openBar.story.span}
                  buckets={openBar.story.buckets}
                  tone={tone}
                  editable={editable}
                  company={company}
                  assigneeOf={assigneeOf}
                  statusOf={statusOf}
                  sprintById={sprintById}
                  kidsOf={(parentId) => childrenByParent.get(parentId) || []}
                />
              )}
            </div>
            )
          })}
        </div>
        )
      })}
      </div>
    </section>
  )
}
