import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, CopyPlus, Image, Save, Terminal, Trash2 } from 'lucide-react'
import { api } from '../api/client'
import type { Config, Field, Job, Plugin, Policy, ProxyProfile } from '../api/types'
import { Confirm, Loading, Modal, refresh, Screenshot, useAction } from '../components/ui'
import { Badge, Controls, policies, updateJobs } from '../components/job'
import { ScheduleField } from '../components/ScheduleField'
import Rescue from './Rescue'

const secret = (field: Field) => field.type === 'secret' || field.secret
const optionValue = (o: NonNullable<Field['options']>[number]) => (typeof o === 'string' ? o : o.value)
const optionLabel = (o: NonNullable<Field['options']>[number]) => (typeof o === 'string' ? o : o.label)

function initialConfigValues(fields: Field[], job?: Job): Config {
  const out: Config = { ...(job?.config || {}) }
  for (const f of fields) {
    if (secret(f) || f.key in out) continue
    if (f.default !== undefined) out[f.key] = f.default
    else if (f.type === 'select' && f.options?.length) out[f.key] = optionValue(f.options[0])
    else if (f.type === 'boolean') out[f.key] = false
    else out[f.key] = ''
  }
  return out
}

function matchesWhen(field: Field, values: Config): boolean {
  if (!field.when) return true
  return Object.entries(field.when).every(([k, expected]) => {
    const cur = values[k]
    if (Array.isArray(expected)) return expected.includes(String(cur ?? ''))
    if (typeof expected === 'boolean') return Boolean(cur) === expected
    return String(cur ?? '') === expected
  })
}

function PluginField({
  field: f,
  job,
  value,
  onValue,
}: {
  field: Field
  job?: Job
  value: Config[string] | undefined
  onValue: (key: string, val: Config[string]) => void
}) {
  const saved = job?.secret_keys.includes(f.key)
  const props = { name: 'param-' + f.key, required: !!f.required && !saved }
  if (f.type === 'boolean')
    return (
      <label className="check">
        <input
          type="checkbox"
          {...props}
          checked={!!value}
          onChange={(e) => onValue(f.key, e.target.checked)}
        />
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
          value={String(value ?? (f.options?.[0] ? optionValue(f.options[0]) : ''))}
          onChange={(e) => onValue(f.key, e.target.value)}
        >
          {f.options?.map((o) => {
            const val = optionValue(o)
            return (
              <option key={val} value={val}>
                {optionLabel(o)}
              </option>
            )
          })}
        </select>
      ) : (
        <input
          {...props}
          type={f.type}
          value={String(value ?? '')}
          placeholder={f.placeholder}
          onChange={(e) => onValue(f.key, f.type === 'number' && e.target.value !== '' ? Number(e.target.value) : e.target.value)}
        />
      )}
    </label>
  )
}

interface FieldGroup {
  name: string
  collapsible: boolean
  items: { field: Field; index: number }[]
}

function groupFields(fields: Field[]): FieldGroup[] {
  const groups: FieldGroup[] = []
  fields.forEach((field, index) => {
    const name = field.group || ''
    const collapsible = !!field.collapsible
    const last = groups.at(-1)
    if (last && last.name === name && last.collapsible === collapsible) {
      last.items.push({ field, index })
    } else {
      groups.push({ name, collapsible, items: [{ field, index }] })
    }
  })
  return groups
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
                <span>
                  {r.trigger === 'manual'
                    ? '手动'
                    : r.trigger === 'cron'
                      ? '定时'
                      : r.trigger === 'retry'
                        ? '重试'
                        : r.trigger}
                </span>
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
  const fields = useMemo(() => {
    const schema = plugin?.config_schema || []
    return Array.isArray(schema) ? schema : schema.fields
  }, [plugin])
  const [values, setValues] = useState<Config>(() => initialConfigValues(fields, job))
  useEffect(() => {
    setValues(initialConfigValues(fields, job))
  }, [pluginId, fields, job])
  const visibleFields = useMemo(() => fields.filter((f) => matchesWhen(f, values)), [fields, values])
  const groupedFields = useMemo(() => groupFields(visibleFields), [visibleFields])
  const setFieldValue = (key: string, val: Config[string]) => setValues((prev) => ({ ...prev, [key]: val }))

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const formElement = e.currentTarget
    const form = new FormData(formElement)
    const text = (key: string) => String(form.get(key) ?? '').trim()
    const config: Config = { ...job?.config }
    const secrets: Record<string, string> = {}
    for (const field of visibleFields) {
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
      max_retries: Number(text('max_retries')),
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
          visibleFields.filter(secret).forEach((f) => {
            const el = formElement.elements.namedItem('param-' + f.key)
            if (el instanceof HTMLInputElement) el.value = ''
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
          <div className="row">
            <Badge status={job.status} />
            {job.consecutive_failures > 0 && (
              <strong className="failed">
                失败 {job.consecutive_failures}/{job.max_retries}
                {job.retry_at ? ' · 待重试' : ''}
              </strong>
            )}
          </div>
          <span className="detail-meta">
            {job.engine} · {job.last_run_at || '尚未执行'}
          </span>
          <div className="row detail-actions">
            {job.cooldown_reason && (
              <button
                type="button"
                disabled={busy}
                title={job.cooldown_reason}
                onClick={() =>
                  act(async () => {
                    await api.patchJob(job.id, { reset_failures: true })
                    await updateJobs()
                  }, job.enabled ? '已恢复调度并重置失败计数' : '已重置失败计数，实例仍停用')
                }
              >
                恢复调度
              </button>
            )}
            <Controls job={job} rescue={() => setOverlay('rescue')} />
          </div>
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
                重试上限（次）
                <input
                  type="number"
                  name="max_retries"
                  min={1}
                  max={99}
                  required
                  defaultValue={job?.max_retries ?? 5}
                />
              </label>
            </div>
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
            {visibleFields.length > 0 && <h3>{plugin?.name} · 参数与密钥</h3>}
            {groupedFields.map((grp, gIdx) => {
              const renderItems = grp.items.map(({ field: f, index }) => (
                <PluginField
                  field={f}
                  key={`${pluginId}-${f.key}-${index}`}
                  job={job}
                  value={values[f.key]}
                  onValue={setFieldValue}
                />
              ))
              if (!grp.name) return <div className="param-plain" key={`g-${gIdx}`}>{renderItems}</div>
              if (grp.collapsible) {
                const hasAnySaved = grp.items.some(({ field: f }) =>
                  secret(f)
                    ? job?.secret_keys.includes(f.key)
                    : Boolean(String(job?.config[f.key] ?? '').trim()),
                )
                return (
                  <details className="param-fold" key={`fold-${grp.name}-${gIdx}`} open={hasAnySaved}>
                    <summary>
                      <ChevronRight />
                      <span>{grp.name}</span>
                    </summary>
                    <div className="param-fold-body">{renderItems}</div>
                  </details>
                )
              }
              return (
                <fieldset className="param-group" key={`grp-${grp.name}-${gIdx}`}>
                  <legend className="visually-hidden">{grp.name}</legend>
                  <div className="param-group-head" aria-hidden="true">
                    {grp.name}
                  </div>
                  <div className="param-group-body">{renderItems}</div>
                </fieldset>
              )
            })}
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
