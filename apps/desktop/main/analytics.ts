import type { DesktopIpc } from './ipc/bridge'
import type { AnalyticsEventName } from '@openchatlab/shared-types'

// Retain renderer contracts without creating a tracking identifier or calling upstream telemetry.
export function registerAnalyticsHandlers(ctx: DesktopIpc): void {
  ctx.handle('analytics:getEnabled', () => false)
  ctx.handle('analytics:setEnabled', (_, enabled: boolean) => ({ success: enabled === false }))
  ctx.handle('analytics:trackDailyActive', () => undefined)
  ctx.handle('analytics:track', () => undefined)
}

export function trackAppEvent(_eventName: AnalyticsEventName, _properties?: Record<string, unknown>): void {
  // Disabled for the independent desktop build.
}
