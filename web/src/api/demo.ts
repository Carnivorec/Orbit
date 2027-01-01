import type { Client } from './client'
import type { Job, Listener, Plugin, ProxyProfile, QRStatus, Run, Status } from './types'
import { ApiError } from './types'
import seed from './seed.json'

const copy = structuredClone
const uid = () => crypto.randomUUID()
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const started = Date.now()
const time = (delta = 0) =>
  new Date(Date.parse('2026-12-20T15:40:18Z') + Date.now() - started + delta)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ')
const session = {
  authenticated: true,
  has_passkeys: true,
  domain: 'orbit.carnivoretech.com',
  timezone: 'Asia/Shanghai',
}
const plugins = seed.plugins as unknown as (Omit<Plugin, 'files'> & { files: Record<string, string> })[]
const proxies: ProxyProfile[] = seed.proxies
const { passkeys, notifications } = seed
const history = new Map<string, Run[]>()
const jobs = seed.jobs.map(({ logs, ...item }) => {
  const job = item as Job
  history.set(
    job.id,
    job.streak_7d
      .filter((day) => day.status !== 'disabled')
      .reverse()
      .map((day, i) => ({
        id: i ? uid() : job.latest_run_id!,
        trigger: day.status === 'running' ? 'manual' : 'cron',
        status: day.status,
        started_at: day.date + ' ' + logs[0].replace('昨天 ', '').slice(0, 8),
        finished_at:
          day.status === 'running' ? null : day.date + ' ' + logs.at(-1)!.replace('昨天 ', '').slice(0, 8),
        duration_sec: job.last_duration_sec,
        summary: i ? (day.status === 'ok' ? '定时任务执行成功' : '执行超时') : job.summary,
        screenshot_url: i ? null : job.latest_screenshot_url,
        logs: i ? [day.date + (day.status === 'ok' ? ' [INFO] 执行完成' : ' [ERROR] 等待响应超时')] : logs,
      })),
  )
  return job
})
const findJob = (id: string) => jobs.find((j) => j.id === id)!
const findPlugin = (id: string) => plugins.find((p) => p.id === id)!
const findProxy = (id: string) => proxies.find((p) => p.id === id)!
const defaultId = () => proxies.find((p) => p.is_default)?.id ?? 'direct'
let emit: Listener = () => {}
let active: Job | undefined = findJob('job-dian115-alt')
const queue: Job[] = []
const completed = new Set(jobs.filter((j) => j.status === 'ok').map((j) => j.id))
function status(job: Job, value: Status) {
  job.status = value
  job.streak_7d[6].status = value
}
function resetFailures(job: Job) {
  job.consecutive_failures = 0
  job.cooldown_reason = null
}
const reachedLimit = (job: Job) => job.cooldown_reason?.startsWith('连续失败已达上限')
function nextRun(job: Job) {
  const [min, hour] = job.cron.split(' ')
  if (!job.enabled) return '已停用'
  if (job.cooldown_reason) return reachedLimit(job) ? '已暂停（达到失败上限）' : '已暂停（需人工介入）'
  return /^\d+$/.test(min + hour)
    ? '明天 ' + hour.padStart(2, '0') + ':' + min.padStart(2, '0')
    : '按计划执行'
}
function execute(job: Job, run: Run, initial = false) {
  if (job.needs_browser) active = job
  status(job, 'running')
  if (!initial) {
    job.last_run_at = run.started_at = time()
    job.summary = run.summary = '正在执行任务'
    run.status = 'running'
  }
  const log = (line: string) => {
    if (!jobs.includes(job)) return
    const entry = time().slice(11) + ' [INFO] ' + line
    run.logs.push(entry)
    emit('run_log', { run_id: run.id, line: entry })
  }
  emit('run_started', { run_id: run.id })
  log(job.needs_browser ? '已获取浏览器互斥槽' : '开始 HTTP 请求')
  const duration = initial ? 36000 : 5200
  setTimeout(() => log('正在检查会话状态'), 1200)
  setTimeout(() => log('收到响应，整理执行结果'), duration - 1400)
  setTimeout(() => {
    if (!jobs.includes(job)) return
    log('执行成功')
    completed.add(job.id)
    job.summary = run.summary = '任务已完成'
    job.last_duration_sec = run.duration_sec = duration / 1000 + (initial ? 12 : 0)
    run.finished_at = time()
    run.status = 'ok'
    resetFailures(job)
    status(job, job.enabled ? 'ok' : 'disabled')
    if (active === job) {
      active = undefined
      const next = queue.shift()
      if (next) execute(next, history.get(next.id)![0])
    }
    emit('run_finished', { run_id: run.id })
    emit('queue_updated', {})
  }, duration)
}
function launch(job: Job) {
  if (!job.enabled || job.cooldown_reason || ['running', 'queued'].includes(job.status))
    throw new Error('当前状态无法执行')
  const queued = Boolean(job.needs_browser && active)
  const run: Run = {
    id: uid(),
    trigger: 'manual',
    status: queued ? 'queued' : 'running',
    started_at: time(),
    finished_at: null,
    duration_sec: null,
    summary: '等待浏览器空闲',
    screenshot_url: null,
    logs: [],
  }
  history.get(job.id)!.unshift(run)
  job.latest_run_id = run.id
  job.latest_screenshot_url = job.last_duration_sec = null
  if (queued) {
    queue.push(job)
    status(job, 'queued')
    job.summary = run.summary
    emit('queue_updated', {})
  } else execute(job, run)
  return { run_id: run.id, queued, position: queued ? queue.length : 0 }
}
function restore(id: string) {
  const job = findJob(id)
  resetFailures(job)
  job.summary = '会话已恢复，可以重新执行'
  job.next_run_at = nextRun(job)
  job.slot_tag = job.engine
  status(job, job.enabled ? 'idle' : 'disabled')
  emit('job_updated', {})
}
const scans = new Map<string, { id: string; created: number; scanned?: number }>()
export function simulateScan(id: string) {
  const scan = scans.get(id)
  if (scan) scan.scanned = Date.now()
}
function selectProxy(id: string) {
  proxies.forEach((p) => {
    p.is_default = p.id === id
  })
}
async function validateFile(filename: string, content: string) {
  if (!/\.(py|json)$/.test(filename)) return
  const language = filename.endsWith('.py')
    ? (await import('@codemirror/lang-python')).pythonLanguage
    : (await import('@codemirror/lang-json')).jsonLanguage
  let invalid = 0
  language.parser.parse(content).iterate({
    enter(node) {
      if (node.type.isError && !invalid) invalid = content.slice(0, node.from).split('\n').length
    },
  })
  if (invalid) throw new ApiError('语法错误，请检查表达式或缩进', 422, invalid)
  if (filename === 'plugin.py' && !/^META\s*=/m.test(content)) throw new ApiError('缺少 META 定义', 422, 1)
  if (filename === 'plugin.py' && !/^def run\(/m.test(content)) throw new ApiError('缺少 run 入口', 422, 1)
}
let initialized = false
function initializeQueue() {
  if (initialized) return
  initialized = true
  execute(active!, history.get(active!.id)![0], true)
  launch(findJob('job-hhpt'))
}
const consumed = new Set<string>()
export const simulation: Client = {
  async status() {
    return { ...session, server_time: time() }
  },
  async login() {
    await wait(350)
    session.authenticated = true
  },
  async recovery(code) {
    if (!code.trim() || consumed.has(code)) throw new Error('登录码无效或已使用')
    consumed.add(code)
    session.authenticated = true
  },
  async validate(token) {
    return { valid: Boolean(token) && !consumed.has(token), expires_at: time(600000) }
  },
  async register(label, token) {
    if (token) consumed.add(token)
    passkeys.push({
      ...passkeys[0],
      id: uid(),
      label,
      created_at: time(),
      last_used_at: '刚刚',
      device: '本机',
    })
    session.authenticated = true
  },
  async logout() {
    session.authenticated = false
  },
  async passkeys() {
    return copy(passkeys)
  },
  async unbind(id) {
    if (passkeys.length === 1) throw new Error('需保留最后一把通行密钥')
    passkeys.splice(
      passkeys.findIndex((p) => p.id === id),
      1,
    )
  },
  async hint() {
    return 'docker exec -it orbit orbit admin passkey-link --ttl 600'
  },
  async overview() {
    initializeQueue()
    const count = (s: Status) => jobs.filter((j) => j.status === s).length
    return {
      ...session,
      version: '0.1.3',
      server_time: time(),
      host_memory: { used_mb: 1920, total_mb: 3890, orbit_mb: 64 },
      browser_queue: {
        max_concurrency: 1,
        active_job_id: active?.id ?? null,
        active_job_name: active?.name ?? null,
        active_started_at: active ? history.get(active.id)![0].started_at : null,
        active_engine: active?.engine ?? null,
        queued_jobs: queue.map(({ id, name }) => ({ id, name })),
      },
      summary: {
        total: jobs.length,
        enabled: jobs.filter((j) => j.enabled).length,
        ok: jobs.filter((j) => j.enabled && completed.has(j.id)).length,
        running: count('running'),
        need_action: count('need_action'),
        failed: count('failed'),
        disabled: count('disabled'),
      },
    }
  },
  async jobs() {
    initializeQueue()
    return copy(jobs)
  },
  async createJob({ secrets, ...draft }) {
    const p = findPlugin(draft.plugin_id)
    const j: Job = {
      ...draft,
      id: uid(),
      plugin_name: p.name,
      status: draft.enabled ? 'idle' : 'disabled',
      needs_browser: p.needs_browser,
      engine: p.default_engine,
      secret_keys: Object.keys(secrets),
      slot_tag: null,
      cooldown_reason: null,
      consecutive_failures: 0,
      last_run_at: null,
      next_run_at: null,
      last_duration_sec: null,
      summary: '尚未执行',
      streak_7d: seed.jobs[0].streak_7d.map(({ date }) => ({ date, status: 'idle' })),
      latest_run_id: null,
      latest_screenshot_url: null,
      interactive_auth: p.interactive_auth,
    }
    j.next_run_at = nextRun(j)
    history.set(j.id, [])
    jobs.unshift(j)
  },
  async patchJob(id, { secrets, reset_failures, ...changes }) {
    const j = findJob(id)
    const toggled = changes.enabled !== undefined && changes.enabled !== j.enabled
    const raisedLimit = reachedLimit(j) && changes.max_retries !== undefined &&
      changes.max_retries > Math.max(j.max_retries, j.consecutive_failures)
    const keys = Object.keys(secrets ?? {})
    Object.assign(j, changes)
    if (keys.length) j.secret_keys = [...new Set([...j.secret_keys, ...keys])]
    if (toggled) j.status = j.enabled ? 'idle' : 'disabled'
    if (reset_failures || keys.length || (toggled && j.enabled) || raisedLimit) {
      if (j.cooldown_reason || ['need_action', 'failed', 'timeout'].includes(j.status))
        j.status = j.enabled ? 'idle' : 'disabled'
      resetFailures(j)
    }
    j.next_run_at = nextRun(j)
  },
  async removeJob(id) {
    const j = findJob(id)
    if (active === j || queue.includes(j)) throw new Error('请等待任务结束后再删除')
    jobs.splice(jobs.indexOf(j), 1)
    history.delete(id)
  },
  async run(id) {
    return launch(findJob(id))
  },
  async history(id) {
    return copy(history.get(id)!.slice(0, 20))
  },
  async record(id) {
    return copy([...history.values()].flat().find((r) => r.id === id)!)
  },
  async qrStart(id, app) {
    const session_id = uid()
    scans.set(session_id, { id, created: Date.now() })
    return {
      app,
      session_id,
      qr_image_data_url: 'data:image/svg+xml,' + encodeURIComponent(seed.qr),
      expires_in_sec: 120,
    }
  },
  async qrStatus(id, key): Promise<QRStatus> {
    const scan = scans.get(key)
    if (!scan || scan.id !== id || Date.now() - scan.created > 120000) return { status: 'expired' }
    if (!scan.scanned) return { status: 'waiting' }
    if (Date.now() - scan.scanned < 1800) return { status: 'scanned' }
    restore(id)
    scans.delete(key)
    return { status: 'confirmed' }
  },
  async rescueCode(id, code) {
    if (!/^\d{6}$/.test(code)) throw new Error('请输入 6 位数字')
    restore(id)
  },
  async rescueCookie(id, cookie) {
    if (!/^[^;=\s]+=[^;]+/.test(cookie)) throw new Error('请检查 Cookie 格式')
    restore(id)
  },
  async plugins() {
    return copy(
      plugins.map((p) => ({
        ...p,
        files: Object.keys(p.files),
        job_count: jobs.filter((j) => j.plugin_id === p.id).length,
      })),
    )
  },
  async files(id) {
    return { files: copy(findPlugin(id).files) }
  },
  async createPlugin(draft) {
    if (findPlugin(draft.id)) throw new Error('插件标识已存在')
    const source =
      'from orbit_sdk import TaskResult\n\nMETA = ' +
      JSON.stringify(draft, null, 4) +
      '\n\ndef run(ctx):\n    return TaskResult.ok("执行完成")\n'
    plugins.push({
      ...draft,
      version: '1.0.0',
      updated_at: time(),
      job_count: 0,
      needs_browser: draft.default_engine !== 'http',
      config_schema: [],
      interactive_auth: [],
      extra_deps: [],
      files: { 'plugin.py': source },
    })
  },
  async saveFile(id, filename, content) {
    await validateFile(filename, content)
    const p = findPlugin(id)
    if (filename === 'config_schema.json') {
      const schema = JSON.parse(content)
      const fields = Array.isArray(schema) ? schema : schema?.fields
      if (!Array.isArray(fields) || fields.some((f) => !f?.key || !f.type))
        throw new ApiError('请提供有效的字段列表', 422, 1)
      p.config_schema = fields
    }
    p.files[filename] = content
    p.version = p.version.replace(/\d+$/, (n) => String(Number(n) + 1))
    p.updated_at = time()
    emit('plugin_reloaded', {})
  },
  async createFile(id, filename, content) {
    const p = findPlugin(id)
    if (filename in p.files) throw new Error('文件已存在')
    p.files[filename] = content
  },
  async trial(id) {
    await wait(400)
    const p = findPlugin(id)
    return {
      ok: true,
      duration_sec: 0.4,
      output: '[INFO] ' + p.id + ' v' + p.version + '\n[OK] META 校验通过\n[OK] 试运行完成（本地模拟）',
    }
  },
  async removePlugin(id) {
    if (jobs.some((j) => j.plugin_id === id)) throw new Error('请先移除该插件的关联实例')
    plugins.splice(plugins.indexOf(findPlugin(id)), 1)
  },
  async proxies() {
    return copy(proxies)
  },
  async createProxy(draft) {
    const id = uid()
    proxies.push({
      ...draft,
      id,
      protocol: new URL(draft.url).protocol.slice(0, -1),
      builtin: false,
      status: 'unknown',
      last_latency_ms: null,
      last_exit_ip: null,
      last_location: null,
      last_checked_at: null,
    })
    if (draft.is_default) selectProxy(id)
  },
  async patchProxy(id, changes) {
    const p = findProxy(id)
    Object.assign(p, changes)
    if (changes.url) p.protocol = new URL(changes.url).protocol.slice(0, -1)
    if (changes.is_default) selectProxy(id)
    if (!proxies.some((p) => p.is_default)) selectProxy('direct')
  },
  async removeProxy(id) {
    if (findProxy(id).builtin) throw new Error('不能删除内置出口')
    proxies.splice(proxies.indexOf(findProxy(id)), 1)
    selectProxy(defaultId())
    jobs
      .filter((j) => j.proxy_id === id)
      .forEach((j) => {
        j.proxy_id = defaultId()
      })
  },
  async testProxy(id) {
    await wait(450)
    const p = findProxy(id)
    p.last_latency_ms = 15 + Math.round(Math.random() * 120)
    p.last_checked_at = time()
    p.last_exit_ip ??= '192.0.2.18'
    p.last_location ??= '新加坡'
    p.status = 'ok'
    return copy(p)
  },
  async notifications() {
    return copy(notifications)
  },
  async saveNotifications({ telegram: { bot_token, ...telegram }, ...settings }) {
    Object.assign(notifications, settings)
    Object.assign(notifications.telegram, telegram)
    if (bot_token) notifications.telegram.bot_masked = '••••••••'
  },
  async testNotification(channel) {
    await wait(350)
    return {
      ok: true,
      message:
        { telegram: 'Telegram', webhook: 'Webhook', digest: '每日晨报' }[channel] + ' 测试成功（本地模拟）',
    }
  },
  subscribe(listener, connection) {
    emit = listener
    connection(true)
    return () => {
      emit = () => {}
    }
  },
}
