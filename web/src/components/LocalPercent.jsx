import { formatProgress } from '../lib/format'

const STEP = 10

function nextLocal(value, delta) {
  const current = Math.max(0, Math.min(100, Math.round(Number(value) || 0)))
  return Math.max(0, Math.min(100, current + delta))
}

export function LocalPercent({ value, disabled, onChange }) {
  const current = nextLocal(value, 0)
  const down = nextLocal(current, -STEP)
  const up = nextLocal(current, STEP)

  return (
    <div className="local-percent">
      <span>Este estado</span>
      <button
        className="btn quiet"
        type="button"
        aria-label="Bajar el porcentaje del estado"
        disabled={disabled || down === current}
        onClick={() => onChange(down)}
      >
        −
      </button>
      <strong>{formatProgress(current)}%</strong>
      <button
        className="btn quiet"
        type="button"
        aria-label="Subir el porcentaje del estado"
        disabled={disabled || up === current}
        onClick={() => onChange(up)}
      >
        +
      </button>
    </div>
  )
}
