const key = 'tablero-theme'

export function storedTheme() {
  try {
    const saved = localStorage.getItem(key)
    if (saved === 'dark' || saved === 'light') return saved
  } catch {
    /* el navegador puede bloquear el almacenamiento */
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function applyTheme(theme) {
  document.documentElement.dataset.theme = theme
  document.documentElement.style.colorScheme = theme
}

export function bootTheme() {
  applyTheme(storedTheme())
}

export function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'
  try {
    localStorage.setItem(key, next)
  } catch {
    /* sigue el cambio en esta visita */
  }
  applyTheme(next)
  return next
}
