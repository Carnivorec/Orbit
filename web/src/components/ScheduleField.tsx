import { useEffect, useId, useRef, useState } from 'react'
import { CalendarClock, Code2 } from 'lucide-react'
import {
  buildCron,
  describeModel,
  parseCron,
  parseTimeString,
  timeString,
  WEEKDAYS,
  type ScheduleModel,
  type Weekday,
} from '../utils/cron'

const FREQUENCIES: { id: ScheduleModel['kind']; label: string }[] = [
  { id: 'daily', label: '每天' },
  { id: 'weekly', label: '每周' },
  { id: 'monthly', label: '每月' },
  { id: 'interval', label: '每隔' },
]

const DEFAULT_MODEL: ScheduleModel = { kind: 'daily', hour: 8, minute: 0 }

function switchKind(prev: ScheduleModel, kind: ScheduleModel['kind']): ScheduleModel {
  const hour = 'hour' in prev ? prev.hour : 8
  const minute = prev.minute
  if (kind === 'daily') return { kind: 'daily', hour, minute }
  if (kind === 'weekly')
    return { kind: 'weekly', days: prev.kind === 'weekly' ? prev.days : ['mon', 'tue', 'wed', 'thu', 'fri'], hour, minute }
  if (kind === 'monthly') return { kind: 'monthly', day: prev.kind === 'monthly' ? prev.day : 1, hour, minute }
  return { kind: 'interval', unit: 'hour', step: 4, minute }
}

interface Props {
  name?: string
  legend?: string
  defaultValue?: string
}

