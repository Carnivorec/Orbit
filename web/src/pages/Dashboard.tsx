import { useState, useSyncExternalStore } from 'react'
import {
  AlarmClock,
  BellDot,
  CheckCheck,
  ChevronRight,
  CircleAlert,
  LayoutGrid,
  List,
  Plus,
  Search,
} from 'lucide-react'
import type { Job, Overview, Status } from '../api/types'
import { Badge, Controls, Engine, Identity, next, policies, states } from '../components/job'
import { change, Loading, Screenshot, useData } from '../components/ui'
import Valley from '../components/Valley'
import { formatScheduleLabel } from '../utils/cron'
import { JobDialog } from './JobDialog'
import Rescue from './Rescue'

function issueLabel(job: Job) {
  const qr = job.status === 'need_action' && job.interactive_auth.includes('qr')
  if (job.cooldown_reason) {
    if (qr) return '已暂停 · 扫码恢复'
    if (job.status === 'timeout') return '已暂停 · 执行超时'
    if (job.status === 'failed') return '已暂停 · 执行失败'
    return '已暂停 · 需介入'
  }
  if (job.status === 'need_action') return qr ? '需介入 · 扫码恢复' : '需人工介入'
  if (job.retry_at) {
    return '待自动重试' + (job.latest_screenshot_url ? ' · 查看截图' : ' · 查看日志')
  }
  return (job.status === 'timeout' ? '执行超时' : '执行失败') +
    (job.latest_screenshot_url ? ' · 查看截图' : ' · 查看日志')
}

function Report({
  overview,
  issues,
  open,
}: {
  overview: Overview
  issues: Job[]
  open: (job: Job) => void
}) {
  const { summary, browser_queue: q } = overview
  const date = new Date(overview.server_time.slice(0, 10) + 'T12:00:00')
  const active = !!q.active_job_id
  return (
    <div className="report">
      <section className="panel cover">
        <Valley />
        <div className="cover-copy">
          <div className="date">
            {date.getMonth() + 1} 月 {date.getDate()} 日　星期{'日一二三四五六'[date.getDay()]}
          </div>
          <h1>今日晨报</h1>
          <div className="score">
            <strong>{summary.ok}</strong>
            <span>/</span>
            {summary.enabled}
            <small>已完成</small>
          </div>
          {issues.length ? (
            <p>
              还有 <b>{issues.length}</b> 项任务需要处理
            </p>
          ) : (
            <p>{summary.ok === summary.enabled ? '今天的任务都已完成' : '暂无异常任务'}</p>
          )}
        </div>
      </section>
      <section className="panel issues">
        <h2>
          <span>
            <BellDot />
          </span>
          待处理 <b>{issues.length}</b>
        </h2>
        <div className="issue-list">
          {issues.map((j) => {
            const failed = j.status === 'failed' || j.status === 'timeout'
            return (
              <button key={j.id} onClick={() => open(j)}>
                <span>
                  {j.name}
                  <small className={failed ? 'failed' : 'need_action'}>
                    {issueLabel(j)}
                  </small>
                </span>
                <ChevronRight />
              </button>
            )
          })}
          {!issues.length && (
            <div className="empty">
              <CheckCheck />
              暂无待处理事项
            </div>
          )}
        </div>
      </section>
      <section className="panel slot">
        <h2>浏览器互斥槽</h2>
        <div className={'dial ' + (active ? 'active' : '')}>
          <svg viewBox="0 0 100 100" aria-hidden="true">
            {Array.from({ length: 36 }, (_, i) => (
              <line
                key={i}
                x1="50"
                y1="3"
                x2="50"
                y2="12"
                transform={'rotate(' + i * 10 + ' 50 50)'}
                stroke="currentColor"
                strokeWidth="4.6"
                strokeLinecap="round"
                opacity={active ? 0.34 + (0.66 * i) / 35 : 1}
              />
            ))}
          </svg>
          <div>
            <b>{Number(active)}</b> / {q.max_concurrency}
          </div>
        </div>
        <strong title={q.active_engine || ''}>{q.active_job_name || '当前空闲'}</strong>
        <small title={q.queued_jobs.map((j) => j.name).join(' → ')}>
          {q.queued_jobs.length
            ? q.queued_jobs.length + ' 个排队 · ' + q.queued_jobs[0].name
            : '暂无排队任务'}
        </small>
      </section>
    </div>
  )
}
function Week({ job }: { job: Job }) {
  const days = job.streak_7d
  return (
    <div className="week" aria-label="近七日记录">
      {days.map(({ date, status }) => (
        <i
          key={date}
          className={'cell ' + status}
          data-day={date.slice(-2)}
          role="img"
          aria-label={date + ' ' + states[status]}
          title={date + ' · ' + states[status]}
        />
      ))}
      <b>{Math.round((days.filter((d) => d.status === 'ok').length * 100) / 7)}%</b>
    </div>
  )
}
const shortPolicy = { on_fail: '仅失败或需介入', on_success: '仅成功', always: '每次通知', silent: '静默' }
type Popup =
  | { type: 'edit' | 'rescue'; id: string }
  | { type: 'create'; plugin?: string }
  | { type: 'shot'; url: string; name: string }
