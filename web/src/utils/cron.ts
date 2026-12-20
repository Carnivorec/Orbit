export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'

export const WEEKDAYS: { id: Weekday; short: string; label: string }[] = [
  { id: 'mon', short: '一', label: '周一' },
  { id: 'tue', short: '二', label: '周二' },
  { id: 'wed', short: '三', label: '周三' },
  { id: 'thu', short: '四', label: '周四' },
  { id: 'fri', short: '五', label: '周五' },
  { id: 'sat', short: '六', label: '周六' },
  { id: 'sun', short: '日', label: '周日' },
]

const WEEKDAY_ORDER: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const MONTH_NAMES = new Set(['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'])
const DOW_MAP: Record<string, Weekday> = {
  mon: 'mon',
  tue: 'tue',
  wed: 'wed',
  thu: 'thu',
  fri: 'fri',
  sat: 'sat',
  sun: 'sun',
  // APScheduler from_crontab uses Python weekday numbering: 0=mon .. 6=sun
  '0': 'mon',
  '1': 'tue',
  '2': 'wed',
  '3': 'thu',
  '4': 'fri',
  '5': 'sat',
  '6': 'sun',
}

export type ScheduleModel =
  | { kind: 'daily'; hour: number; minute: number }
  | { kind: 'weekly'; days: Weekday[]; hour: number; minute: number }
  | { kind: 'monthly'; day: number; hour: number; minute: number }
  | { kind: 'interval'; unit: 'hour' | 'minute'; step: number; minute: number }

export interface CronParsed {
  valid: boolean
  error?: string
  model: ScheduleModel | null
  summary: string
}

const pad2 = (n: number) => String(Math.max(0, Math.floor(n))).padStart(2, '0')
const int = (raw: string) => (/^\d+$/.test(raw) ? Number(raw) : null)

function validateAtom(token: string, min: number, max: number, names?: Set<string>): boolean {
  const low = token.toLowerCase()
  if (names?.has(low)) return true
  const n = int(low)
  return n !== null && n >= min && n <= max
}

function validateField(field: string, min: number, max: number, names?: Set<string>): boolean {
  if (!field) return false
  for (const part of field.split(',')) {
    if (!part) return false
    const [base, stepRaw, extra] = part.split('/')
    if (extra !== undefined) return false
    if (stepRaw !== undefined) {
      const step = int(stepRaw)
      if (step === null || step < 1) return false
    }
    if (base === '*') continue
    if (base.includes('-')) {
      const [a, b, rest] = base.split('-')
      if (rest !== undefined || !validateAtom(a, min, max, names) || !validateAtom(b, min, max, names)) return false
      continue
    }
    if (!validateAtom(base, min, max, names)) return false
  }
  return true
}

function parseWeekdays(dowField: string): Weekday[] | null {
  const found = new Set<Weekday>()
  for (const part of dowField.toLowerCase().split(',')) {
    if (!part || part.includes('/')) return null
    if (part.includes('-')) {
      const [aRaw, bRaw, extra] = part.split('-')
      if (extra !== undefined) return null
      const a = DOW_MAP[aRaw]
      const b = DOW_MAP[bRaw]
      if (!a || !b) return null
      const i1 = WEEKDAY_ORDER.indexOf(a)
      const i2 = WEEKDAY_ORDER.indexOf(b)
      if (i1 > i2) return null
      for (let i = i1; i <= i2; i++) found.add(WEEKDAY_ORDER[i])
    } else {
      const w = DOW_MAP[part]
      if (!w) return null
      found.add(w)
    }
  }
  if (!found.size) return null
  return WEEKDAY_ORDER.filter((d) => found.has(d))
}

function formatWeekdays(days: Weekday[]): string {
  const sorted = WEEKDAY_ORDER.filter((d) => days.includes(d))
  if (sorted.length === 7) return '每天'
  const key = sorted.join(',')
  if (key === 'mon,tue,wed,thu,fri') return '工作日'
  if (key === 'sat,sun') return '周末'
  const shorts = sorted.map((d) => WEEKDAYS.find((w) => w.id === d)!.short)
  return '每周' + shorts.join('、')
}

export function describeModel(model: ScheduleModel): string {
  if (model.kind === 'daily') return `每天 ${pad2(model.hour)}:${pad2(model.minute)}`
  if (model.kind === 'weekly') return `${formatWeekdays(model.days)} ${pad2(model.hour)}:${pad2(model.minute)}`
  if (model.kind === 'monthly') return `每月 ${model.day} 日 ${pad2(model.hour)}:${pad2(model.minute)}`
  if (model.unit === 'minute') return model.step === 1 ? '每分钟' : `每 ${model.step} 分钟`
  if (model.step === 1) return model.minute === 0 ? '每小时整点' : `每小时第 ${pad2(model.minute)} 分`
  return model.minute === 0 ? `每 ${model.step} 小时` : `每 ${model.step} 小时（第 ${pad2(model.minute)} 分）`
}

