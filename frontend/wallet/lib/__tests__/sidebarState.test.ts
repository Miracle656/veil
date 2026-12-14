import {
  SIDEBAR_BOOT_SCRIPT,
  SIDEBAR_STORAGE_KEY,
  isSidebarCollapsed,
  setSidebarCollapsed,
  subscribeSidebar,
} from '../sidebarState'

beforeEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('data-sidebar')
})

describe('sidebar collapsed state', () => {
  it('starts expanded', () => {
    expect(isSidebarCollapsed()).toBe(false)
  })

  it('collapses and expands, remembering the choice', () => {
    setSidebarCollapsed(true)
    expect(document.documentElement.getAttribute('data-sidebar')).toBe('collapsed')
    expect(localStorage.getItem(SIDEBAR_STORAGE_KEY)).toBe('1')

    setSidebarCollapsed(false)
    expect(document.documentElement.hasAttribute('data-sidebar')).toBe(false)
    expect(localStorage.getItem(SIDEBAR_STORAGE_KEY)).toBeNull()
  })

  it('tells subscribers, and stops when they unsubscribe', () => {
    const onChange = jest.fn()
    const unsubscribe = subscribeSidebar(onChange)
    setSidebarCollapsed(true)
    expect(onChange).toHaveBeenCalledTimes(1)
    unsubscribe()
    setSidebarCollapsed(false)
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('follows a change made in another tab', () => {
    const onChange = jest.fn()
    const unsubscribe = subscribeSidebar(onChange)
    window.dispatchEvent(new StorageEvent('storage', { key: SIDEBAR_STORAGE_KEY, newValue: '1' }))
    expect(isSidebarCollapsed()).toBe(true)
    window.dispatchEvent(new StorageEvent('storage', { key: SIDEBAR_STORAGE_KEY, newValue: null }))
    expect(isSidebarCollapsed()).toBe(false)
    window.dispatchEvent(new StorageEvent('storage', { key: 'some_other_key', newValue: '1' }))
    expect(onChange).toHaveBeenCalledTimes(2)
    unsubscribe()
  })

  it('still collapses when storage is unavailable', () => {
    const setItem = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(() => setSidebarCollapsed(true)).not.toThrow()
    expect(isSidebarCollapsed()).toBe(true)
    setItem.mockRestore()
  })

  it('boot script applies a stored choice before React runs', () => {
    localStorage.setItem(SIDEBAR_STORAGE_KEY, '1')
    new Function(SIDEBAR_BOOT_SCRIPT)()
    expect(isSidebarCollapsed()).toBe(true)
  })
})
