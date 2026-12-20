import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react'
import { createPortal, flushSync } from 'react-dom'
import { CheckCircle2, CircleAlert, LoaderCircle, X } from 'lucide-react'
import { QueryClient, useQuery } from '@tanstack/react-query'
import { api } from '../api/client'

export const queries = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, staleTime: 15000 } },
})
export function refresh(...keys: string[]) {
  return Promise.all(keys.map((key) => queries.invalidateQueries({ queryKey: [key] })))
}
export function useData<
  K extends 'jobs' | 'overview' | 'plugins' | 'proxies' | 'notifications' | 'passkeys',
>(key: K) {
  return useQuery<Awaited<ReturnType<(typeof api)[K]>>>({
    queryKey: [key],
    queryFn: api[key] as () => Promise<Awaited<ReturnType<(typeof api)[K]>>>,
  })
}
export function change(fn: () => void) {
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return fn()
  document.startViewTransition(() => flushSync(fn))
}

const messages = new EventTarget()
export function notify(text: string, error = false) {
  messages.dispatchEvent(new CustomEvent('notice', { detail: { text, error } }))
}
export function Notices() {
  const [message, set] = useState<{ text: string; error: boolean; host: Element }>()
  useEffect(() => {
    let timer: number
    function show(e: Event) {
      const host = Array.from(document.querySelectorAll('dialog[open]')).at(-1) || document.body
      set({ ...(e as CustomEvent).detail, host })
      clearTimeout(timer)
      timer = window.setTimeout(() => set(undefined), 3500)
    }
    messages.addEventListener('notice', show)
    return () => {
      messages.removeEventListener('notice', show)
      clearTimeout(timer)
    }
  }, [])
  if (!message) return null
  return createPortal(
    <div role="status" className={'toast ' + (message.error ? 'bad' : '')}>
      {message.error ? <CircleAlert /> : <CheckCircle2 />}
      {message.text}
    </div>,
    message.host.isConnected ? message.host : document.body,
  )
}
export function useAction() {
  const [busy, setBusy] = useState(false)
  async function act(fn: () => Promise<unknown>, success?: string) {
    if (busy) return
    setBusy(true)
    try {
      await fn()
      if (success) notify(success)
    } catch (err) {
      const message = err instanceof Error ? err.message : '操作失败'
      notify(message, true)
    } finally {
      setBusy(false)
    }
  }
  return { busy, act }
}
export function Loading({ error }: { error?: Error | null }) {
  return (
    <div className="empty" role="status">
      {error ? (
        <>
          <CircleAlert />
          {error.message}
          <button onClick={() => queries.refetchQueries({ type: 'active' })}>重新加载</button>
        </>
      ) : (
        <LoaderCircle className="spin" />
      )}
    </div>
  )
}
export function IconButton({
  label,
  children,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" className={'icon ' + className} title={label} aria-label={label} {...props}>
      {children}
    </button>
  )
}
export function Switch({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string
  checked: boolean
  disabled?: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <button
      type="button"
      className="switch"
      role="switch"
      aria-label={label}
      title={label}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    />
  )
}
export function Modal({
  title,
  children,
  close,
  kind = '',
}: {
  title: string
  children: ReactNode
  close: () => void
  kind?: string
}) {
  const id = useId(),
    ref = useRef<HTMLDialogElement>(null),
    outside = useRef(false)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.setAttribute('closedby', 'any')
    dialog.showModal()
    return () => dialog.close()
  }, [])
  function beyond(e: React.PointerEvent<HTMLDialogElement>) {
    const r = e.currentTarget.getBoundingClientRect()
    return (
      e.target === e.currentTarget &&
      (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
    )
  }
  return (
    <dialog
      ref={ref}
      className={kind}
      aria-labelledby={id}
      onClose={(e) => {
        if (e.target === ref.current) close()
      }}
      onPointerDown={(e) => {
        outside.current = beyond(e)
      }}
      onPointerUp={(e) => {
        if (!('closedBy' in HTMLDialogElement.prototype) && outside.current && beyond(e)) close()
      }}
    >
      <header className="modal-title">
        <h2 id={id}>{title}</h2>
        <IconButton label="关闭" onClick={close}>
          <X />
        </IconButton>
      </header>
      <div className="modal-body">{children}</div>
    </dialog>
  )
}
export function Confirm({
  title,
  children,
  close,
  confirm,
}: {
  title: string
  children: ReactNode
  close: () => void
  confirm: () => Promise<unknown>
}) {
  const { busy, act } = useAction()
  return (
    <Modal title={title} kind="confirm" close={close}>
      <p>{children}</p>
      <div className="actions">
        <button onClick={close}>取消</button>
        <button
          className="danger"
          disabled={busy}
          onClick={() =>
            act(async () => {
              await confirm()
              close()
            })
          }
        >
          确认{title.slice(0, 2)}
        </button>
      </div>
    </Modal>
  )
}
export function PageTitle({
  title,
  description,
  children,
}: {
  title: string
  description: string
  children?: ReactNode
}) {
  return (
    <section className="section-title">
      <div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {children}
    </section>
  )
}
export function Brand() {
  return (
    <div className="brand">
      <img width="41" height="41" src="/orbit.svg" alt="" />
      Orbit
    </div>
  )
}
export function Screenshot({ name, url, close }: { name: string; url: string; close: () => void }) {
  return (
    <Modal title={name + ' · 现场截图'} kind="lightbox" close={close}>
      <img src={url} alt={name + ' 执行现场'} />
    </Modal>
  )
}