export function ScheduleField({ name = 'cron', legend = '执行计划', defaultValue = '0 8 * * *' }: Props) {
  const initialCron = (defaultValue || '0 8 * * *').trim()
  const initialParsed = parseCron(initialCron)
  const [cron, setCron] = useState(initialCron)
  const [mode, setMode] = useState<'visual' | 'cron'>(initialParsed.model ? 'visual' : 'cron')
  const [draftModel, setDraftModel] = useState<ScheduleModel>(initialParsed.model || DEFAULT_MODEL)
  const [touched, setTouched] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const baseId = useId()

  const parsed = parseCron(cron)
  const model = parsed.model || draftModel
  const customOnly = parsed.valid && parsed.model === null
  const showError = mode === 'cron' && touched && !parsed.valid

  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.setCustomValidity(parsed.valid ? '' : parsed.error || '执行计划格式无效')
  }, [parsed.valid, parsed.error, mode])

  function applyModel(next: ScheduleModel) {
    setDraftModel(next)
    setCron(buildCron(next))
    setTouched(false)
  }

  function toggleWeekday(day: Weekday) {
    const current = model.kind === 'weekly' ? model.days : (['mon'] as Weekday[])
    const has = current.includes(day)
    if (has && current.length === 1) return
    const days = has ? current.filter((d) => d !== day) : [...current, day]
    applyModel({
      kind: 'weekly',
      days,
      hour: 'hour' in model ? model.hour : 8,
      minute: model.minute,
    })
  }

  function updateTime(value: string) {
    const t = parseTimeString(value)
    if (!t) return
    if (model.kind === 'daily') applyModel({ kind: 'daily', ...t })
    else if (model.kind === 'weekly') applyModel({ kind: 'weekly', days: model.days, ...t })
    else if (model.kind === 'monthly') applyModel({ kind: 'monthly', day: model.day, ...t })
  }

  const cronInputId = `${baseId}-cron`
  const hintId = `${baseId}-hint`
  const errId = `${baseId}-err`
  const timeId = `${baseId}-time`
  const dayId = `${baseId}-day`
  const stepId = `${baseId}-step`
  const unitId = `${baseId}-unit`
  const minId = `${baseId}-min`

  return (
    <fieldset className="schedule-field">
      <legend className="visually-hidden">{legend}</legend>
      <div className="schedule-head">
        <span className="schedule-title" aria-hidden="true">
          {legend}
        </span>
        <div className="schedule-tabs" role="group" aria-label="定时设置方式">
          <button
            type="button"
            aria-pressed={mode === 'visual'}
            onClick={() => {
              if (parsed.model) setDraftModel(parsed.model)
              setMode('visual')
            }}
          >
            <CalendarClock />
            快捷设置
          </button>
          <button type="button" aria-pressed={mode === 'cron'} onClick={() => setMode('cron')}>
            <Code2 />
            Cron
          </button>
        </div>
      </div>

      {mode === 'visual' ? (
        <div className="schedule-body">
          <input type="hidden" name={name} value={cron} />
          <div className="freq-group" role="radiogroup" aria-label="执行周期">
            {FREQUENCIES.map((f) => (
              <label key={f.id}>
                <input
                  type="radio"
                  name={`${baseId}-freq`}
                  value={f.id}
                  checked={model.kind === f.id}
                  onChange={() => applyModel(switchKind(model, f.id))}
                />
                <span>{f.label}</span>
              </label>
            ))}
          </div>

          {model.kind === 'weekly' && (
            <div className="weekday-row" role="group" aria-label="选择星期">
              {WEEKDAYS.map((w) => {
                const active = model.days.includes(w.id)
                return (
                  <label key={w.id} className="day-pill">
                    <input
                      type="checkbox"
                      className="visually-hidden"
                      checked={active}
                      aria-label={w.label}
                      onChange={() => toggleWeekday(w.id)}
                    />
                    <span>{w.short}</span>
                  </label>
                )
              })}
            </div>
          )}

          {model.kind === 'monthly' && (
            <div className="schedule-inline">
              <label htmlFor={dayId}>
                每月日期
                <select
                  id={dayId}
                  value={model.day}
                  onChange={(e) => applyModel({ ...model, day: Number(e.target.value) })}
                >
                  {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                    <option key={d} value={d}>
                      每月 {d} 日
                    </option>
                  ))}
                </select>
              </label>
              <label htmlFor={timeId}>
                执行时间
                <input
                  id={timeId}
                  type="time"
                  value={timeString(model.hour, model.minute)}
                  onChange={(e) => updateTime(e.target.value)}
                />
              </label>
            </div>
          )}

          {(model.kind === 'daily' || model.kind === 'weekly') && (
            <div className="schedule-inline single">
              <label htmlFor={timeId}>
                执行时间
                <input
                  id={timeId}
                  type="time"
                  value={timeString(model.hour, model.minute)}
                  onChange={(e) => updateTime(e.target.value)}
                />
              </label>
            </div>
          )}

          {model.kind === 'interval' && (
            <div className={'schedule-inline ' + (model.unit === 'hour' ? 'triple' : '')}>
              <label htmlFor={stepId}>
                间隔
                <input
                  id={stepId}
                  type="number"
                  min={1}
                  max={model.unit === 'hour' ? 12 : 59}
                  value={model.step}
                  onChange={(e) => {
                    const n = Number(e.target.value)
                    if (Number.isFinite(n) && n >= 1)
                      applyModel({ ...model, step: Math.min(model.unit === 'hour' ? 12 : 59, Math.floor(n)) })
                  }}
                />
              </label>
              <label htmlFor={unitId}>
                单位
                <select
                  id={unitId}
                  value={model.unit}
                  onChange={(e) => {
                    const unit = e.target.value as 'hour' | 'minute'
                    applyModel({
                      kind: 'interval',
                      unit,
                      step: unit === 'hour' ? Math.min(12, model.step) : Math.max(5, Math.min(59, model.step * 10)),
                      minute: model.minute,
                    })
                  }}
                >
                  <option value="hour">小时</option>
                  <option value="minute">分钟</option>
                </select>
              </label>
              {model.unit === 'hour' && (
                <label htmlFor={minId}>
                  触发分钟
                  <input
                    id={minId}
                    type="number"
                    min={0}
                    max={59}
                    value={model.minute}
                    onChange={(e) => {
                      const n = Number(e.target.value)
                      if (Number.isFinite(n) && n >= 0) applyModel({ ...model, minute: Math.min(59, Math.floor(n)) })
                    }}
                  />
                </label>
              )}
            </div>
          )}

          <div className="schedule-foot">
            <span className="schedule-summary">
              {customOnly ? `当前保留高级表达式 · ${parsed.summary}` : `${describeModel(model)} 执行`}
            </span>
            <button
              type="button"
              className="cron-chip mono"
              title="点击直接编辑 Cron 表达式"
              onClick={() => setMode('cron')}
            >
              {cron}
            </button>
          </div>
        </div>
      ) : (
        <div className="schedule-body">
          <label htmlFor={cronInputId} className="visually-hidden">
            Cron 表达式
          </label>
          <span id={hintId} className="schedule-hint">
            5 段格式：分(0-59)　时(0-23)　日(1-31)　月(1-12)　周(mon-sun)
          </span>
          <input
            ref={inputRef}
            id={cronInputId}
            className="mono"
            name={name}
            type="text"
            required
            value={cron}
            placeholder="15 8 * * *"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-invalid={showError ? 'true' : 'false'}
            aria-describedby={showError ? `${hintId} ${errId}` : hintId}
            onChange={(e) => {
              setCron(e.target.value)
            }}
            onBlur={() => setTouched(true)}
            onInvalid={() => setTouched(true)}
          />
          {showError ? (
            <p id={errId} className="schedule-err" role="alert">
              错误：{parsed.error}
            </p>
          ) : (
            <div className="schedule-foot">
              <span className="schedule-summary">
                {parsed.valid ? `${parsed.summary} 执行` : '输入完整 5 段表达式后自动解析'}
              </span>
              {parsed.valid && parsed.model && (
                <button type="button" className="cron-chip" onClick={() => setMode('visual')}>
                  切回快捷设置
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </fieldset>
  )
}