export function buildCron(model: ScheduleModel): string {
  if (model.kind === 'daily') return `${model.minute} ${model.hour} * * *`
  if (model.kind === 'weekly') {
    const sorted = WEEKDAY_ORDER.filter((d) => model.days.includes(d))
    if (!sorted.length || sorted.length === 7) return `${model.minute} ${model.hour} * * *`
    const dow = sorted.join(',') === 'mon,tue,wed,thu,fri' ? 'mon-fri' : sorted.join(',')
    return `${model.minute} ${model.hour} * * ${dow}`
  }
  if (model.kind === 'monthly') {
    const day = Math.min(31, Math.max(1, Math.floor(model.day)))
    return `${model.minute} ${model.hour} ${day} * *`
  }
  if (model.unit === 'minute') {
    const step = Math.min(59, Math.max(1, Math.floor(model.step)))
    return step === 1 ? '* * * * *' : `*/${step} * * * *`
  }
  const step = Math.min(12, Math.max(1, Math.floor(model.step)))
  const min = Math.min(59, Math.max(0, Math.floor(model.minute)))
  return step === 1 ? `${min} * * * *` : `${min} */${step} * * *`
}

export function parseCron(raw: string): CronParsed {
  const cleaned = raw.trim().replace(/\s+/g, ' ')
  const parts = cleaned ? cleaned.split(' ') : []
  if (parts.length !== 5) {
    return { valid: false, error: '需为 5 段 Cron 表达式（分 时 日 月 周），例如 15 8 * * *', model: null, summary: '' }
  }
  const [minF, hourF, domF, monF, dowF] = parts
  const dowNames = new Set(WEEKDAY_ORDER)
  if (
    !validateField(minF, 0, 59) ||
    !validateField(hourF, 0, 23) ||
    !validateField(domF, 1, 31) ||
    !validateField(monF, 1, 12, MONTH_NAMES) ||
    !validateField(dowF, 0, 6, dowNames)
  ) {
    return {
      valid: false,
      error: '字段超出范围或语法无效（分 0-59、时 0-23、日 1-31、月 1-12、周 mon-sun）',
      model: null,
      summary: '',
    }
  }

  const minVal = int(minF)
  const hourVal = int(hourF)
  const domVal = int(domF)

  // Every N minutes: * * * * * or */N * * * *
  if (hourF === '*' && domF === '*' && monF === '*' && dowF === '*') {
    if (minF === '*') {
      const model: ScheduleModel = { kind: 'interval', unit: 'minute', step: 1, minute: 0 }
      return { valid: true, model, summary: describeModel(model) }
    }
    const mStep = /^\*\/(\d+)$/.exec(minF)
    if (mStep) {
      const step = Number(mStep[1])
      if (step >= 1 && step <= 59) {
        const model: ScheduleModel = { kind: 'interval', unit: 'minute', step, minute: 0 }
        return { valid: true, model, summary: describeModel(model) }
      }
    }
    if (minVal !== null) {
      const model: ScheduleModel = { kind: 'interval', unit: 'hour', step: 1, minute: minVal }
      return { valid: true, model, summary: describeModel(model) }
    }
  }

  // Every N hours: M */N * * *
  if (minVal !== null && domF === '*' && monF === '*' && dowF === '*') {
    const hStep = /^\*\/(\d+)$/.exec(hourF)
    if (hStep) {
      const step = Number(hStep[1])
      if (step >= 1 && step <= 12) {
        const model: ScheduleModel = { kind: 'interval', unit: 'hour', step, minute: minVal }
        return { valid: true, model, summary: describeModel(model) }
      }
    }
  }

  // Daily: M H * * *
  if (minVal !== null && hourVal !== null && domF === '*' && monF === '*' && dowF === '*') {
    const model: ScheduleModel = { kind: 'daily', hour: hourVal, minute: minVal }
    return { valid: true, model, summary: describeModel(model) }
  }

  // Weekly: M H * * <days>
  if (minVal !== null && hourVal !== null && domF === '*' && monF === '*' && dowF !== '*') {
    const days = parseWeekdays(dowF)
    if (days) {
      const model: ScheduleModel =
        days.length === 7
          ? { kind: 'daily', hour: hourVal, minute: minVal }
          : { kind: 'weekly', days, hour: hourVal, minute: minVal }
      return { valid: true, model, summary: describeModel(model) }
    }
  }

  // Monthly: M H D * *
  if (minVal !== null && hourVal !== null && domVal !== null && monF === '*' && dowF === '*') {
    const model: ScheduleModel = { kind: 'monthly', day: domVal, hour: hourVal, minute: minVal }
    return { valid: true, model, summary: describeModel(model) }
  }

  // Multi-hour daily readable hint (e.g. 0 8,20 * * *)
  if (minVal !== null && domF === '*' && monF === '*' && dowF === '*' && /^\d+(,\d+)+$/.test(hourF)) {
    const times = hourF
      .split(',')
      .map((h) => `${pad2(Number(h))}:${pad2(minVal)}`)
      .join('、')
    return { valid: true, model: null, summary: `每天 ${times}` }
  }

  return { valid: true, model: null, summary: '自定义 Cron 计划' }
}

export function formatScheduleLabel(cron: string): string {
  const parsed = parseCron(cron)
  if (!parsed.valid) return cron
  return parsed.summary === '自定义 Cron 计划' ? cron : parsed.summary
}

export function timeString(hour: number, minute: number): string {
  return `${pad2(hour)}:${pad2(minute)}`
}

export function parseTimeString(value: string): { hour: number; minute: number } | null {
  const m = /^(\d{2}):(\d{2})$/.exec(value)
  if (!m) return null
  const hour = Number(m[1])
  const minute = Number(m[2])
  if (hour > 23 || minute > 59) return null
  return { hour, minute }
}
