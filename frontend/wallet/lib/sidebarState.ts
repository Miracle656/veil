/**
 * Whether the desktop sidebar is collapsed to its icon rail.
 *
 * The choice lives in two places: localStorage, so it survives a reload, and
 * a `data-sidebar="collapsed"` attribute on <html>, which is what the CSS
 * reads. The root layout's inline script copies the stored choice onto <html>
 * before first paint, so a collapsed sidebar never flashes open, and the
 * sidebar keeps its width as the shell remounts between sections.
 */

export const SIDEBAR_STORAGE_KEY = 'veil_sidebar_collapsed'
export const SIDEBAR_CHANGE_EVENT = 'veil-sidebar-change'

/** Run before first paint; see app/layout.tsx. Kept here beside the key it reads. */
export const SIDEBAR_BOOT_SCRIPT = `if(localStorage.getItem('${SIDEBAR_STORAGE_KEY}')==='1')document.documentElement.setAttribute('data-sidebar','collapsed');`

function applyAttribute(collapsed: boolean) {
  if (collapsed) document.documentElement.setAttribute('data-sidebar', 'collapsed')
  else document.documentElement.removeAttribute('data-sidebar')
}

export function isSidebarCollapsed(): boolean {
  return document.documentElement.getAttribute('data-sidebar') === 'collapsed'
}

export function setSidebarCollapsed(collapsed: boolean): void {
  applyAttribute(collapsed)
  try {
    if (collapsed) localStorage.setItem(SIDEBAR_STORAGE_KEY, '1')
    else localStorage.removeItem(SIDEBAR_STORAGE_KEY)
  } catch {
    // Storage can be unavailable (a private window, a blocked site). The
    // sidebar still changes now; it just will not be remembered.
  }
  window.dispatchEvent(new Event(SIDEBAR_CHANGE_EVENT))
}

/**
 * Calls `onChange` when the sidebar is collapsed or expanded here or in
 * another tab. A change in another tab arrives as a storage event, which is
 * applied to this page's <html> first so both tabs agree.
 */
export function subscribeSidebar(onChange: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key !== SIDEBAR_STORAGE_KEY) return
    applyAttribute(e.newValue === '1')
    onChange()
  }
  window.addEventListener(SIDEBAR_CHANGE_EVENT, onChange)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(SIDEBAR_CHANGE_EVENT, onChange)
    window.removeEventListener('storage', onStorage)
  }
}
