import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cleanApproxTime, localDateKey, memberName, sprintSpan } from '../lib/format'
import { GithubFace } from './ui'
import { sprintChoices, versionGroups } from './PlanFields'

const FIELDS = [
  { id: 'assignee', kicker: 'Persona', empty: 'Asignar', idle: 'Sin asignar', noun: 'persona', tone: 'is-person' },
  { id: 'version', kicker: 'Versión', empty: 'Elegir', idle: 'Sin versión', noun: 'versión', tone: 'is-version' },
  { id: 'sprint', kicker: 'Sprint', empty: 'Elegir', idle: 'Backlog', noun: 'sprint', tone: 'is-sprint' },
]

function fold(value) {
  return String(value || '')
    .toLocaleLowerCase('es')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
}

function matches(query, ...parts) {
  const needle = fold(query)
  if (!needle) return true
  return parts.some((part) => fold(part).includes(needle))
}

function personGroups(members, query) {
  const items = members
    .map((member) => ({ id: member.user_id, label: memberName(member), github: member.github || '' }))
    .filter((item) => matches(query, item.label))
  return items.length ? [{ label: '', items }] : []
}

const RECENT_VERSIONS = 3

function versionOptions(versions, categories, query, keepId) {
  const kept = new Set()
  for (const group of versionGroups(versions, categories)) {
    group.items.slice(0, RECENT_VERSIONS).forEach((version) => kept.add(version.id))
  }
  if (keepId) kept.add(keepId)
  return versionGroups(versions.filter((version) => kept.has(version.id)), categories)
    .map((group) => ({
      label: group.label,
      items: group.items
        .map((version) => ({ id: version.id, label: version.name }))
        .filter((item) => matches(query, item.label, group.label)),
    }))
    .filter((group) => group.items.length)
}

function sprintOptions(sprints, selectedId, query) {
  return sprintChoices(sprints, selectedId, localDateKey())
    .map((group) => ({
      label: group.label,
      items: group.sprints
        .map((sprint) => {
          const span = sprintSpan(sprint)
          return { id: sprint.id, label: span ? `${sprint.name} · ${span}` : sprint.name }
        })
        .filter((item) => matches(query, item.label, group.label)),
    }))
    .filter((group) => group.items.length)
}

function versionFace(versions, categories, versionId) {
  const version = versions.find((item) => item.id === versionId)
  if (!version) return { kicker: 'Versión', name: '' }
  const category = categories.find((item) => item.id === version.category_id)
  return { kicker: category?.name || 'Versión', name: version.name }
}

function optionCount(groups) {
  return groups.reduce((total, group) => total + group.items.length, 0)
}

function holdNextClick() {
  function trap(event) {
    event.preventDefault()
    event.stopPropagation()
  }
  document.addEventListener('pointerdown', trap, true)
  document.addEventListener('click', trap, true)
  window.setTimeout(() => {
    document.removeEventListener('pointerdown', trap, true)
    document.removeEventListener('click', trap, true)
  }, 450)
}

function menuSpot(node) {
  const rect = node.getBoundingClientRect()
  const below = Math.max(96, window.innerHeight - rect.bottom - 12)
  return {
    left: rect.left,
    width: rect.width,
    top: rect.bottom - 1,
    maxHeight: Math.min(256, below),
  }
}

function TimeCell({ value, editable, disabled, onSave, onOpen }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const skip = useRef(false)
  const inputRef = useRef(null)
  const shown = String(value ?? '').trim()

  useEffect(() => {
    if (editing) inputRef.current?.select()
  }, [editing])

  function commit() {
    if (skip.current) {
      skip.current = false
      setEditing(false)
      return
    }
    setEditing(false)
    const next = cleanApproxTime(draft)
    if (next === cleanApproxTime(shown)) return
    onSave(next)
  }

  function onKey(event) {
    if (event.key === 'Enter') {
      event.preventDefault()
      event.currentTarget.blur()
    }
    if (event.key === 'Escape') {
      skip.current = true
      setDraft(shown)
      setEditing(false)
    }
  }

  const className = [
    'dispatch-cell',
    shown ? 'is-time' : 'is-empty',
    editing ? 'is-writing' : '',
  ].filter(Boolean).join(' ')
  const label = shown || 'Sin estimar'

  if (editing) {
    return (
      <label className={className}>
        <span className="dispatch-kicker">Tiempo</span>
        <input
          ref={inputRef}
          className="dispatch-time"
          value={draft}
          maxLength={40}
          placeholder="1 semana y 2 días"
          aria-label="Tiempo aproximado"
          disabled={disabled}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={onKey}
        />
      </label>
    )
  }

  const body = (
    <>
      <span className="dispatch-kicker">Tiempo</span>
      <span className="dispatch-value">{label}</span>
    </>
  )
  if (!editable) return <span className={className}>{body}</span>
  return (
    <button
      className={className}
      type="button"
      disabled={disabled}
      aria-label={shown ? `Tiempo aproximado: ${shown}` : 'Tiempo aproximado. Sin estimar'}
      onClick={() => {
        onOpen('')
        setDraft(shown)
        setEditing(true)
      }}
    >
      {body}
    </button>
  )
}

