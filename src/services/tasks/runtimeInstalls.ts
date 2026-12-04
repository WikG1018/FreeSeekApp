type Install = { sessionId:string; replyId:string; runId:string; jobId:string }
const key = 'freeseek:agent-runtime-installs'
let current: Install[] | undefined
export function runtimeInstalls() {
  if (!current) {
    try {
      const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
      current = Array.isArray(value) ? value.filter(v=>v && ['sessionId','replyId','runId','jobId'].every(k=>typeof v[k]==='string' && v[k].length<=512)).slice(-16) : []
    } catch { current=[] }
  }
  return current
}
export function trackRuntimeInstall(item: Install, wanted: boolean) {
  current=runtimeInstalls().filter(old=>old.jobId!==item.jobId)
  if (wanted) { current=[...current.slice(-15),item] }
  try {
    if (current.length) {localStorage.setItem(key,JSON.stringify(current))}
    else {localStorage.removeItem(key)}
  } catch { /* The conversation checkpoint still holds the installation request. */ }
}
