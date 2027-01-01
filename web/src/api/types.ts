export type Status =
  | 'ok'
  | 'running'
  | 'queued'
  | 'need_action'
  | 'failed'
  | 'disabled'
  | 'idle'
  | 'none'
  | 'partial'
  | 'timeout'
export type Policy = 'on_fail' | 'on_success' | 'always' | 'silent'
export type Method = 'qr' | '2fa' | 'cookie'
export type Config = Record<string, string | number | boolean>
export type FieldOption = string | { value: string; label: string }
export type Field = {
  key: string
  label: string
  type: string
  required?: boolean
  secret?: boolean
  options?: FieldOption[]
  default?: Config[string]
  placeholder?: string
  when?: Record<string, string | string[] | boolean>
  group?: string
  collapsible?: boolean
}
export interface PluginDraft {
  id: string
  name: string
  description: string
  default_engine: string
  default_cron: string
}
export interface Plugin extends PluginDraft {
  version: string
  needs_browser: boolean
  interactive_auth: Method[]
  extra_deps: string[]
  config_schema: Field[] | { fields: Field[] }
  files: string[]
  updated_at: string
  job_count: number
}
export interface JobDraft {
  name: string
  plugin_id: string
  enabled: boolean
  cron: string
  random_delay_sec: number
  max_retries: number
  proxy_id: string
  notify_policy: Policy
  config: Config
  secrets: Record<string, string>
}
export interface Job extends Omit<JobDraft, 'secrets'> {
  id: string
  plugin_name: string
  status: Status
  needs_browser: boolean
  engine: string
  slot_tag: string | null
  cooldown_reason: string | null
  consecutive_failures: number
  secret_keys: string[]
  last_run_at: string | null
  next_run_at: string | null
  retry_at?: string | null
  last_duration_sec: number | null
  summary: string
  streak_7d: { date: string; status: Status }[]
  latest_run_id: string | null
  latest_screenshot_url: string | null
  interactive_auth: Method[]
}
export interface Run {
  id: string
  trigger: string
  status: Status
  started_at: string
  finished_at: string | null
  duration_sec: number | null
  summary: string
  screenshot_url: string | null
  logs: string[]
}
export interface Session {
  authenticated: boolean
  domain: string
  has_passkeys: boolean
  timezone: string
  server_time: string
}
export interface Overview {
  domain: string
  version: string
  timezone: string
  server_time: string
  host_memory: { used_mb: number; total_mb: number; orbit_mb: number }
  browser_queue: {
    max_concurrency: number
    active_job_id: string | null
    active_job_name: string | null
    active_engine: string | null
    active_started_at: string | null
    queued_jobs: { id: string; name: string }[]
  }
  summary: {
    total: number
    enabled: number
    ok: number
    running: number
    need_action: number
    failed: number
    disabled: number
  }
}
export interface ProxyDraft {
  name: string
  url: string
  is_default: boolean
}
export interface ProxyProfile extends ProxyDraft {
  id: string
  protocol: string
  builtin: boolean
  last_latency_ms: number | null
  last_exit_ip: string | null
  last_location: string | null
  last_checked_at: string | null
  status: string
}
export interface Notifications {
  telegram: {
    enabled: boolean
    bot_masked: string
    has_token: boolean
    chat_id: string
    attach_screenshot: boolean
  }
  webhook: { enabled: boolean; url: string; method: string }
  daily_digest: { enabled: boolean; time: string; only_when_issues: boolean }
}
export type Settings = Omit<Notifications, 'telegram'> & {
  telegram: Omit<Notifications['telegram'], 'has_token' | 'bot_masked'> & { bot_token?: string }
}
export type Channel = 'telegram' | 'webhook' | 'digest'
export type Passkey = {
  id: string
  label: string
  device: string
  created_at: string
  last_used_at: string | null
}
export type QR = { session_id: string; app: string; qr_image_data_url: string; expires_in_sec: number }
export type QRStatus = {
  status: 'waiting' | 'scanned' | 'confirmed' | 'expired' | 'canceled' | 'error'
  message?: string
}
export type Trial = { ok: boolean; duration_sec: number; output: string; error?: string }
export const events = [
  'queue_updated',
  'run_started',
  'run_log',
  'run_finished',
  'job_updated',
  'plugin_reloaded',
] as const
export type EventName = (typeof events)[number]
export type Listener = (name: EventName, data: { run_id?: string; line?: string }) => void
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly line?: number,
  ) {
    super(message)
  }
}
