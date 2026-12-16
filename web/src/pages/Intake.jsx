import { useEffect, useLayoutEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { absolutePath, configured, supabase } from '../lib/supabase'
import { brandVars, kindName, messageFrom } from '../lib/format'
import { logoPublicUrl } from '../lib/logo'
import { takeFiles, uploadTicketFiles } from '../lib/files'
import { FilePicker } from '../components/Files'
import { ActionButton, Alert, KindChoice, Secret, useFeedback } from '../components/ui'

const forms = {
  ticket: {
    intro: 'Cuéntanos el problema. Al enviarlo recibes una liga para seguir el avance, sin crear cuenta.',
    title: 'Resumen del problema',
    titleHint: 'Una frase corta. Ejemplo: No puedo descargar mi estado de cuenta.',
    questions: [
      { key: 'actual', label: 'Qué está pasando', hint: 'El resultado que ves ahora.', required: true, tall: true },
      { key: 'expected', label: 'Qué debería pasar', hint: 'El resultado que esperabas.', required: true, tall: true },
      { key: 'where', label: 'En qué sección ocurrió', hint: 'La pantalla, el menú o la parte donde lo viste.', part: 'place' },
      { key: 'steps', label: 'Cómo repetir el problema', hint: 'Los pasos, en el orden en que los hiciste.', part: 'place', tall: true },
      { type: 'device', part: 'place' },
      { key: 'since', label: 'Desde cuándo', hint: 'El día o el momento en que empezó.', part: 'place' },
    ],
  },
  request: {
    intro: 'Cuéntanos la mejora o la idea. Al enviarlo recibes una liga para seguir el avance, sin crear cuenta.',
    title: 'Título',
    titleHint: '',
    questions: [
      { key: 'want', label: 'Qué quieres que se pueda hacer', hint: '', required: true, tall: true },
      { key: 'why', label: 'Por qué hace falta', hint: '', part: 'place' },
      { key: 'how', label: 'Cómo lo imaginas', hint: '', part: 'place', tall: true },
      { key: 'needWhere', label: 'Dónde lo necesitas', hint: '', part: 'place' },
      { key: 'who', label: 'A quién le serviría', hint: '', part: 'place' },
    ],
  },
}

const surfaces = [
  { id: 'mobile', name: 'Móvil' },
  { id: 'web', name: 'Página web' },
]

const systems = {
  mobile: [
    { id: 'android', name: 'Android' },
    { id: 'ios', name: 'iOS' },
  ],
  web: [
    { id: 'chrome', name: 'Chrome' },
    { id: 'brave', name: 'Brave' },
    { id: 'safari', name: 'Safari' },
    { id: 'opera', name: 'Opera' },
    { id: 'other', name: 'Otro' },
  ],
}

const evidenceHint = 'Recomendado. Una captura o un archivo ayudan a ver el problema. Imágenes, Excel, Word o HTML. Hasta 8 archivos, de 10 MB.'

function deviceText(surface, system, other) {
  const place = surfaces.find((item) => item.id === surface)?.name
  if (!place) return ''
  if (system === 'other') {
    const name = other.trim()
    return name ? `${place}, ${name}` : place
  }
  const detail = systems[surface]?.find((item) => item.id === system)?.name
  return detail ? `${place}, ${detail}` : place
}

function reportBody(kind, answers, company, device) {
  const lines = [['Tipo', kindName(kind)]]
  const partner = company.trim()
  if (partner) lines.push(['Empresa o partner', partner])
  forms[kind].questions.forEach((question) => {
    if (question.type === 'device') {
      if (device) lines.push(['Desde dónde lo viste', device])
      return
    }
    const value = (answers[question.key] || '').trim()
    if (value) lines.push([question.label, value])
  })
  return lines.map(([label, value]) => `${label}\n${value}`).join('\n\n')
}

function Need() {
  return <span className="need">Obligatorio</span>
}

function DeviceField({ surface, system, other, onSurface, onSystem, onOther }) {
  const options = systems[surface] || []
  return (
    <div className="field">
      <span id="device-place">Desde dónde lo viste</span>
      <p className="quiet">Primero elige móvil o página web.</p>
      <div className="device-picks">
        <select
          aria-labelledby="device-place"
          value={surface}
          onChange={(event) => {
            onSurface(event.target.value)
            onSystem('')
            onOther('')
          }}
        >
          <option value="">Elige una opción</option>
          {surfaces.map((item) => (
            <option value={item.id} key={item.id}>{item.name}</option>
          ))}
        </select>
        {options.length > 0 && (
          <select value={system} onChange={(event) => onSystem(event.target.value)}>
            <option value="">{surface === 'mobile' ? 'Elige el sistema' : 'Elige el navegador'}</option>
            {options.map((item) => (
              <option value={item.id} key={item.id}>{item.name}</option>
            ))}
          </select>
        )}
        {surface === 'web' && system === 'other' && (
          <label className="field">
            <span>Cuál navegador <Need /></span>
            <input
              value={other}
              onChange={(event) => onOther(event.target.value)}
              placeholder="Escribe el navegador"
              required
              maxLength={80}
            />
          </label>
        )}
      </div>
    </div>
  )
}

export function Intake() {
  const { token } = useParams()
  const [heading, setHeading] = useState(null)
  const [kind, setKind] = useState('ticket')
  const [title, setTitle] = useState('')
  const [answers, setAnswers] = useState({
    actual: '',
    expected: '',
    where: '',
    steps: '',
    since: '',
    want: '',
    why: '',
    how: '',
    who: '',
    needWhere: '',
  })
  const [surface, setSurface] = useState('')
  const [system, setSystem] = useState('')
  const [browserOther, setBrowserOther] = useState('')
  const [reporter, setReporter] = useState('')
  const [company, setCompany] = useState('')
  const [email, setEmail] = useState('')
  const [files, setFiles] = useState([])
  const [viewToken, setViewToken] = useState('')
  const [link, setLink] = useState('')
  const [error, setError] = useState('')
  const { busy, run } = useFeedback()

  useLayoutEffect(() => {
    if (!heading) return undefined
    const root = document.documentElement
    const style = brandVars({
      brand_color: heading.brandColor,
      accent_color: heading.accentColor,
      background_color: heading.backgroundColor,
    })
    for (const [key, value] of Object.entries(style)) root.style.setProperty(key, value)
    return () => {
      for (const key of Object.keys(style)) root.style.removeProperty(key)
    }
  }, [heading])

  useEffect(() => {
    if (!supabase) return
    supabase.rpc('read_intake', { p_token: token }).then(({ data, error: readError }) => {
      if (readError || !data) setError(readError ? messageFrom(readError) : 'No se encontró la liga.')
      else setHeading(data)
    })
  }, [token])

  function setAnswer(key, value) {
    setAnswers((current) => ({ ...current, [key]: value }))
  }

  function pickFiles(list) {
    const picked = takeFiles(files, list)
    setFiles(picked.files)
    setError(picked.error)
  }

  async function sendFiles(ticketToken, chosen) {
    const failed = await uploadTicketFiles({ viewToken: ticketToken, files: chosen })
    setFiles(failed.map((item) => item.file))
    if (failed.length === 0) return true
    setError(failed.map((item) => `${item.file.name}: ${item.error}`).join(' '))
    return false
  }

  async function submit(event) {
    event.preventDefault()
    await run('send', async () => {
      setError('')
      if (viewToken) return sendFiles(viewToken, files)
      const name = reporter.trim()
      const partner = company.trim()
      const mail = email.trim()
      if (!name) {
        setError('El nombre completo es obligatorio.')
        return false
      }
      if (!partner) {
        setError('La empresa o el partner es obligatorio.')
        return false
      }
      if (!mail) {
        setError('El correo electrónico es obligatorio.')
        return false
      }
      const formKind = heading?.kinds === 'ticket' ? 'ticket' : kind
      const body = reportBody(formKind, answers, partner, deviceText(surface, system, browserOther))
      if (body.length > 8000) {
        setError('El reporte es demasiado largo. Recórtalo un poco.')
        return false
      }
      const { data, error: createError } = await supabase.rpc('create_ticket_from_intake', {
        p_token: token,
        p_title: title,
        p_body: body,
        p_email: mail,
        p_name: name,
      })
      if (createError) {
        setError(messageFrom(createError))
        return false
      }
      setViewToken(data.viewToken)
      setLink(absolutePath(`/t/${data.viewToken}`))
      if (files.length === 0) return
      return sendFiles(data.viewToken, files)
    })
  }

  if (!configured) return <main className="letter"><h1>Falta configurar Supabase.</h1></main>
  if (!heading) {
    return (
      <main className="letter">
        <Alert>{error}</Alert>
        {!error && <p className="quiet">Un momento.</p>}
      </main>
    )
  }

  const logoUrl = logoPublicUrl(heading.logoPath)
  const ticketOnly = heading.kinds === 'ticket'
  const formKind = ticketOnly ? 'ticket' : kind
  const form = forms[formKind]
  const fileCopy = formKind === 'ticket'
    ? { label: 'Evidencias', hint: evidenceHint }
    : {}

  return (
    <main className="letter page">
      <p className="brand-name">
        {logoUrl && <img className="report-logo" src={logoUrl} alt="" />}
        <span className="kicker">{heading.companyName || 'Tablero'}</span>
      </p>
      <h1>{heading.label || 'Nuevo ticket'}</h1>
      <p className="quiet">{form.intro}</p>
      <Alert>{error}</Alert>
      <Secret label="Tu liga de seguimiento" value={link} copyLabel="Copiar liga" />
      {!link && (
        <form className="report" onSubmit={submit}>
          {!ticketOnly && <KindChoice value={kind} onChange={setKind} />}
          <section className="report-sheet">
            <h2>Quién escribe</h2>
            <label className="field">
              <span>Nombre completo <Need /></span>
              <p className="quiet">Nombre y apellidos.</p>
              <input
                value={reporter}
                onChange={(event) => setReporter(event.target.value)}
                required
                maxLength={80}
                autoComplete="name"
              />
            </label>
            <label className="field">
              <span>Empresa o partner <Need /></span>
              <p className="quiet">La empresa desde la que nos escribes.</p>
              <input
                value={company}
                onChange={(event) => setCompany(event.target.value)}
                required
                maxLength={120}
                autoComplete="organization"
              />
            </label>
            <label className="field">
              <span>Correo electrónico <Need /></span>
              <p className="quiet">Te escribimos aquí si nos falta un dato.</p>
              <input
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
                maxLength={320}
                autoComplete="email"
              />
            </label>
          </section>
          <section className="report-sheet">
            <h2>El problema</h2>
            <label className="field">
              <span>{form.title} <Need /></span>
              {form.titleHint && <p className="quiet">{form.titleHint}</p>}
              <input value={title} onChange={(event) => setTitle(event.target.value)} required maxLength={200} />
            </label>
            {form.questions.filter((question) => question.part !== 'place').map((question) => (
              <label className="field" key={question.key}>
                <span>{question.label} {question.required && <Need />}</span>
                {question.hint && <p className="quiet">{question.hint}</p>}
                <textarea
                  className={question.tall ? undefined : 'short'}
                  value={answers[question.key]}
                  onChange={(event) => setAnswer(question.key, event.target.value)}
                  required={question.required}
                />
              </label>
            ))}
          </section>
          <section className="report-sheet">
            <h2>{formKind === 'ticket' ? 'Para encontrarlo' : 'Más detalle'}</h2>
            <p className="quiet">
              {formKind === 'ticket'
                ? 'Opcional. Con esto lo ubicamos más rápido.'
                : 'Opcional. Cuéntalo si ya lo tienes claro.'}
            </p>
            {form.questions.filter((question) => question.part === 'place').map((question) => (
              question.type === 'device' ? (
                <DeviceField
                  key="device"
                  surface={surface}
                  system={system}
                  other={browserOther}
                  onSurface={setSurface}
                  onSystem={setSystem}
                  onOther={setBrowserOther}
                />
              ) : (
                <label className="field" key={question.key}>
                  <span>{question.label}</span>
                  {question.hint && <p className="quiet">{question.hint}</p>}
                  <textarea
                    className={question.tall ? undefined : 'short'}
                    value={answers[question.key]}
                    onChange={(event) => setAnswer(question.key, event.target.value)}
                    required={question.required}
                  />
                </label>
              )
            ))}
            <FilePicker
              files={files}
              disabled={Boolean(busy)}
              flush
              onPick={pickFiles}
              onRemove={(index) => setFiles((current) => current.filter((_, item) => item !== index))}
              {...fileCopy}
            />
          </section>
          <ActionButton name="send" busy={busy} pending="Enviando…" className="btn" type="submit">
            Enviar
          </ActionButton>
        </form>
      )}
      {link && files.length > 0 && (
        <div>
          <FilePicker
            files={files}
            disabled={Boolean(busy)}
            onPick={pickFiles}
            onRemove={(index) => setFiles((current) => current.filter((_, item) => item !== index))}
            flush
            {...fileCopy}
          />
          <ActionButton name="send" busy={busy} pending="Subiendo…" className="btn" type="button" onClick={submit} style={{ marginTop: '1rem' }}>
            Reintentar archivos
          </ActionButton>
        </div>
      )}
    </main>
  )
}
