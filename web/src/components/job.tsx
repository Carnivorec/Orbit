import {
  Activity,
  BookOpen,
  Cloud,
  Gift,
  Globe2,
  MessagesSquare,
  Puzzle,
  ScanLine,
  Zap,
  ShieldPlus,
  Play,
} from 'lucide-react'
import { api } from '../api/client'
import type { Job, Status } from '../api/types'
import { IconButton, notify, refresh, Switch, useAction } from './ui'

export const states = {
  ok: '已成功',
  running: '执行中',
  queued: '排队中',
  need_action: '需介入',
  failed: '已失败',
  disabled: '已停用',
  idle: '待执行',
  none: '无记录',
  partial: '部分成功',
  timeout: '超时',
}
export const policies = {
  on_fail: '仅失败或需介入',
  on_success: '仅成功',
  always: '成功与失败都推',
  silent: '静默',
}
const glyphs: Record<string, typeof Gift> = {
  '115_anniversary': Gift,
  nodeseek: MessagesSquare,
  dian115: Cloud,
  hhpt: ScanLine,
  nexusphp_pt: Activity,
  ehentai: BookOpen,
  tieba: MessagesSquare,
}
export function Identity({ job }: { job: Job }) {
  const Icon = glyphs[job.plugin_id] || Puzzle
  return (
    <>
      <span className={'tile p-' + job.plugin_id}>
        <Icon />
      </span>
      <span>
        {job.name}
        <small>{job.plugin_id}</small>
      </span>
    </>
  )
}
export function Badge({ status }: { status: Status }) {
  return (
    <span className={'badge ' + status}>
      <i />
      {states[status] || status}
    </span>
  )
}
export function Engine({ job }: { job: Job }) {
  return (
    <span className="engine" title={job.engine}>
      {job.needs_browser ? <Globe2 /> : <Zap />}
      {job.needs_browser ? '浏览器' : 'HTTP'}
    </span>
  )
}
export function next(job: Job) {
  if (!job.enabled) return '已停用'
  if (job.cooldown_reason) return '暂停调度'
  const formatted = job.next_run_at?.replace(/^\d{4}-(\d\d)-(\d\d)[T ](\d\d:\d\d).*/, '$1/$2 $3') || '暂无计划'
  return job.retry_at ? formatted + ' · 重试' : formatted
}
export const updateJobs = () => refresh('jobs', 'overview', 'history', 'record')
export async function runJob(id: string) {
  const result = await api.run(id)
  await updateJobs()
  notify(result.queued ? '已进入队列，排在第 ' + result.position + ' 位' : '已开始执行')
}
export function Controls({ job, rescue }: { job: Job; rescue: () => void }) {
  const { act, busy } = useAction()
  const occupied = busy || job.status === 'queued' || job.status === 'running'
  const blocked = !!job.cooldown_reason
  return (
    <div className="controls">
      <Switch
        label={(job.enabled ? '停用' : '启用') + job.name}
        checked={job.enabled}
        disabled={occupied}
        onChange={(enabled) =>
          act(async () => {
            await api.patchJob(job.id, { enabled })
            await updateJobs()
          })
        }
      />
      <IconButton
        className="play"
        label={'立即执行 · ' + job.name}
        disabled={occupied || !job.enabled || blocked}
        onClick={() => act(() => runJob(job.id))}
      >
        <Play />
      </IconButton>
      <IconButton
        className={job.status === 'need_action' ? 'urgent' : ''}
        label={'会话急救 · ' + job.name}
        disabled={occupied || !job.interactive_auth.length}
        onClick={rescue}
      >
        <ShieldPlus />
      </IconButton>
    </div>
  )
}
