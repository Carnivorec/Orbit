import {
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser'
import { ApiError, events } from './types'
import type {
  Session,
  Job,
  JobDraft,
  Plugin,
  PluginDraft,
  Run,
  Trial,
  ProxyProfile,
  ProxyDraft,
  Settings,
  Channel,
  Notifications,
  QR,
  QRStatus,
  Listener,
  Overview,
  Passkey,
} from './types'

export const demo =
  import.meta.env.VITE_DEMO === '1' || new URLSearchParams(location.search).get('demo') === '1'
export const expired = new EventTarget()

async function request<T = void>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch('/api/' + path, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (response.status === 401 && !path.startsWith('auth/')) expired.dispatchEvent(new Event('expired'))
  const raw = await response.text()
  const data = raw && response.headers.get('content-type')?.includes('json') ? JSON.parse(raw) : raw
  if (!response.ok) {
    const message = Array.isArray(data?.detail)
      ? data.detail.map((e: { msg: string }) => e.msg).join('，')
      : data?.detail
    throw new ApiError(message || '请求失败（' + response.status + '）', response.status, data?.line)
  }
  if (typeof data === 'string' && data.trimStart().startsWith('<')) throw new Error('暂时无法连接服务')
  return data
}

const enc = encodeURIComponent
const job = (id: string) => 'jobs/' + enc(id)
const plugin = (id: string) => 'plugins/' + enc(id)
const proxy = (id: string) => 'proxies/' + enc(id)
const remote = {
  status: () => request<Session>('auth/status'),
  async login() {
    const { challenge_id, options: optionsJSON } = await request<{
      options: PublicKeyCredentialRequestOptionsJSON
      challenge_id: string
    }>('auth/passkey/login/options', 'POST')
    const credential = await startAuthentication({ optionsJSON })
    await request('auth/passkey/login/verify', 'POST', { challenge_id, credential })
  },
  recovery: (code: string) => request('auth/recovery/login', 'POST', { code }),
  validate: (token: string) =>
    request<{ valid: boolean; expires_at: string }>('auth/register/validate?token=' + enc(token)),
  async register(label: string, token?: string) {
    const { challenge_id, options: optionsJSON } = await request<{
      options: PublicKeyCredentialCreationOptionsJSON
      challenge_id: string
    }>('auth/passkey/register/options', 'POST', { label, token })
    const credential = await startRegistration({ optionsJSON })
    await request('auth/passkey/register/verify', 'POST', { challenge_id, label, credential, token })
  },
  logout: () => request('auth/logout', 'POST'),
  passkeys: () => request<Passkey[]>('passkeys'),
  unbind: (id: string) => request('passkeys/' + enc(id), 'DELETE'),
  hint: async () => (await request<{ command: string }>('passkeys/cli-hint', 'POST')).command,
  overview: () => request<Overview>('overview'),
  jobs: () => request<Job[]>('jobs'),
  createJob: (draft: JobDraft) => request('jobs', 'POST', draft),
  patchJob: (id: string, changes: Partial<Omit<JobDraft, 'plugin_id'>> & { reset_failures?: boolean }) =>
    request(job(id), 'PATCH', changes),
  removeJob: (id: string) => request(job(id), 'DELETE'),
  run: (id: string) =>
    request<{ run_id: string; queued: boolean; position: number }>(job(id) + '/run', 'POST'),
  history: (id: string) => request<Run[]>(job(id) + '/runs?limit=20'),
  record: (id: string) => request<Run>('runs/' + enc(id)),
  qrStart: (id: string, app: string) => request<QR>(job(id) + '/rescue/qr/start', 'POST', { app }),
  qrStatus: (id: string, session: string) =>
    request<QRStatus>(job(id) + '/rescue/qr/status?session_id=' + enc(session)),
  rescueCode: (id: string, code: string) => request(job(id) + '/rescue/2fa', 'POST', { code }),
  rescueCookie: (id: string, cookie: string) => request(job(id) + '/rescue/cookie', 'POST', { cookie }),
  plugins: () => request<Plugin[]>('plugins'),
  files: (id: string) => request<{ files: Record<string, string> }>(plugin(id) + '/files'),
  createPlugin: (draft: PluginDraft) => request('plugins', 'POST', draft),
  saveFile: (id: string, filename: string, content: string) =>
    request(plugin(id) + '/files/' + filename.split('/').map(enc).join('/'), 'PUT', { content }),
  createFile: (id: string, filename: string, content: string) =>
    request(plugin(id) + '/files', 'POST', { filename, content }),
  trial: (id: string) => request<Trial>(plugin(id) + '/trial', 'POST'),
  removePlugin: (id: string) => request(plugin(id), 'DELETE'),
  proxies: () => request<ProxyProfile[]>('proxies'),
  createProxy: (draft: ProxyDraft) => request('proxies', 'POST', draft),
  patchProxy: (id: string, changes: Partial<ProxyDraft>) => request(proxy(id), 'PATCH', changes),
  removeProxy: (id: string) => request(proxy(id), 'DELETE'),
  testProxy: (id: string) => request<ProxyProfile>(proxy(id) + '/test', 'POST'),
  notifications: () => request<Notifications>('notifications'),
  saveNotifications: (settings: Settings) => request('notifications', 'PUT', settings),
  testNotification: (channel: Channel) =>
    request<{ ok: boolean; message: string }>('notifications/test', 'POST', { channel }),
  subscribe(listener: Listener, connection: (online: boolean) => void) {
    const stream = new EventSource('/api/events')
    stream.onopen = () => connection(true)
    stream.onerror = () => connection(false)
    for (const name of events) {
      stream.addEventListener(name, (event: MessageEvent) => {
        listener(name, event.data ? JSON.parse(event.data) : {})
      })
    }
    return () => stream.close()
  },
}
export type Client = typeof remote
export const api: Client = demo ? (await import('./demo')).simulation : remote
