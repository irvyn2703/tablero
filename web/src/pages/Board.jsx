import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useOutletContext, useParams, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { assigneeLabel, canEdit, cleanApproxTime, formatProgress, laneVars, memberName, messageFrom, sprintSpan, ticketKey } from '../lib/format'
import { discardTicket } from '../lib/files'
import { CardDispatch } from '../components/CardDispatch'
import { LocalPercent } from '../components/LocalPercent'
import { ActionButton, Alert, Done, HotfixTape, Progress, TicketChips, useFeedback } from '../components/ui'

const PAGE = 12
const UNCATEGORIZED = 'none'

function catStorageKey(userId, companyId) {
  return `tablero-cats:${userId}:${companyId}`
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

function hiddenStatusKey(userId, companyId) {
  return `tablero-hidden-statuses:${userId}:${companyId}`
}

function readHiddenStatuses(userId, companyId) {
  try {
    const parsed = JSON.parse(localStorage.getItem(hiddenStatusKey(userId, companyId)) || '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.filter((id) => typeof id === 'string' && id.length > 0)
  } catch {
    return []
  }
}

function storeHiddenStatuses(userId, companyId, next) {
  try {
    localStorage.setItem(hiddenStatusKey(userId, companyId), JSON.stringify(next))
  } catch {
    // The choice still holds for this visit.
  }
}

function mountDragGhost(card, event) {
  const rect = card.getBoundingClientRect()
  const host = document.createElement('div')
  host.className = 'card-ghost-host'
  host.setAttribute('aria-hidden', 'true')
  host.inert = true
  const clone = card.cloneNode(true)
  clone.classList.remove('is-dragging', 'is-drop-before', 'is-drop-after')
  clone.classList.add('is-ghost')
  clone.removeAttribute('data-ticket')
  clone.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'))
  const column = card.closest('.column')
  const lane = column ? getComputedStyle(column) : null
  if (lane) {
    clone.style.setProperty('--lane', lane.getPropertyValue('--lane'))
    clone.style.setProperty('--lane-ink', lane.getPropertyValue('--lane-ink'))
  }
  clone.style.width = `${rect.width}px`
  const offsetX = event.clientX - rect.left
  const offsetY = event.clientY - rect.top
  clone.style.transformOrigin = `${offsetX}px ${offsetY}px`
  host.appendChild(clone)
  document.body.appendChild(host)
  const ghost = {
    host,
    clone,
    offsetX,
    offsetY,
    x: event.clientX,
    y: event.clientY,
    lastX: event.clientX,
    vx: 0,
    travel: 0,
    angle: 0,
    spin: 0,
    lastTime: performance.now(),
    frame: 0,
    reduce: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  }
  paintDragGhost(ghost)
  ghost.frame = requestAnimationFrame((time) => stepDragGhost(ghost, time))
  return ghost
}

function paintDragGhost(ghost) {
  const x = ghost.x - ghost.offsetX
  const y = ghost.y - ghost.offsetY
  ghost.clone.style.transform = `translate(${x}px, ${y}px) rotate(${ghost.angle}deg)`
}

function stepDragGhost(ghost, time) {
  if (!ghost.host.isConnected || ghost.flying) return
  const dt = Math.min((time - ghost.lastTime) / 1000, 0.032)
  ghost.lastTime = time
  const stepX = ghost.x - ghost.lastX
  const sample = dt > 0 ? stepX / dt : 0
  ghost.lastX = ghost.x
  if (!ghost.reduce) {
    ghost.vx += (sample - ghost.vx) * (1 - Math.exp(-dt * 14))
    ghost.travel = ghost.travel * Math.exp(-dt * 12) + stepX
    const lean = Math.max(-18, Math.min(18, ghost.vx * 0.02 + ghost.travel * 0.05))
    ghost.spin += (260 * (lean - ghost.angle) - 30 * ghost.spin) * dt
    ghost.angle += ghost.spin * dt
  }
  paintDragGhost(ghost)
  ghost.frame = requestAnimationFrame((next) => stepDragGhost(ghost, next))
}

function moveDragGhost(ghost, event) {
  ghost.x = event.clientX
  ghost.y = event.clientY
}

const SLOT_HOLD = 500

function releaseDrag(drag) {
  if (!drag) return
  window.clearTimeout(drag.backTimer)
  window.removeEventListener('pointermove', drag.move)
  window.removeEventListener('pointerup', drag.finish)
  window.removeEventListener('pointercancel', drag.finish)
  if (!drag.ghost) return
  cancelAnimationFrame(drag.ghost.frame)
  drag.ghost.host.remove()
}

function columnsWithSlot(columns, draggingId, drop) {
  if (!draggingId || !drop) return columns
  let moving = null
  const cleared = columns.map((column) => {
    const columnTickets = []
    for (const ticket of column.columnTickets) {
      if (ticket.id === draggingId) moving = ticket
      else columnTickets.push(ticket)
    }
    return { ...column, columnTickets }
  })
  if (!moving) return columns
  return cleared.map((column) => {
    if (column.status.id !== drop.statusId) {
      const limit = Math.min(column.limit, column.columnTickets.length)
      return {
        ...column,
        limit,
        visible: column.columnTickets.slice(0, limit),
        hidden: column.columnTickets.length - limit,
      }
    }
    const placed = [...column.columnTickets]
    let index = placed.length
    if (drop.targetId) {
      const at = placed.findIndex((ticket) => ticket.id === drop.targetId)
      index = at < 0 ? placed.length : at + (drop.before ? 0 : 1)
    }
    placed.splice(index, 0, moving)
    const limit = Math.min(
      placed.length,
      Math.max(column.limit + 1, index + 1),
    )
    return {
      ...column,
      columnTickets: placed,
      limit,
      visible: placed.slice(0, limit),
      hidden: placed.length - limit,
    }
  })
}

export function Board() {
  const { company, role, session } = useOutletContext()
  const editable = canEdit(role)
  const { companyId } = useParams()
  const [searchParams, setSearchParams] = useSearchParams()
  const childView = searchParams.get('hijos') || ''
  const showAll = !childView && searchParams.get('vista') === 'todos'
  const [statuses, setStatuses] = useState([])
  const [tickets, setTickets] = useState([])
  const [error, setError] = useState('')
  const [draggingId, setDraggingId] = useState('')
  const [drop, setDrop] = useState(null)
  const [shown, setShown] = useState({})
  const [versions, setVersions] = useState([])
  const [versionCategories, setVersionCategories] = useState([])
  const [categories, setCategories] = useState([])
  const [links, setLinks] = useState([])
  const [members, setMembers] = useState([])
  const [sprints, setSprints] = useState([])
  const [planMenu, setPlanMenu] = useState(null)
  const userId = session.user.id
  const [pickedCats, setPickedCats] = useState(() => readPickedCats(userId, companyId))
  const [hiddenStatuses, setHiddenStatuses] = useState(() => readHiddenStatuses(userId, companyId))
  const [categoryName, setCategoryName] = useState('')
  const [query, setQuery] = useState('')
  const dragRef = useRef(null)
  const homeGhostRef = useRef(null)
  const boardRef = useRef(null)

  useEffect(() => () => {
    const drag = dragRef.current
    dragRef.current = null
    releaseDrag(drag)
    const flying = homeGhostRef.current
    homeGhostRef.current = null
    flying?.host.remove()
  }, [])
  const spots = useRef(new Map())
  const loadGen = useRef(0)
  const { busy, done, mark, run } = useFeedback()
  const childrenByParent = useMemo(() => {
    const map = new Map()
    for (const ticket of tickets) {
      if (!ticket.parent_id) continue
      const list = map.get(ticket.parent_id) || []
      list.push(ticket)
      map.set(ticket.parent_id, list)
    }
    return map
  }, [tickets])
  const focusParent = tickets.find((ticket) => ticket.id === childView) || null
  const ticketById = useMemo(() => new Map(tickets.map((ticket) => [ticket.id, ticket])), [tickets])

  function onBoard(ticket) {
    if (childView) return ticket.parent_id === childView
    if (showAll) return true
    return !ticket.parent_id
  }

  function mates(list, ticket) {
    const lane = ticket.parent_id || null
    return list.filter((item) => (
      item.status_id === ticket.status_id
      && onBoard(item)
      && (item.parent_id || null) === lane
    ))
  }

  useLayoutEffect(() => {
    const board = boardRef.current
    if (!board) return
    const origin = board.getBoundingClientRect()
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const next = new Map()
    board.querySelectorAll('[data-ticket]').forEach((card) => {
      const id = card.dataset.ticket
      const rect = card.getBoundingClientRect()
      const shift = new DOMMatrix(getComputedStyle(card).transform)
      const spot = {
        left: rect.left - origin.left - shift.m41 + board.scrollLeft,
        top: rect.top - origin.top - shift.m42 + board.scrollTop,
        status: card.dataset.status,
      }
      const previous = spots.current.get(id)
      next.set(id, spot)
      if (card.classList.contains('is-dragging')) {
        card.getAnimations().forEach((animation) => animation.cancel())
        return
      }
      if (!previous || reduce) return
      const dx = previous.left - spot.left
      const dy = previous.top - spot.top
      const moved = Math.abs(dx) > 1 || Math.abs(dy) > 1
      if (moved) {
        card.animate(
          [
            { transform: `translate(${dx}px, ${dy}px)`, zIndex: 2 },
            { transform: 'translate(0, 0)', zIndex: 2 },
          ],
          { duration: 340, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
        )
      }
      if (previous.status !== spot.status) {
        card.classList.add('is-settling')
        card.addEventListener('animationend', () => card.classList.remove('is-settling'), { once: true })
      }
    })
    spots.current = next
  })

  async function load() {
    const gen = ++loadGen.current
    const forUser = userId
    const forCompany = companyId
    const [statusRes, ticketRes, versionRes, versionCategoryRes, categoryRes, linkRes, memberRes, sprintRes] = await Promise.all([
      supabase.from('statuses').select('id, name, kind, position, weight, color, allows_delete').eq('company_id', companyId).order('position'),
      supabase.from('ticket_rows').select('id, public_number, title, contact_name, status_id, progress, local_percent, priority, estimate, approx_time, hotfix, rank, version_id, assignee_id, sprint_id, parent_id').eq('company_id', companyId).order('rank'),
      supabase.from('versions').select('id, name, category_id, created_at').eq('company_id', companyId).order('created_at', { ascending: false }),
      supabase.from('version_categories').select('id, name').eq('company_id', companyId).order('name'),
      supabase.from('categories').select('id, name').eq('company_id', companyId).order('name'),
      supabase.from('ticket_categories').select('ticket_id, category_id').eq('company_id', companyId),
      supabase.from('company_members').select('user_id, alias, github').eq('company_id', companyId),
      supabase.from('sprints').select('id, name, starts_on, ends_on').eq('company_id', companyId).order('starts_on'),
    ])
    if (gen !== loadGen.current) return
    const failed = [statusRes, ticketRes, versionRes, versionCategoryRes, categoryRes, linkRes, memberRes, sprintRes].find((item) => item.error)
    if (failed) {
      setError(messageFrom(failed.error))
      return
    }
    setStatuses(statusRes.data ?? [])
    setTickets(ticketRes.data ?? [])
    setVersions(versionRes.data ?? [])
    setVersionCategories(versionCategoryRes.data ?? [])
    setCategories(categoryRes.data ?? [])
    setLinks(linkRes.data ?? [])
    setMembers(memberRes.data ?? [])
    setSprints(sprintRes.data ?? [])
    const known = new Set((categoryRes.data ?? []).map((item) => item.id))
    setPickedCats((current) => {
      const next = current.filter((id) => id === UNCATEGORIZED || known.has(id))
      if (next.length !== current.length) storePickedCats(forUser, forCompany, next)
      return next
    })
    const knownStatuses = new Set((statusRes.data ?? []).map((item) => item.id))
    setHiddenStatuses((current) => {
      const next = current.filter((id) => knownStatuses.has(id))
      if (next.length !== current.length) storeHiddenStatuses(forUser, forCompany, next)
      return next
    })
  }

  useEffect(() => {
    setShown({})
    setPickedCats(readPickedCats(userId, companyId))
    setHiddenStatuses(readHiddenStatuses(userId, companyId))
    load()
  }, [companyId, userId])

  function applyPicked(updater) {
    setPickedCats((current) => {
      const next = updater(current)
      storePickedCats(userId, companyId, next)
      return next
    })
  }

  function reveal(statusId, total) {
    setShown((current) => {
      const now = current[statusId] ?? PAGE
      if (now >= total) return current
      return { ...current, [statusId]: Math.min(now + PAGE, total) }
    })
  }

  function showThrough(statusId, index) {
    if (index == null || index < 0) return
    setShown((current) => {
      const need = index + 1
      if (need <= (current[statusId] ?? PAGE)) return current
      return { ...current, [statusId]: need }
    })
  }

  function landingIndex(ticketId, targetId, before) {
    const ticket = tickets.find((item) => item.id === ticketId)
    if (!ticket) return null
    const column = mates(tickets, ticket).filter((item) => item.id !== ticketId)
    let index = column.findIndex((item) => item.id === targetId)
    if (index < 0) return null
    if (!before) index += 1
    return { statusId: ticket.status_id, index }
  }

  function shiftColumn(ticketId, targetId, before) {
    setTickets((current) => {
      const ticket = current.find((item) => item.id === ticketId)
      if (!ticket) return current
      const column = mates(current, ticket).sort((a, b) => a.rank - b.rank)
      const ranks = column.map((item) => item.rank)
      const order = column.filter((item) => item.id !== ticketId)
      let index = targetId
        ? order.findIndex((item) => item.id === targetId)
        : column.findIndex((item) => item.id === ticketId) + before
      if (index < 0) return current
      if (targetId && !before) index += 1
      order.splice(index, 0, ticket)
      const rankOf = new Map(order.map((item, position) => [item.id, ranks[position]]))
      return current.map((item) => (rankOf.has(item.id) ? { ...item, rank: rankOf.get(item.id) } : item))
    })
  }

  function reorder(ticketId, direction) {
    return run(`order-${ticketId}`, async () => {
      setError('')
      shiftColumn(ticketId, null, direction)
      const { error: orderError } = await supabase.rpc('move_ticket', {
        p_ticket_id: ticketId,
        p_direction: direction,
      })
      if (orderError) {
        setError(messageFrom(orderError))
        load()
        return false
      }
      const ticket = tickets.find((item) => item.id === ticketId)
      if (ticket) {
        const index = mates(tickets, ticket).findIndex((item) => item.id === ticketId)
        showThrough(ticket.status_id, index + direction)
      }
      load()
    }, direction < 0 ? 'El ticket subió.' : 'El ticket bajó.')
  }

  function place(ticketId, targetId, before) {
    return run(`order-${ticketId}`, async () => {
      setError('')
      shiftColumn(ticketId, targetId, before)
      const { error: placeError } = await supabase.rpc('place_ticket', {
        p_ticket_id: ticketId,
        p_target_id: targetId,
        p_before: before,
      })
      if (placeError) {
        setError(messageFrom(placeError))
        load()
        return false
      }
      const landing = landingIndex(ticketId, targetId, before)
      if (landing) showThrough(landing.statusId, landing.index)
      load()
    }, 'El ticket cambió de lugar.')
  }

  function startDrag(event, ticket) {
    if (busy || event.button > 0 || childrenByParent.has(ticket.id)) return
    setPlanMenu(null)
    event.preventDefault()
    const card = event.currentTarget.closest('article')
    if (!card) return
    const pointerId = event.pointerId
    const move = (pointerEvent) => {
      if (pointerEvent.pointerId !== pointerId) return
      trackDrag(pointerEvent)
    }
    const finish = (pointerEvent) => {
      if (pointerEvent.pointerId !== pointerId) return
      endDrag()
    }
    const drag = {
      id: ticket.id,
      statusId: ticket.status_id,
      over: null,
      away: false,
      backTimer: 0,
      ghost: mountDragGhost(card, event),
      move,
      finish,
    }
    dragRef.current = drag
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    setDraggingId(ticket.id)
    setDrop(null)
  }

  function dropTarget(event, drag) {
    const board = boardRef.current
    if (board) {
      const rect = board.getBoundingClientRect()
      if (event.clientX < rect.left + 56) board.scrollLeft -= 18
      else if (event.clientX > rect.right - 56) board.scrollLeft += 18
    }
    const stack = document.elementsFromPoint(event.clientX, event.clientY)
    const hit = stack.find((node) => !node.closest?.(`[data-ticket="${drag.id}"]`))
    const columnEl = hit?.closest?.('[data-column]')
    if (!columnEl) return null
    const statusId = columnEl.dataset.column
    const cards = [...columnEl.querySelectorAll('[data-ticket]')].filter((node) => node.dataset.ticket !== drag.id)
    const y = event.clientY
    if (cards.length === 0) {
      return statusId === drag.statusId ? null : { statusId, targetId: null, before: false }
    }
    if (y < cards[0].getBoundingClientRect().top) {
      return { statusId, targetId: cards[0].dataset.ticket, before: true }
    }
    for (const card of cards) {
      const rect = card.getBoundingClientRect()
      const margin = Number.parseFloat(getComputedStyle(card).marginBottom) || 0
      if (y > rect.bottom + margin) continue
      return {
        statusId,
        targetId: card.dataset.ticket,
        before: y < rect.top + rect.height / 2,
      }
    }
    if (statusId === drag.statusId) {
      return { statusId, targetId: cards[cards.length - 1].dataset.ticket, before: false }
    }
    const ordered = tickets
      .filter((item) => item.status_id === statusId && onBoard(item))
      .sort((a, b) => a.rank - b.rank)
    const lastMounted = cards[cards.length - 1].dataset.ticket
    const lastTicket = ordered[ordered.length - 1]?.id
    if (lastMounted === lastTicket) return { statusId, targetId: null, before: false }
    return { statusId, targetId: lastMounted, before: false }
  }

  function rememberDrop(next) {
    setDrop((current) => {
      if (
        current?.statusId === next?.statusId
        && current?.targetId === next?.targetId
        && current?.before === next?.before
      ) return current
      return next
    })
  }

  function trackDrag(event) {
    const drag = dragRef.current
    if (!drag) return
    if (drag.ghost) moveDragGhost(drag.ghost, event)
    const next = dropTarget(event, drag)
    if (next) {
      window.clearTimeout(drag.backTimer)
      drag.backTimer = 0
      drag.away = false
      drag.over = next
      rememberDrop(next)
      return
    }
    drag.away = true
    if (drag.backTimer || !drag.over) return
    drag.backTimer = window.setTimeout(() => {
      const current = dragRef.current
      if (!current || current !== drag) return
      current.backTimer = 0
      current.over = null
      rememberDrop(null)
    }, SLOT_HOLD)
  }

  function flyGhostHome(ghost, cardId) {
    if (!ghost) {
      setDraggingId('')
      return
    }
    cancelAnimationFrame(ghost.frame)
    ghost.flying = true
    homeGhostRef.current = ghost
    requestAnimationFrame(() => {
      const card = boardRef.current?.querySelector(`[data-ticket="${cardId}"]`)
      const rect = card?.getBoundingClientRect()
      if (!rect || !ghost.host.isConnected) {
        ghost.host.remove()
        if (homeGhostRef.current === ghost) homeGhostRef.current = null
        setDraggingId('')
        return
      }
      const from = getComputedStyle(ghost.clone).transform
      const to = `translate(${rect.left}px, ${rect.top}px) rotate(0deg)`
      ghost.clone.style.transform = to
      const animation = ghost.clone.animate(
        [{ transform: from === 'none' ? to : from }, { transform: to }],
        { duration: ghost.reduce ? 0 : 360, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
      )
      animation.finished.finally(() => {
        ghost.host.remove()
        if (homeGhostRef.current !== ghost) return
        homeGhostRef.current = null
        setDraggingId('')
      })
    })
  }

  function endDrag() {
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    window.clearTimeout(drag.backTimer)
    window.removeEventListener('pointermove', drag.move)
    window.removeEventListener('pointerup', drag.finish)
    window.removeEventListener('pointercancel', drag.finish)
    const over = drag.away ? null : drag.over
    if (!over) {
      setDrop(null)
      flyGhostHome(drag.ghost, drag.id)
      return
    }
    cancelAnimationFrame(drag.ghost?.frame)
    drag.ghost?.host.remove()
    setDraggingId('')
    setDrop(null)
    if (over.statusId === drag.statusId) {
      if (over.targetId && !slotUnchanged(drag.id, over)) place(drag.id, over.targetId, over.before)
      return
    }
    relocate(drag.id, over)
  }

  function relocate(ticketId, over) {
    return run('move', async () => {
      setError('')
      const column = tickets
        .filter((item) => item.status_id === over.statusId && item.id !== ticketId && onBoard(item))
        .sort((a, b) => a.rank - b.rank)
      const targetId = over.targetId || column[column.length - 1]?.id || ''
      const before = over.targetId ? over.before : false
      setTickets((current) => {
        const ticket = current.find((item) => item.id === ticketId)
        if (!ticket) return current
        let rank = ticket.rank
        if (targetId) {
          const index = column.findIndex((item) => item.id === targetId)
          const neighbor = column[index]
          const other = before ? column[index - 1] : column[index + 1]
          if (neighbor) {
            const edge = before ? (other ? other.rank : neighbor.rank - 1) : neighbor.rank
            const far = before ? neighbor.rank : (other ? other.rank : neighbor.rank + 1)
            rank = (edge + far) / 2
          }
        } else if (column.length) {
          rank = column[column.length - 1].rank + 1
        }
        return current.map((item) => (
          item.id === ticketId ? { ...item, status_id: over.statusId, rank } : item
        ))
      })
      const { error: moveError } = await supabase.rpc('set_ticket_progress', {
        p_ticket_id: ticketId,
        p_status_id: over.statusId,
        p_local: null,
      })
      if (moveError) {
        setError(messageFrom(moveError))
        load()
        return false
      }
      if (targetId) {
        const { error: placeError } = await supabase.rpc('place_ticket', {
          p_ticket_id: ticketId,
          p_target_id: targetId,
          p_before: before,
        })
        if (placeError) {
          setError(messageFrom(placeError))
          load()
          return false
        }
      }
      const index = targetId
        ? column.findIndex((item) => item.id === targetId) + (before ? 0 : 1)
        : column.length
      showThrough(over.statusId, Math.max(index, 0))
      load()
    }, 'Ticket movido.')
  }

  function discard(ticket) {
    const key = ticketKey(company.ticket_prefix, ticket.public_number)
    return run(`delete-${ticket.id}`, async () => {
      setError('')
      const result = await discardTicket(ticket.id, key)
      if (result.cancelled) return false
      if (result.error) {
        setError(messageFrom(result.error))
        return false
      }
      load()
    }, 'Ticket eliminado.')
  }

  const assigneeById = useMemo(
    () => new Map(members.map((member) => [member.user_id, memberName(member)])),
    [members],
  )

  function sprintOf(ticket) {
    if (!ticket.sprint_id) return ''
    const sprint = sprints.find((item) => item.id === ticket.sprint_id)
    if (!sprint) return ''
    return sprintSpan(sprint) || sprint.name
  }

  function saveLocal(ticket, next) {
    return run(`local-${ticket.id}`, async () => {
      setError('')
      setTickets((current) => current.map((item) => (
        item.id === ticket.id ? { ...item, local_percent: next } : item
      )))
      const { error: progressError } = await supabase.rpc('set_ticket_progress', {
        p_ticket_id: ticket.id,
        p_status_id: ticket.status_id,
        p_local: next,
      })
      if (progressError) {
        setError(messageFrom(progressError))
        await load()
        return false
      }
      await load()
    }, 'Avance guardado.')
  }

  function assign(ticketId, field, value) {
    const column = { assignee: 'assignee_id', version: 'version_id', sprint: 'sprint_id' }[field]
    if (!column) return undefined
    const next = value || null
    const saved = field === 'assignee' ? 'Asignación guardada.' : field === 'version' ? 'Versión guardada.' : 'Sprint guardado.'
    return run(`plan-${ticketId}`, async () => {
      setError('')
      setPlanMenu(null)
      setTickets((current) => current.map((item) => (
        item.id === ticketId ? { ...item, [column]: next } : item
      )))
      const { error: updateError } = await supabase.from('tickets').update({ [column]: next }).eq('id', ticketId)
      if (updateError) {
        setError(messageFrom(updateError))
        load()
        return false
      }
      loadGen.current += 1
    }, saved)
  }

  function saveTime(ticketId, value) {
    const next = cleanApproxTime(value)
    return run(`time-${ticketId}`, async () => {
      setError('')
      setTickets((current) => current.map((item) => (
        item.id === ticketId ? { ...item, approx_time: next } : item
      )))
      const { error: updateError } = await supabase.from('tickets').update({ approx_time: next }).eq('id', ticketId)
      if (updateError) {
        setError(messageFrom(updateError))
        load()
        return false
      }
      loadGen.current += 1
    }, 'Tiempo guardado.')
  }

  function categoriesOf(ticketId) {
    const ids = links.filter((link) => link.ticket_id === ticketId).map((link) => link.category_id)
    return categories.filter((category) => ids.includes(category.id))
  }

  function matches(ticket) {
    if (pickedCats.length === 0) return true
    const ids = links.filter((link) => link.ticket_id === ticket.id).map((link) => link.category_id)
    if (ids.length === 0) return pickedCats.includes(UNCATEGORIZED)
    return pickedCats.some((id) => ids.includes(id))
  }

  function hitsQuery(ticket) {
    const text = query.trim().toLowerCase()
    if (!text) return true
    const key = ticketKey(company.ticket_prefix, ticket.public_number).toLowerCase()
    const compact = text.replace(/[\s-]+/g, '')
    const keyCompact = key.replace(/-/g, '')
    const reporter = (ticket.contact_name || '').toLowerCase()
    return ticket.title.toLowerCase().includes(text)
      || reporter.includes(text)
      || key.includes(text)
      || keyCompact.includes(compact)
      || String(ticket.public_number).includes(compact)
  }

  function listed(ticket) {
    if (!matches(ticket) || !hitsQuery(ticket)) return false
    if (query.trim()) return true
    return onBoard(ticket)
  }

  function appliedFilter() {
    const parts = []
    if (query.trim()) {
      parts.push('padres e hijos', 'búsqueda')
    } else if (childView) {
      parts.push(focusParent
        ? `hijos de ${ticketKey(company.ticket_prefix, focusParent.public_number)}`
        : 'hijos')
    } else if (showAll) {
      parts.push('padres e hijos')
    } else {
      parts.push('solo padres')
    }
    if (pickedCats.length) {
      const names = pickedCats.map((id) => (
        id === UNCATEGORIZED ? 'Sin categoría' : categories.find((category) => category.id === id)?.name
      )).filter(Boolean)
      if (names.length) parts.push(names.join(', '))
    }
    return parts.join(' · ')
  }

  const columns = columnsWithSlot(statuses.map((status) => {
    const columnTickets = tickets.filter((ticket) => ticket.status_id === status.id && listed(ticket))
    const limit = Math.min(shown[status.id] ?? PAGE, columnTickets.length)
    const visible = columnTickets.slice(0, limit)
    return { status, columnTickets, limit, visible, hidden: columnTickets.length - visible.length }
  }), draggingId, drop)

  function slotUnchanged(ticketId, over) {
    const column = tickets.filter((item) => item.status_id === over.statusId && listed(item))
    const from = column.findIndex((item) => item.id === ticketId)
    if (from < 0 || !over.targetId) return false
    let to = column.findIndex((item) => item.id === over.targetId)
    if (to < 0) return false
    if (!over.before) to += 1
    if (from < to) to -= 1
    return from === to
  }
  const ticketTotal = columns.reduce((sum, column) => sum + column.columnTickets.length, 0)

  function toggleStatus(id) {
    setHiddenStatuses((current) => {
      const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
      storeHiddenStatuses(userId, companyId, next)
      return next
    })
  }

  function toggleCat(id) {
    applyPicked((current) => (
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
    ))
  }

  async function addCategory(event) {
    event.preventDefault()
    await run('category', async () => {
      setError('')
      const name = categoryName.trim()
      if (!name) {
        setError('La categoría lleva nombre.')
        return false
      }
      const { error: insertError } = await supabase.from('categories').insert({
        company_id: companyId,
        name,
      })
      if (insertError) {
        setError(insertError.code === '23505' ? 'Ya existe esa categoría.' : messageFrom(insertError))
        return false
      }
      setCategoryName('')
      await load()
    }, 'Categoría agregada.')
  }

  function removeCategory(category) {
    if (!window.confirm(`Se quita ${category.name}. También sale de los tickets que la tenían.`)) return
    return run(`category-${category.id}`, async () => {
      setError('')
      const { error: deleteError } = await supabase.from('categories').delete().eq('id', category.id).eq('company_id', companyId)
      if (deleteError) {
        setError(messageFrom(deleteError))
        return false
      }
      applyPicked((current) => current.filter((item) => item !== category.id))
      await load()
    }, 'Categoría quitada.')
  }

  return (
    <section className="page">
      <div className="row">
        <div>
          <p className="kicker">{company.slug}</p>
          <h1>{company.name}</h1>
        </div>
        <div className="cluster">
          {!childView && (
            <button
              className={showAll ? 'btn' : 'btn quiet'}
              type="button"
              aria-pressed={showAll}
              onClick={() => setSearchParams(showAll ? {} : { vista: 'todos' })}
            >
              {showAll ? 'Solo padres' : 'Padres e hijos'}
            </button>
          )}
          {editable && <Link className="btn" to="nuevo">Nuevo ticket</Link>}
        </div>
      </div>
      <Alert>{error}</Alert>
      <label className="board-search">
        <input
          value={query}
          placeholder="Buscar por clave, título o nombre"
          aria-label="Buscar ticket por clave, título o nombre"
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      {showAll && !query.trim() && <p className="quiet">Cada columna muestra padres e hijos, para ver en qué estado está cada uno.</p>}
      {query.trim() && <p className="quiet">La búsqueda incluye padres e hijos, por clave o por título.</p>}
      {childView && (
        <div className="child-banner">
          <p>
            {focusParent
              ? <>Hijos de <strong>{ticketKey(company.ticket_prefix, focusParent.public_number)}</strong> {focusParent.title}</>
              : 'Ese padre ya no está en el tablero.'}
          </p>
          <button className="btn quiet" type="button" onClick={() => setSearchParams({})}>Volver al tablero</button>
        </div>
      )}
      {busy === 'move' && <p className="done" role="status">Moviendo el ticket…</p>}
      <Done name={mark} mark={mark}>{done}</Done>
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
            <span className="cat-item" key={category.id}>
              <button
                className={pickedCats.includes(category.id) ? 'cat on' : 'cat'}
                type="button"
                aria-pressed={pickedCats.includes(category.id)}
                onClick={() => toggleCat(category.id)}
              >
                {category.name}
              </button>
              {editable && (
                <button
                  className="cat-x"
                  type="button"
                  aria-label={`Quitar ${category.name}`}
                  disabled={Boolean(busy)}
                  onClick={() => removeCategory(category)}
                >
                  ×
                </button>
              )}
            </span>
          ))}
        </div>
        {editable && (
          <form className="cat-new" onSubmit={addCategory}>
            <input
              value={categoryName}
              placeholder="Nueva categoría"
              maxLength={40}
              aria-label="Nueva categoría"
              onChange={(event) => setCategoryName(event.target.value)}
            />
            <ActionButton name="category" busy={busy} pending="…" className="btn" type="submit">
              Agregar
            </ActionButton>
          </form>
        )}
      </div>
      <div className="board-counts" aria-live="polite">
        <p>
          <strong>{ticketTotal}</strong> {ticketTotal === 1 ? 'ticket' : 'tickets'}
          <span className="quiet"> · {appliedFilter()}</span>
        </p>
        <ul aria-label="Mostrar u ocultar estados">
          {columns.map(({ status, columnTickets }) => {
            const shownStatus = !hiddenStatuses.includes(status.id)
            return (
              <li key={status.id}>
                <button
                  type="button"
                  className={shownStatus ? '' : 'is-off'}
                  style={shownStatus ? laneVars(status.color) : undefined}
                  aria-pressed={shownStatus}
                  onClick={() => toggleStatus(status.id)}
                >
                  <span>{status.name}</span>
                  <strong>{columnTickets.length}</strong>
                </button>
              </li>
            )
          })}
        </ul>
      </div>
      <div className="board" ref={boardRef}>
        {columns.filter(({ status }) => !hiddenStatuses.includes(status.id)).map(({ status, columnTickets, limit, visible, hidden }) => {
          return (
          <section
            className={drop?.statusId === status.id && !drop.targetId ? 'column is-drop' : 'column'}
            style={laneVars(status.color)}
            data-column={status.id}
            key={status.id}
          >
            <header>
              <strong>{status.name}</strong>
              <span className="column-count">{columnTickets.length}</span>
            </header>
            {visible.map((ticket) => {
              const kids = childrenByParent.get(ticket.id) || []
              const isParent = kids.length > 0
              const parentTicket = ticket.parent_id ? ticketById.get(ticket.parent_id) : null
              const lane = mates(tickets, ticket)
              const laneIndex = lane.findIndex((item) => item.id === ticket.id)
              return (
              <article
                className={[
                  'card',
                  isParent ? 'is-parent' : '',
                  draggingId === ticket.id ? 'is-dragging' : '',
                ].filter(Boolean).join(' ')}
                data-ticket={ticket.id}
                data-status={status.id}
                key={ticket.id}
              >
                {ticket.hotfix && <HotfixTape />}
                {isParent && <p className="card-banner">Padre</p>}
                <div className="card-top">
                  {editable && (
                  <div className="card-order">
                    <button className="btn quiet" type="button" aria-label="Subir" disabled={Boolean(busy) || laneIndex <= 0} onClick={() => reorder(ticket.id, -1)}>
                      <Arrow up />
                    </button>
                    <button
                      className="btn quiet grip"
                      type="button"
                      aria-label="Arrastrar"
                      disabled={Boolean(busy) || isParent}
                      onPointerDown={(event) => startDrag(event, ticket)}
                    >
                      <Grip />
                    </button>
                    <button className="btn quiet" type="button" aria-label="Bajar" disabled={Boolean(busy) || laneIndex < 0 || laneIndex >= lane.length - 1} onClick={() => reorder(ticket.id, 1)}>
                      <Arrow />
                    </button>
                  </div>
                  )}
                  <Link className="card-key" to={`t/${ticket.id}`}>
                    <em>{ticketKey(company.ticket_prefix, ticket.public_number)}</em>
                  </Link>
                </div>
                <Link className="card-body" to={`t/${ticket.id}`}>
                  {parentTicket && (
                    <span className="card-of">Hijo de {ticketKey(company.ticket_prefix, parentTicket.public_number)}</span>
                  )}
                  {ticket.contact_name && <span className="card-of">Lo pidió {ticket.contact_name}</span>}
                  <p>{ticket.title}</p>
                  {categoriesOf(ticket.id).length > 0 && (
                    <span className="card-cats">
                      {categoriesOf(ticket.id).map((category) => (
                        <span key={category.id}>{category.name}</span>
                      ))}
                    </span>
                  )}
                  <TicketChips priority={ticket.priority} estimate={ticket.estimate} />
                </Link>
                <div className="card-meter">
                  <Progress value={ticket.progress} />
                  {editable && !isParent && status.kind !== 'close' && (
                    <LocalPercent
                      value={ticket.local_percent}
                      disabled={Boolean(busy)}
                      onChange={(next) => saveLocal(ticket, next)}
                    />
                  )}
                </div>
                <CardDispatch
                  editable={editable}
                  isChild={Boolean(ticket.parent_id)}
                  disabled={Boolean(busy)}
                  time={ticket.approx_time}
                  onTime={(value) => saveTime(ticket.id, value)}
                  assigneeId={ticket.assignee_id}
                  assigneeName={ticket.assignee_id ? assigneeLabel(assigneeById, ticket.assignee_id) : ''}
                  members={members}
                  versionId={ticket.version_id}
                  versions={versions}
                  versionCategories={versionCategories}
                  sprintId={ticket.sprint_id}
                  sprintName={sprintOf(ticket)}
                  sprints={sprints}
                  openField={planMenu?.ticketId === ticket.id ? planMenu.field : ''}
                  onOpen={(field) => setPlanMenu(field ? { ticketId: ticket.id, field } : null)}
                  onChange={(field, value) => assign(ticket.id, field, value)}
                />
                {isParent && (
                  <div className="card-children">
                    {kids.map((child) => (
                      <Link key={child.id} to={`t/${child.id}`}>
                        <span>{ticketKey(company.ticket_prefix, child.public_number)}</span>
                        <span>{formatProgress(child.progress)}%</span>
                      </Link>
                    ))}
                    <button className="btn quiet" type="button" onClick={() => setSearchParams({ hijos: ticket.id })}>
                      Ver hijos
                    </button>
                  </div>
                )}
                {editable && !isParent && status.allows_delete && (
                  <button className="btn danger card-delete" type="button" disabled={Boolean(busy)} onClick={() => discard(ticket)}>
                    Eliminar
                  </button>
                )}
              </article>
              )
            })}
            {hidden > 0 && status.kind === 'work' && (
              <ColumnTail limit={limit} onMore={() => reveal(status.id, columnTickets.length)} />
            )}
            {hidden > 0 && status.kind !== 'work' && (
              <button className="btn quiet column-more" type="button" onClick={() => reveal(status.id, columnTickets.length)}>
                Ver más
              </button>
            )}
          </section>
          )
        })}
      </div>
    </section>
  )
}

function ColumnTail({ limit, onMore }) {
  const ref = useRef(null)
  const onMoreRef = useRef(onMore)
  onMoreRef.current = onMore

  useEffect(() => {
    const node = ref.current
    if (!node) return undefined
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) onMoreRef.current()
    }, { rootMargin: '280px 0px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [limit])

  return <div ref={ref} className="column-tail" />
}

function Arrow({ up = false }) {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <path
        d={up ? 'M7 11 V3 M3.5 6.5 L7 3 L10.5 6.5' : 'M7 3 V11 M3.5 7.5 L7 11 L10.5 7.5'}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </svg>
  )
}

function Grip() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <path d="M3 5 H15 M3 9 H15 M3 13 H15" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  )
}