export function CardDispatch({
  editable,
  isChild,
  disabled,
  time,
  onTime,
  assigneeId,
  assigneeName,
  members,
  versionId,
  versions,
  versionCategories,
  sprintId,
  sprintName,
  sprints,
  openField,
  onOpen,
  onChange,
}) {
  const rootRef = useRef(null)
  const menuRef = useRef(null)
  const cellRefs = useRef(new Map())
  const onOpenRef = useRef(onOpen)
  onOpenRef.current = onOpen
  const [query, setQuery] = useState('')
  const [spot, setSpot] = useState(null)
  const fields = FIELDS.filter((field) => !isChild || field.id === 'assignee')
  const person = members.find((member) => member.user_id === assigneeId)
  const values = {
    assignee: { id: assigneeId || '', name: assigneeName || '', github: person?.github || '' },
    version: { id: versionId || '', ...versionFace(versions, versionCategories, versionId) },
    sprint: { id: sprintId || '', name: sprintName || '' },
  }
  const open = fields.find((field) => field.id === openField) || null

  useEffect(() => {
    setQuery('')
  }, [openField])

  useLayoutEffect(() => {
    if (!open) return undefined
    function node() {
      return cellRefs.current.get(open.id) || rootRef.current
    }
    function place() {
      const current = node()
      if (current) setSpot(menuSpot(current))
    }
    const current = node()
    if (current && window.innerHeight - current.getBoundingClientRect().bottom < 180) {
      current.scrollIntoView({ block: 'start', inline: 'nearest' })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    document.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      document.removeEventListener('scroll', place, true)
    }
  }, [open])

  const menuReady = Boolean(spot)

  useEffect(() => {
    if (!open) {
      setSpot(null)
      return undefined
    }
    if (!menuReady) return undefined
    menuRef.current?.querySelector('input, button')?.focus({ preventScroll: true })
    function onPointer(event) {
      if (rootRef.current?.contains(event.target) || menuRef.current?.contains(event.target)) return
      onOpenRef.current('')
    }
    function onKey(event) {
      if (event.key === 'Escape') onOpenRef.current('')
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, menuReady])

  const groups = !open ? [] : open.id === 'assignee'
    ? personGroups(members, query)
    : open.id === 'version'
      ? versionOptions(versions, versionCategories, query, values.version.id)
      : sprintOptions(sprints, values.sprint.id, query)
  const showFilter = !open ? false : optionCount(
    open.id === 'assignee'
      ? personGroups(members, '')
      : open.id === 'version'
        ? versionOptions(versions, versionCategories, '', values.version.id)
        : sprintOptions(sprints, values.sprint.id, ''),
  ) > 8

  function choose(value) {
    if (!open) return
    holdNextClick()
    onOpen('')
    onChange(open.id, value)
  }

  function onMenuKey(event) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const items = [...(menuRef.current?.querySelectorAll('[data-choice]') || [])]
    const index = items.indexOf(document.activeElement)
    if (index < 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        items[0]?.focus()
      }
      return
    }
    event.preventDefault()
    const next = event.key === 'ArrowDown' ? index + 1 : index - 1
    items[Math.min(items.length - 1, Math.max(0, next))]?.focus()
  }

  return (
    <div
      className={fields.length === 1 ? 'dispatch is-solo' : 'dispatch'}
      ref={rootRef}
    >
      <TimeCell value={time} editable={editable} disabled={disabled} onSave={onTime} onOpen={onOpen} />
      {fields.map((field) => {
        const value = values[field.id]
        const kicker = value.kicker || field.kicker
        const label = value.name || (editable ? field.empty : field.idle)
        const className = [
          'dispatch-cell',
          value.name ? field.tone : 'is-empty',
          open?.id === field.id ? 'is-open' : '',
        ].filter(Boolean).join(' ')
        const body = (
          <>
            <span className="dispatch-kicker">
              {field.id === 'assignee'
                ? value.github && <GithubFace login={value.github} name={label} />
                : kicker}
            </span>
            <span className="dispatch-value">{label}</span>
          </>
        )
        if (!editable) {
          return <span className={className} key={field.id}>{body}</span>
        }
        return (
          <button
            className={className}
            type="button"
            key={field.id}
            ref={(node) => {
              if (node) cellRefs.current.set(field.id, node)
              else cellRefs.current.delete(field.id)
            }}
            disabled={disabled}
            aria-expanded={open?.id === field.id}
            aria-label={value.name ? `${kicker}: ${value.name}` : `${kicker}. ${field.empty}`}
            onClick={() => onOpen(open?.id === field.id ? '' : field.id)}
          >
            {body}
          </button>
        )
      })}
      {open && spot && createPortal(
        <div
          className="dispatch-menu"
          ref={menuRef}
          style={{ left: spot.left, width: spot.width, top: spot.top, maxHeight: spot.maxHeight }}
          onKeyDown={onMenuKey}
        >
          {showFilter && (
            <input
              value={query}
              placeholder="Filtrar"
              aria-label={`Filtrar ${open.noun}`}
              onChange={(event) => setQuery(event.target.value)}
            />
          )}
          <button
            type="button"
            data-choice=""
            className={values[open.id].id ? '' : 'is-current'}
            onClick={() => choose('')}
          >
            {open.idle}
          </button>
          {groups.map((group) => (
            <div key={group.label || 'people'}>
              {group.label && <p className="dispatch-group">{group.label}</p>}
              {group.items.map((item) => (
                <button
                  type="button"
                  data-choice={item.id}
                  key={item.id}
                  className={item.id === values[open.id].id ? 'is-current' : ''}
                  onClick={() => choose(item.id)}
                >
                  <GithubFace login={item.github} name={item.label} />
                  {item.label}
                </button>
              ))}
            </div>
          ))}
          {query && groups.length === 0 && <p className="dispatch-empty">Nada con ese nombre.</p>}
        </div>,
        document.body,
      )}
    </div>
  )
}
