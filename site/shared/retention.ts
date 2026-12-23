export const trashRetention = 30 * 24 * 60 * 60 * 1000
const isoUTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/

export function trashExpiry(deletedAt?: string): number | undefined {
  if (!deletedAt || !isoUTC.test(deletedAt)) return
  const time = Date.parse(deletedAt)
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 19) !== deletedAt.slice(0, 19)) return
  return time + trashRetention
}
