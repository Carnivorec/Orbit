import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { ChevronRight, Fingerprint, KeyRound, LoaderCircle } from 'lucide-react'
import { api } from '../api/client'
import { Brand, Loading, useAction } from '../components/ui'

export default function Auth({
  domain,
  register,
  done,
}: {
  domain: string
  register: boolean
  done: () => Promise<void>
}) {
  const token = new URLSearchParams(location.search).get('token') || ''
  const validation = useQuery({
    queryKey: ['validate', token],
    queryFn: () => api.validate(token),
    enabled: register && !!token,
    gcTime: 0,
  })
  const [label, setLabel] = useState('')
  const [code, setCode] = useState('')
  const { act, busy } = useAction()
  return (
    <main className="auth">
      <section className="panel">
        <Brand />
        <p>{domain}</p>
        {register ? (
          <>
            <h1>绑定通行密钥</h1>
            {validation.isFetching ? (
              <Loading />
            ) : validation.data?.valid ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  act(async () => {
                    await api.register(label.trim(), token)
                    await done()
                  })
                }}
              >
                <label>
                  设备名称
                  <input
                    autoComplete="off"
                    required
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder="例如，我的手机"
                  />
                </label>
                <button className="primary" disabled={busy || !label.trim()}>
                  <Fingerprint />
                  创建通行密钥
                </button>
              </form>
            ) : (
              <p role="alert">链接无效或已过期，请重新生成。</p>
            )}
            <a href={'/' + (new URLSearchParams(location.search).get('demo') === '1' ? '?demo=1' : '')}>
              返回登录
            </a>
          </>
        ) : (
          <>
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                act(async () => {
                  await api.login()
                  await done()
                })
              }
            >
              {busy ? <LoaderCircle className="spin" /> : <Fingerprint />}使用通行密钥登录
            </button>
            <details>
              <summary>
                <ChevronRight />
                使用 CLI 一次性登录码
              </summary>
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  act(async () => {
                    await api.recovery(code.trim())
                    await done()
                  })
                }}
              >
                <input
                  type="password"
                  aria-label="一次性登录码"
                  placeholder="输入一次性登录码"
                  autoComplete="one-time-code"
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
                <button disabled={busy || !code.trim()}>
                  <KeyRound />
                  验证并登录
                </button>
              </form>
            </details>
          </>
        )}
      </section>
    </main>
  )
}
