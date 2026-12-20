import { useState, type ReactNode } from 'react'
import {
  Activity,
  Check,
  Clock3,
  Copy,
  Globe2,
  KeyRound,
  Pencil,
  Plus,
  Save,
  Send,
  Server,
  ShieldCheck,
  Star,
  Terminal,
  Trash2,
  Webhook,
} from 'lucide-react'
import { api } from '../api/client'
import type { Channel, Notifications as Preferences, Passkey, ProxyProfile } from '../api/types'
import {
  Confirm,
  IconButton,
  Loading,
  Modal,
  notify,
  PageTitle,
  refresh,
  useAction,
  useData,
} from '../components/ui'

function ProxyEditor({ profile, close }: { profile?: ProxyProfile; close: () => void }) {
  const { busy, act } = useAction()
  return (
    <Modal title={profile ? '编辑代理' : '新增代理'} close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const data = new FormData(e.currentTarget)
          const draft = {
            name: String(data.get('name')).trim(),
            url: String(data.get('url')).trim(),
            is_default: profile?.is_default || data.has('default'),
          }
          act(async () => {
            if (!draft.name) throw new Error('请填写代理名称')
            if (!['http:', 'https:', 'socks5:'].includes(new URL(draft.url).protocol))
              throw new Error('请输入 HTTP、HTTPS 或 SOCKS5 地址')
            if (profile) await api.patchProxy(profile.id, draft)
            else await api.createProxy(draft)
            await refresh('proxies')
            close()
          }, '出口代理已保存')
        }}
      >
        <label>
          代理名称
          <input
            required
            name="name"
            maxLength={80}
            defaultValue={profile?.name}
            placeholder="例如，东京出口"
          />
        </label>
        <label>
          代理地址
          <input
            type="url"
            required
            name="url"
            autoComplete="off"
            defaultValue={profile?.url}
            placeholder="socks5://host:port"
          />
        </label>
        {!profile?.is_default && (
          <label className="check">
            <input type="checkbox" name="default" />
            设为默认出口
          </label>
        )}
        <div className="actions">
          <button className="primary" disabled={busy}>
            <Save />
            保存代理
          </button>
        </div>
      </form>
    </Modal>
  )
}
function ProxyCard({ profile: p }: { profile: ProxyProfile }) {
  const [dialog, setDialog] = useState<'edit' | 'delete'>()
  const { busy, act } = useAction()
  const close = () => setDialog(undefined)
  const failed = p.status !== 'ok' && !!p.last_checked_at
  return (
    <section className="panel proxy">
      <div className="row">
        <h2>
          {p.builtin ? <Globe2 /> : <Server />}
          {p.name}
        </h2>
        {p.is_default ? (
          <span className="tag">
            <Check />
            默认出口
          </span>
        ) : (
          <button
            disabled={busy}
            onClick={() =>
              act(async () => {
                await api.patchProxy(p.id, { is_default: true })
                await refresh('proxies')
              }, '默认出口已更改')
            }
          >
            <Star />
            设为默认
          </button>
        )}
      </div>
      <p className="mono">{p.builtin ? '不使用代理' : p.url.replace(/\/\/.*@/, '//••••@')}</p>
      <div className="probe">
        <div>
          <small>出口 IP</small>
          <strong>{p.last_exit_ip || '—'}</strong>
          <p>{p.last_location || '暂无归属地'}</p>
        </div>
        <div>
          <small>连接耗时</small>
          <strong className={failed ? 'failed' : ''}>
            {failed ? '连接失败' : p.last_latency_ms == null ? '待检测' : p.last_latency_ms + ' ms'}
          </strong>
          <p>{p.last_checked_at || '尚未测速'}</p>
        </div>
      </div>
      <div className="row">
        <button
          className="accent"
          disabled={busy}
          onClick={() =>
            act(async () => {
              const result = await api.testProxy(p.id)
              await refresh('proxies')
              if (result.status !== 'ok') throw new Error('连接失败，请检查代理地址')
              notify(p.name + ' · ' + result.last_latency_ms + ' ms')
            })
          }
        >
          <Activity />
          测速与出口 IP
        </button>
        {!p.builtin && (
          <div className="flex gap-2">
            <IconButton label={'编辑代理 · ' + p.name} onClick={() => setDialog('edit')}>
              <Pencil />
            </IconButton>
            <IconButton label={'删除代理 · ' + p.name} onClick={() => setDialog('delete')}>
              <Trash2 />
            </IconButton>
          </div>
        )}
      </div>
      {dialog === 'edit' && <ProxyEditor profile={p} close={close} />}
      {dialog === 'delete' && (
        <Confirm
          title="删除代理"
          close={close}
          confirm={async () => {
            await api.removeProxy(p.id)
            await refresh('jobs', 'proxies')
          }}
        >
          删除「{p.name}」后，使用这个出口的实例将回退到默认代理或直连。
        </Confirm>
      )}
    </section>
  )
}
export function Proxies() {
  const proxies = useData('proxies')
  const [create, setCreate] = useState(false)
  return (
    <>
      <PageTitle title="代理池" description="管理命名出口，查看连接耗时和出口地址。">
        <button className="primary" onClick={() => setCreate(true)}>
          <Plus />
          新增代理
        </button>
      </PageTitle>
      <div className="proxy-grid">
        {proxies.data?.map((p) => <ProxyCard key={p.id} profile={p} />) || (
          <Loading error={proxies.error} />
        )}
      </div>
      {create && <ProxyEditor close={() => setCreate(false)} />}
    </>
  )
}

