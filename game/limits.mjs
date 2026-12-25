// One instance per server. Keep a rolling minute for each peer or account.
// Expiry order follows the last accepted request, so pruning stops at the first live key.
export function limiter(capacity = 10000) {
  const windows = new Map()
  return (key, max, now = Date.now()) => {
    const cutoff = now - 60000
    for (const [k, stamps] of windows) {
      if (stamps.at(-1) > cutoff) break
      windows.delete(k)
    }
    const live = (windows.get(key) || []).filter(at => at > cutoff)
    if (live.length >= max || (!live.length && windows.size >= capacity)) return false
    windows.delete(key)
    windows.set(key, [...live, now])
    return true
  }
}
