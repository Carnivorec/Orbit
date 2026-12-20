import { useCallback, useEffect, useState } from 'react'
import { CheckCircle, Cookie, KeyRound, QrCode, RefreshCw, Play } from 'lucide-react'
import { api, demo } from '../api/client'
import type { Job, Method, QR, QRStatus } from '../api/types'
import { Loading, Modal, useAction } from '../components/ui'
import { runJob, updateJobs } from '../components/job'

const methods = [
  { id: 'qr', label: '扫码登录', Icon: QrCode },
  { id: '2fa', label: '短信 / 2FA', Icon: KeyRound },
  { id: 'cookie', label: '粘贴 Cookie', Icon: Cookie },
] as const
const hints = {
  waiting: '请使用对应客户端扫码',
  scanned: '已扫码，请在设备上确认',
  confirmed: '登录成功',
  expired: '二维码已过期',
  canceled: '已取消扫码',
  error: '扫码失败',
}
function QRPanel({ job, done }: { job: Job; done: () => void }) {
  const [app, setApp] = useState(String(job.config.qr_app || 'tv'))
  const [revision, reload] = useState(0)
  const [qr, setQR] = useState<QR>()
  const [state, setState] = useState<QRStatus>({ status: 'waiting' })
  useEffect(() => {
    let stopped = false,
      timer: number
    setQR(undefined)
    setState({ status: 'waiting' })
    const fail = (error: Error) => {
      if (!stopped) setState({ status: 'error', message: error.message })
    }
    api
      .qrStart(job.id, app)
      .then((result) => {
        if (stopped) return
        setQR(result)
        const deadline = Date.now() + result.expires_in_sec * 1000
        async function poll() {
          const current: QRStatus =
            Date.now() > deadline ? { status: 'expired' } : await api.qrStatus(job.id, result.session_id)
          if (stopped) return
          setState(current)
          if (current.status === 'confirmed') done()
          else if (['scanned', 'waiting'].includes(current.status)) schedule()
        }
        function schedule() {
          timer = window.setTimeout(() => poll().catch(fail), demo ? 750 : 1800)
        }
        schedule()
      })
      .catch(fail)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [job.id, app, revision, done])
  const ended = ['expired', 'error', 'canceled'].includes(state.status)
  return (
    <div className="qr">
      <label>
        扫码终端
        <select value={app} onChange={(e) => setApp(e.target.value)}>
          {['tv', 'wechatmini', 'alipaymini', 'harmony', 'web'].map((a) => (
            <option key={a}>{a}</option>
          ))}
        </select>
      </label>
      {ended ? (
        <button onClick={() => reload(revision + 1)}>
          <RefreshCw />
          刷新二维码
        </button>
      ) : qr ? (
        <img src={qr.qr_image_data_url} alt="登录二维码" />
      ) : (
        <Loading />
      )}
      <p role="status">{state.message || hints[state.status]}</p>
      {qr && demo && !ended && (
        <button
          className="primary"
          disabled={state.status !== 'waiting'}
          onClick={async () => {
            ;(await import('../api/demo')).simulateScan(qr.session_id)
          }}
        >
          模拟扫码确认
        </button>
      )}
    </div>
  )
}
export default function Rescue({ job, close }: { job: Job; close: () => void }) {
  const [method, setMethod] = useState<Method>(job.interactive_auth[0] || 'cookie')
  const [success, setSuccess] = useState(false)
  const [code, setCode] = useState(''),
    [cookie, setCookie] = useState('')
  const { busy, act } = useAction()
  const done = useCallback(() => {
    setSuccess(true)
    updateJobs()
  }, [])
  return (
    <Modal title="会话急救" close={close} kind="rescue">
      <p>{job.name}</p>
      {success ? (
        <div className="restored">
          <CheckCircle />
          <h3>会话已恢复</h3>
          <p>{job.enabled ? '可以立即补跑，或等待下一次计划执行。' : '当前实例已停用，请启用后再执行。'}</p>
          <div className="actions">
            <button onClick={close}>完成</button>
            {job.enabled && (
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    await runJob(job.id)
                    close()
                  })
                }
              >
                <Play />
                立即补跑
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="segments">
            {methods.map(({ id, label, Icon }) => (
              <button key={id} disabled={busy} aria-pressed={method === id} onClick={() => setMethod(id)}>
                <Icon />
                {label}
              </button>
            ))}
          </div>
          {method === 'qr' ? (
            <QRPanel job={job} done={done} />
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                act(async () => {
                  if (method === '2fa') await api.rescueCode(job.id, code)
                  else await api.rescueCookie(job.id, cookie.trim())
                  done()
                })
              }}
            >
              {method === '2fa' ? (
                <label>
                  6 位短信或动态验证码
                  <input
                    required
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    placeholder="000000"
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                  />
                </label>
              ) : (
                <label>
                  会话 Cookie
                  <textarea
                    required
                    rows={5}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="UID=…; CID=…"
                    value={cookie}
                    onChange={(e) => setCookie(e.target.value)}
                  />
                </label>
              )}
              <button className="primary" disabled={busy}>
                {method === '2fa' ? '确认验证码' : '加密保存 Cookie'}
              </button>
            </form>
          )}
        </>
      )}
    </Modal>
  )
}
