export const MAIN_WINDOW_TITLEBAR_HEIGHT = 44
export const MAIN_WINDOW_TITLEBAR_CONTROL_HEIGHT = 30

export type SelectionSurfaceChromeMaterial = 'glass' | 'vibrancy' | 'acrylic' | null

function supportsWindowsSystemBackdrop(platform: NodeJS.Platform, systemVersion: string): boolean {
  return platform === 'win32' && Number(systemVersion.split('.')[2]) >= 22621
}

export function isMacosLiquidGlassVersion(
  platform: NodeJS.Platform,
  systemVersion: string
): boolean {
  if (platform !== 'darwin') return false
  const major = Number(systemVersion.split('.')[0])
  return Number.isFinite(major) && major >= 26
}

export function getMainWindowChromeMaterial(
  platform: NodeJS.Platform,
  systemVersion: string
): 'vibrancy' | 'mica' | null {
  if (platform === 'darwin') return 'vibrancy'
  if (supportsWindowsSystemBackdrop(platform, systemVersion)) return 'mica'
  return null
}

export function getSelectionSurfaceChromeMaterial(
  platform: NodeJS.Platform,
  systemVersion: string
): SelectionSurfaceChromeMaterial {
  if (platform === 'darwin') {
    return isMacosLiquidGlassVersion(platform, systemVersion) ? 'glass' : 'vibrancy'
  }
  return supportsWindowsSystemBackdrop(platform, systemVersion) ? 'acrylic' : null
}
