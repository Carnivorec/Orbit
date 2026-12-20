import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CopyPlus, Image, Save, Terminal, Trash2 } from 'lucide-react'
import { api } from '../api/client'
import type { Config, Field, Job, Plugin, Policy, ProxyProfile } from '../api/types'
import { Confirm, Loading, Modal, refresh, Screenshot, useAction } from '../components/ui'
import { Badge, Controls, policies, updateJobs } from '../components/job'
import { ScheduleField } from '../components/ScheduleField'
import Rescue from './Rescue'

const secret = (field: Field) => field.type === 'secret' || field.secret
function PluginField({ field: f, job }: { field: Field; job?: Job }) {
  const saved = job?.secret_keys.includes(f.key)
  const props = { name: 'param-' + f.key, required: !!f.required && !saved }
  const initial = job?.config[f.key] ?? f.default
  if (f.type === 'boolean')
    return (
      <label className="check">
        <input type="checkbox" {...props} defaultChecked={!!initial} />
        {f.label}
      </label>
    )
  return (
    <label>
      {f.label}
      {props.required ? ' *' : ''}
      {secret(f) ? (
        <input
          {...props}
          type="password"
          autoComplete="new-password"
          placeholder={saved ? '已加密保存，留空保持不变' : '加密保存'}
        />
      ) : f.type === 'select' ? (
        <select
          {...props}
          defaultValue={String(
            initial ?? (typeof f.options?.[0] === 'string' ? f.options[0] : f.options?.[0]?.value) ?? '',
          )}
        >
          {f.options?.map((o) => {
            const val = typeof o === 'string' ? o : o.value
            const text = typeof o === 'string' ? o : o.label
            return (
              <option key={val} value={val}>
                {text}
              </option>
            )
          })}
        </select>
      ) : (
        <input {...props} type={f.type} defaultValue={String(initial ?? '')} placeholder={f.placeholder} />
      )}
    </label>
  )
}
function History({ job }: { job: Job }) {
  const runs = useQuery({ queryKey: ['history', job.id], queryFn: () => api.history(job.id) })
  const [selected, setSelected] = useState('')
  const [shot, setShot] = useState('')
  const id = selected || runs.data?.[0]?.id || ''
  const record = useQuery({ queryKey: ['record', id], enabled: !!id, queryFn: () => api.record(id) })
  const run = record.data
  // The server writes logs to the run record on completion. SSE may arrive before the drawer opens.
  const stream = useQuery<string[]>({ queryKey: ['stream', id], enabled: false, initialData: [] })
  const live = stream.data
  const logs =
    run?.status === 'running' && live.length
      ? [
          ...run.logs,
          ...live.slice(run.logs.includes(live[0]) ? run.logs.length - run.logs.indexOf(live[0]) : 0),
        ]
      : run?.logs || []
  const log = useRef<HTMLPreElement>(null)
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [id, logs.length])
  return (
    <section className="history">
      <h3>执行记录</h3>
      {!runs.data ? (
        <Loading error={runs.error} />
      ) : !runs.data.length ? (
        <div className="empty">暂无执行记录</div>
      ) : (
        <>
          <div className="runs">
            {runs.data.map((r, i) => (
              <button
                key={r.id}
                aria-pressed={r.id === id}
                onClick={() => setSelected(i === 0 ? '' : r.id)}
              >
                <Badge status={r.status} />
                <time>{r.started_at.replace('T', ' ').slice(5, 19)}</time>
                <span>{r.trigger === 'manual' ? '手动' : r.trigger === 'cron' ? '定时' : r.trigger}</span>
              </button>
            ))}
          </div>
          {!run ? (
            <Loading error={record.error} />
          ) : (
            <>
              <div className="row">
                <h3>
                  <Terminal />
                  {run.status === 'running' ? '实时日志' : '执行日志'}
                </h3>
                {run.screenshot_url && (
                  <button onClick={() => setShot(run.screenshot_url!)}>
                    <Image />
                    现场截图
                  </button>
                )}
              </div>
              <p>
                {run.summary}
                {run.duration_sec ? ' · ' + run.duration_sec + ' s' : ''}
              </p>
              <pre className="terminal" ref={log} role="log">
                {logs.join('\n') || '等待日志…'}
              </pre>
            </>
          )}
        </>
      )}
      {shot && <Screenshot name={job.name} url={shot} close={() => setShot('')} />}
    </section>
  )
}
interface Props {
  job?: Job
  plugins: Plugin[]
  proxies: ProxyProfile[]
  preset?: string
  clone: (id: string) => void
  close: () => void
}
export function JobDialog({ job, plugins, proxies, preset, clone, close }: Props) {
  const [pluginId, setPlugin] = useState(job?.plugin_id || preset || plugins[0]?.id)
  const [overlay, setOverlay] = useState<'delete' | 'rescue'>()
  const { busy, act } = useAction()
  const plugin = plugins.find((p) => p.id === pluginId)
  const schema = plugin?.config_schema || []
  const fields = Array.isArray(schema) ? schema : schema.fields
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const formElement = e.currentTarget
    const form = new FormData(formElement)
    const text = (key: string) => String(form.get(key) ?? '').trim()
    const config: Config = { ...job?.config }
    const secrets: Record<string, string> = {}
    for (const field of fields) {
      const key = 'param-' + field.key
      const value = String(form.get(key) ?? '')
      if (secret(field)) {
        if (value.trim()) secrets[field.key] = value
      } else if (field.type === 'boolean') config[field.key] = form.has(key)
      else if (field.type === 'number' && value) config[field.key] = Number(value)
      else config[field.key] = value
    }
    const draft = {
      name: text('name'),
      cron: text('cron'),
      random_delay_sec: Number(text('delay')),
      config,
      secrets,
      proxy_id: text('proxy'),
      notify_policy: text('policy') as Policy,
    }
    act(
      async () => {
        if (!draft.name || !draft.cron) throw new Error('请填写名称和执行计划')
        if (job) {
          await api.patchJob(job.id, draft)
          fields.filter(secret).forEach((f) => {
            ;(formElement.elements.namedItem('param-' + f.key) as HTMLInputElement).value = ''
          })
        } else await api.createJob({ ...draft, plugin_id: pluginId, enabled: form.has('enabled') })
        await Promise.all([updateJobs(), refresh('plugins')])
        if (!job) close()
      },
      job ? '实例配置已保存' : '实例已创建',
    )
  }
  return (
    <Modal title={job ? job.name : '新建实例'} kind={job ? 'drawer' : 'create-job'} close={close}>
      {job && (
        <div className="row detail-status">
          <Badge status={job.status} />
          <span>
            {job.engine} · {job.last_run_at || '尚未执行'}
          </span>
          <Controls job={job} rescue={() => setOverlay('rescue')} />
        </div>
      )}
      <div className={job ? 'detail-grid' : ''}>
        {job && <History job={job} />}
        {!plugins.length && !job ? (
          <p>请先在插件工作台创建插件。</p>
        ) : (
          <form onSubmit={submit} autoComplete="off">
            {job ? (
              <div className="row">
                <h3>实例配置</h3>
                <button type="button" onClick={() => clone(pluginId)}>
                  <CopyPlus />
                  同插件新建
                </button>
              </div>
            ) : (
              <label>
                插件模板
                <select value={pluginId} onChange={(e) => setPlugin(e.target.value)}>
                  {plugins.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              实例名称
              <input
                name="name"
                required
                maxLength={120}
                defaultValue={job?.name}
                placeholder="为这个账号起个名字"
              />
            </label>
            <ScheduleField
              key={'cron-' + pluginId + '-' + (job?.id || 'new')}
              defaultValue={job?.cron || plugin?.default_cron}
            />
            <div className="fields">
              <label>
                随机延迟上限（秒）
                <input
                  type="number"
                  name="delay"
                  min="0"
                  required
                  defaultValue={job?.random_delay_sec ?? 300}
                />
              </label>
              <label>
                出口代理
                <select
                  name="proxy"
                  defaultValue={job?.proxy_id || proxies.find((p) => p.is_default)?.id || 'direct'}
                >
                  {proxies.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <fieldset>
              <legend>通知策略</legend>
              <div className="policy">
                {Object.entries(policies).map(([value, label]) => (
                  <label key={value}>
                    <input
                      type="radio"
                      name="policy"
                      defaultChecked={(job?.notify_policy || 'on_fail') === value}
                      value={value}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            {fields.length > 0 && <h3>{plugin?.name} · 参数与密钥</h3>}
            {fields.map((f) => (
              <PluginField field={f} key={pluginId + '-' + f.key} job={job} />
            ))}
            {!job && (
              <label className="check">
                <input type="checkbox" name="enabled" defaultChecked />
                创建后启用
              </label>
            )}
            <div className="actions">
              {job && (
                <button className="text-danger" type="button" onClick={() => setOverlay('delete')}>
                  <Trash2 />
                  删除实例
                </button>
              )}
              <button className="primary" disabled={busy}>
                <Save />
                {job ? '保存配置' : '创建实例'}
              </button>
            </div>
          </form>
        )}
      </div>
      {job && overlay === 'rescue' && <Rescue job={job} close={() => setOverlay(undefined)} />}
      {job && overlay === 'delete' && (
        <Confirm
          title="删除实例"
          close={() => setOverlay(undefined)}
          confirm={async () => {
            await api.removeJob(job.id)
            close()
            await refresh('jobs', 'overview', 'plugins')
          }}
        >
          将永久删除「{job.name}」及关联的会话缓存，确定继续吗？
        </Confirm>
      )}
    </Modal>
  )
}