function NotificationForm({ data }: { data: Preferences }) {
  const { telegram: t, webhook: w, daily_digest: d } = data
  const [dirty, setDirty] = useState(false)
  const { busy, act } = useAction()
  function channel(key: Channel, title: string, icon: ReactNode, enabled: boolean, children: ReactNode) {
    return (
      <section className="panel channel">
        <div className="row">
          <h2>
            {icon}
            {title}
          </h2>
          <label className="check">
            <input type="checkbox" name={key} defaultChecked={enabled} />
            启用
          </label>
        </div>
        {children}
        <button
          type="button"
          className="accent"
          disabled={busy || dirty}
          onClick={() =>
            act(async () => {
              const result = await api.testNotification(key)
              notify(result.message, !result.ok)
            })
          }
        >
          <Send />
          测试{title}
        </button>
      </section>
    )
  }
  return (
    <form
      onChange={() => setDirty(true)}
      onSubmit={(e) => {
        e.preventDefault()
        const form = e.currentTarget
        const params = new FormData(form)
        const text = (key: string) => String(params.get(key) ?? '').trim()
        act(async () => {
          if (params.has('telegram') && (!text('chat') || (!text('token') && !t.has_token)))
            throw new Error('请填写 Bot Token 和 Chat ID')
          if (params.has('webhook') && !text('url')) throw new Error('请填写 Webhook 地址')
          await api.saveNotifications({
            telegram: {
              enabled: params.has('telegram'),
              chat_id: text('chat'),
              bot_token: text('token') || undefined,
              attach_screenshot: params.has('attach'),
            },
            webhook: { enabled: params.has('webhook'), url: text('url'), method: text('method') },
            daily_digest: {
              enabled: params.has('digest'),
              only_when_issues: params.has('issues'),
              time: text('time'),
            },
          })
          await refresh('notifications')
          ;(form.elements.namedItem('token') as HTMLInputElement).value = ''
          setDirty(false)
        }, '通知设置已保存')
      }}
    >
      <PageTitle
        title="通知中心"
        description={dirty ? '请先保存更改，再发送测试消息。' : '测试消息将发送到已保存的渠道。'}
      >
        <button className="primary" disabled={busy}>
          <Save />
          保存设置
        </button>
      </PageTitle>
      <div className="channels">
        {channel(
          'telegram',
          'Telegram',
          <Send />,
          t.enabled,
          <>
            <label>
              Bot Token
              <input
                name="token"
                autoComplete="new-password"
                type="password"
                placeholder={t.has_token ? t.bot_masked + ' · 留空不变' : '输入 Bot Token'}
              />
            </label>
            <label>
              Chat ID
              <input name="chat" defaultValue={t.chat_id} />
            </label>
            <label className="check">
              <input type="checkbox" name="attach" defaultChecked={t.attach_screenshot} />
              附带执行截图
            </label>
          </>,
        )}
        {channel(
          'webhook',
          'Webhook',
          <Webhook />,
          w.enabled,
          <>
            <label>
              回调地址
              <input name="url" type="url" defaultValue={w.url} placeholder="https://" />
            </label>
            <label>
              请求方式
              <select name="method" defaultValue={w.method}>
                <option>POST</option>
                <option>GET</option>
              </select>
            </label>
          </>,
        )}
        {channel(
          'digest',
          '每日合并晨报',
          <Clock3 />,
          d.enabled,
          <>
            <label>
              发送时间
              <input name="time" type="time" defaultValue={d.time} required />
            </label>
            <label className="check">
              <input type="checkbox" name="issues" defaultChecked={d.only_when_issues} />
              仅在有异常时发送
            </label>
          </>,
        )}
      </div>
    </form>
  )
}
export function Notifications() {
  const prefs = useData('notifications')
  return prefs.data ? <NotificationForm data={prefs.data} /> : <Loading error={prefs.error} />
}
export function Security() {
  const keys = useData('passkeys')
  const [current, setCurrent] = useState<Passkey>()
  const [command, setCommand] = useState('')
  const { busy, act } = useAction()
  return (
    <>
      <PageTitle title="安全" description="管理登录设备，至少保留一把通行密钥。" />
      <div className="security">
        <section className="panel">
          <h2>
            <ShieldCheck />
            已绑定的通行密钥
          </h2>
          {keys.data?.map((k) => (
            <div key={k.id} className="key row">
              <span className="tile">
                <KeyRound />
              </span>
              <div>
                <h3>{k.label}</h3>
                <p>{k.device}</p>
                <small>
                  绑定于 {k.created_at}　最近使用 {k.last_used_at || '暂无'}
                </small>
              </div>
              <button
                className="text-danger"
                disabled={keys.data.length <= 1}
                onClick={() => setCurrent(k)}
              >
                解绑
              </button>
            </div>
          )) || <Loading error={keys.error} />}
        </section>
        <section className="panel">
          <h2>
            <Terminal />
            绑定新设备
          </h2>
          <p>在服务器运行指令，使用新设备打开生成的一次性链接。链接在 10 分钟内有效。</p>
          {command ? (
            <>
              <pre className="terminal">{command}</pre>
              <button
                className="accent"
                onClick={() => act(() => navigator.clipboard.writeText(command), '指令已复制')}
              >
                <Copy />
                复制指令
              </button>
            </>
          ) : (
            <button
              className="primary"
              disabled={busy}
              onClick={() => act(async () => setCommand(await api.hint()))}
            >
              生成 CLI 绑定指令
            </button>
          )}
        </section>
      </div>
      {current && (
        <Confirm
          title="解绑通行密钥"
          close={() => setCurrent(undefined)}
          confirm={async () => {
            await api.unbind(current.id)
            await refresh('passkeys')
          }}
        >
          解绑后，无法再用「{current.label}」登录。
        </Confirm>
      )}
    </>
  )
}