const mobile = matchMedia('(max-width:767px)')
function onResize(update: () => void) {
  mobile.addEventListener('change', update)
  return () => mobile.removeEventListener('change', update)
}
export default function Dashboard() {
  const compact = useSyncExternalStore(onResize, () => mobile.matches)
  const jobs = useData('jobs'),
    overview = useData('overview'),
    proxies = useData('proxies'),
    plugins = useData('plugins')
  const [popup, setPopup] = useState<Popup>()
  const [search, setSearch] = useState(''),
    [filter, setFilter] = useState(''),
    [channel, setChannel] = useState('')
  const [cards, setCards] = useState(false)
  if (!jobs.data || !overview.data || !proxies.data || !plugins.data)
    return <Loading error={jobs.error || overview.error || proxies.error || plugins.error} />
  const proxyName = (j: Job) => proxies.data?.find((p) => p.id === j.proxy_id)?.name || '直连'
  const queue = new Set(overview.data.browser_queue.queued_jobs.map((j) => j.id))
  const current: Job[] = jobs.data.map((j) => {
    const status = !j.enabled ? 'disabled' : queue.has(j.id) ? 'queued' : j.status
    if (!['queued', 'running', 'disabled'].includes(status)) return j
    return { ...j, status, streak_7d: j.streak_7d.map((d, i) => (i === 6 ? { ...d, status } : d)) }
  })
  const list = current.filter(
    (j) =>
      (!filter || j.status === filter) &&
      (!channel || channel === (j.needs_browser ? 'browser' : 'http')) &&
      [j.name, j.plugin_id, j.plugin_name, proxyName(j)]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  )
  const issues = current.filter(
    (j) => j.enabled && (j.cooldown_reason || ['need_action', 'failed', 'timeout'].includes(j.status)),
  )
  const days = jobs.data[0]?.streak_7d || []
  const selected = current.find((j) => popup && 'id' in popup && j.id === popup.id)
  const close = () => setPopup(undefined)
  const detail = (j: Job) => setPopup({ type: 'edit', id: j.id })
  const rescue = (j: Job) => setPopup({ type: 'rescue', id: j.id })
  return (
    <>
      <Report
        overview={overview.data}
        issues={issues}
        open={(j) => {
          if (j.status === 'need_action' && j.interactive_auth.includes('qr')) rescue(j)
          else if (!j.cooldown_reason && ['failed', 'timeout'].includes(j.status) && j.latest_screenshot_url)
            setPopup({ type: 'shot', url: j.latest_screenshot_url, name: j.name })
          else detail(j)
        }}
      />
      <section className="task-bar">
        <h2>
          任务实例 <b>{list.length}</b>
        </h2>
        <div className="filters">
          <label className="search">
            <Search />
            <input
              type="search"
              aria-label="搜索任务"
              value={search}
              placeholder="搜索任务或插件"
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <select aria-label="筛选状态" value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">全部状态</option>
            {Object.entries(states).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <select aria-label="筛选通道" value={channel} onChange={(e) => setChannel(e.target.value)}>
            <option value="">全部通道</option>
            <option value="browser">浏览器</option>
            <option value="http">HTTP</option>
          </select>
        </div>
        <button className="view" onClick={() => change(() => setCards(!cards))}>
          {cards ? (
            <>
              <List />
              矩阵视图
            </>
          ) : (
            <>
              <LayoutGrid />
              卡片视图
            </>
          )}
        </button>
        <button className="primary" onClick={() => setPopup({ type: 'create' })}>
          <Plus />
          新建实例
        </button>
      </section>
      {!list.length ? (
        <div className="empty panel">
          <CircleAlert />
          {jobs.data.length ? '没有匹配的任务，试试其他筛选条件' : '暂无任务，请先新建实例'}
        </div>
      ) : (
        <section className={cards || compact ? 'tasks cards' : 'tasks matrix panel'}>
          <div className="matrix-head task-row">
            <span>任务实例 / 插件</span>
            <span>状态 / 耗时</span>
            <div className="week">
              {days.map((d) => (
                <span key={d.date}>{d.date.slice(-2)}</span>
              ))}
              <b>连签率</b>
            </div>
            <span>通道</span>
            <span>执行计划 / 下次执行</span>
            <span>代理 / 通知</span>
            <span>操作</span>
          </div>
          {list.map((j) => (
            <article
              key={j.id}
              className="task-row"
              data-job={j.id}
              onClick={(e) => {
                if (!(e.target as Element).closest('button,.controls')) detail(j)
              }}
            >
              <button className="identity" title={j.summary} onClick={() => detail(j)}>
                <Identity job={j} />
              </button>
              <div className="status">
                <Badge status={j.status} />
                <small>{j.last_duration_sec == null ? '—' : j.last_duration_sec.toFixed(1) + ' s'}</small>
              </div>
              <Week job={j} />
              <Engine job={j} />
              <div className="schedule" title={'Cron: ' + j.cron}>
                <span className="plan">{formatScheduleLabel(j.cron)}</span>
                <small>
                  <AlarmClock />
                  {next(j)}
                </small>
              </div>
              <div className="route">
                {proxyName(j)}
                <small title={policies[j.notify_policy]}>{shortPolicy[j.notify_policy]}</small>
              </div>
              <Controls job={j} rescue={() => rescue(j)} />
              <p className="brief">{j.summary}</p>
            </article>
          ))}
          <footer>
            <span>
              {days[0]?.date.replaceAll('-', '.')} — {days.at(-1)?.date.slice(5).replace('-', '.')}
            </span>
            <div>
              {(['ok', 'running', 'queued', 'need_action', 'failed', 'disabled'] as Status[]).map((s) => (
                <span key={s}>
                  <i className={'cell ' + s} />
                  {states[s]}
                </span>
              ))}
            </div>
          </footer>
        </section>
      )}
      {popup?.type === 'shot' && <Screenshot url={popup.url} name={popup.name} close={close} />}
      {popup?.type === 'rescue' && selected && <Rescue job={selected} close={close} />}
      {(popup?.type === 'create' || (popup?.type === 'edit' && selected)) && (
        <JobDialog
          key={selected?.id || 'new'}
          job={selected}
          plugins={plugins.data}
          proxies={proxies.data}
          close={close}
          preset={popup.type === 'create' ? popup.plugin : undefined}
          clone={(plugin) => setPopup({ type: 'create', plugin })}
        />
      )}
    </>
  )
}
