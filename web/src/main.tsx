import { createRoot } from 'react-dom/client'
import { lazy, Suspense, useEffect, useState } from 'react'
import { QueryClientProvider, useQuery } from '@tanstack/react-query'
import { Bell, CodeXml, Layers, LockKeyhole, Moon, Network, ShieldCheck, Sun } from 'lucide-react'
import { api, expired } from './api/client'

import { Brand, change, IconButton, Loading, Notices, queries, refresh, useAction } from './components/ui'
import Auth from './pages/Auth'
import Dashboard from './pages/Dashboard'
import { Notifications, Proxies, Security } from './pages/Settings'
import './styles/base.css'
import './styles/dashboard.css'
import './styles/pages.css'

const Plugins = lazy(() => import('./pages/Plugins'))
const pages = [
  { name: '任务总览', icon: Layers, component: Dashboard },
  { name: '插件工作台', icon: CodeXml, component: Plugins },
  { name: '代理池', icon: Network, component: Proxies },
  { name: '通知', icon: Bell, component: Notifications },
  { name: '安全', icon: ShieldCheck, component: Security },
]
function Clock({ online }: { online: boolean }) {
  const [now, setNow] = useState(new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <time title={online ? '实时连接正常' : '实时连接中断'}>
      <i className={online ? 'connected' : ''} />
      {now.toLocaleTimeString('zh-CN', { hour12: false })}
    </time>
  )
}
function Theme() {
  function toggle() {
    const root = document.documentElement
    const next = root.dataset.theme === 'dark' ? 'light' : 'dark'
    change(() => {
      root.dataset.theme = next
      if (matchMedia('(prefers-color-scheme: ' + next + ')').matches) localStorage.removeItem('orbit-theme')
      else localStorage.setItem('orbit-theme', next)
    })
  }
  return (
    <button className="icon theme" title="切换明暗主题" onClick={toggle}>
      <span className="day">
        <Moon />
        <span className="sr-only">切换深色</span>
      </span>
      <span className="night">
        <Sun />
        <span className="sr-only">切换浅色</span>
      </span>
    </button>
  )
}
function Workspace({ lock }: { lock: () => void }) {
  const [index, setIndex] = useState(0)
  const [online, setOnline] = useState(true)
  const { act, busy } = useAction()
  useEffect(() => {
    let disconnected = false
    return api.subscribe(
      (type, event) => {
        if (type === 'run_log') {
          if (event.run_id && event.line) {
            queries.setQueryData<string[]>(['stream', event.run_id], (lines) => [
              ...(lines || []),
              event.line!,
            ])
          } else refresh('record')
        } else if (type === 'plugin_reloaded') refresh('plugins', 'files')
        else {
          refresh('jobs', 'overview', 'history', 'record')
          if (type === 'run_finished' && event.run_id) queries.setQueryData(['stream', event.run_id], [])
        }
      },
      (connected) => {
        setOnline(connected)
        if (!connected) refresh('session')
        if (connected && disconnected) refresh('jobs', 'overview', 'history', 'record', 'plugins', 'files')
        disconnected = !connected
      },
    )
  }, [])
  const Page = pages[index].component
  return (
    <div className="shell">
      <header className="top">
        <Brand />
        <nav aria-label="主导航">
          {pages.map(({ name, icon: Icon }, i) => (
            <button
              key={name}
              aria-current={index === i ? 'page' : undefined}
              onClick={() => change(() => setIndex(i))}
            >
              <Icon />
              {name}
            </button>
          ))}
        </nav>
        <div className="tools">
          <Clock online={online} />
          <Theme />
          <IconButton
            label="锁定并退出"
            disabled={busy}
            onClick={() =>
              act(async () => {
                await api.logout()
                lock()
              })
            }
          >
            <LockKeyhole />
          </IconButton>
        </div>
      </header>
      {!online && (
        <p className="offline" role="status">
          实时连接已中断，正在重新连接…
        </p>
      )}
      <main>
        <Suspense fallback={<Loading />}>
          <Page />
        </Suspense>
      </main>
    </div>
  )
}
function App() {
  const [register, setRegister] = useState(location.pathname === '/register')
  const session = useQuery({
    queryKey: ['session'],
    queryFn: api.status,
    staleTime: Infinity,
    refetchOnWindowFocus: 'always',
  })
  function lock() {
    queries.setQueryData(['session'], { ...session.data, authenticated: false })
    queries.removeQueries({ predicate: (q) => q.queryKey[0] !== 'session' })
    window.scrollTo(0, 0)
  }
  useEffect(() => {
    expired.addEventListener('expired', lock)
    return () => expired.removeEventListener('expired', lock)
  })
  if (!session.data)
    return (
      <div className="auth">
        <Loading error={session.error} />
      </div>
    )
  if (register || !session.data.authenticated)
    return (
      <Auth
        domain={session.data.domain}
        register={register}
        done={async () => {
          if (register) {
            const url = new URL(location.href)
            url.pathname = '/'
            url.searchParams.delete('token')
            history.replaceState(null, '', url)
            setRegister(false)
          }
          await session.refetch({ throwOnError: true })
        }}
      />
    )
  return <Workspace lock={lock} />
}
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queries}>
    <App />
    <Notices />
  </QueryClientProvider>,
)
