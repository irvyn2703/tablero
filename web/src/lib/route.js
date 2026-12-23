export function isVersionBranch(name) {
  const value = String(name || '')
  return /^[A-Za-z0-9._/-]+$/.test(value)
    && !value.startsWith('/')
    && !value.endsWith('/')
    && !value.endsWith('.')
    && !value.startsWith('.')
    && !value.includes('//')
    && !value.includes('..')
    && !value.includes('/.')
    && !value.endsWith('.lock')
}

export function ticketLane({ hotfix, large }) {
  if (hotfix) return 'hotfix'
  if (large) return 'large'
  return 'small'
}

export function laneLabel(lane) {
  if (lane === 'hotfix') return 'Hot-fix'
  if (lane === 'large') return 'Cambio grande'
  return 'Cambio pequeño'
}

export function branchSlug(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function suggestVersionBranch(categoryName, versionName) {
  return branchSlug([categoryName, versionName].filter(Boolean).join('-')) || 'version'
}

export function ticketRoute({ ticket, parent, version, repos, chosenRepos }) {
  const lead = parent || ticket
  const hotfix = Boolean(lead?.hotfix)
  const large = Boolean(lead?.is_large)
  const lane = ticketLane({ hotfix, large })
  const versionBranch = version?.branch_name || ''
  const fromBranch = lane === 'small' && versionBranch ? versionBranch : 'main'
  const pull = (repos || []).find((repo) => (chosenRepos || []).includes(repo.id))
  return {
    lane,
    hotfix,
    large,
    fromBranch,
    pullBranch: pull?.default_branch || 'develop',
    versionBranch: versionBranch || null,
  }
}
