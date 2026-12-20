import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { FilePlus2, FileText, Play, Plus, Puzzle, RefreshCw, Trash2 } from 'lucide-react'
import { EditorView, minimalSetup } from 'codemirror'
import { Decoration, highlightActiveLine, lineNumbers } from '@codemirror/view'
import { Compartment } from '@codemirror/state'
import { syntaxHighlighting, HighlightStyle } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { python } from '@codemirror/lang-python'
import { json } from '@codemirror/lang-json'
import { api } from '../api/client'
import { ApiError, type Plugin, type Trial } from '../api/types'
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

const syntax = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.keyword, color: 'light-dark(#85529b,#d4a4ec)' },
    { tag: [tags.string, tags.regexp], color: 'light-dark(#995323,#f3bc84)' },
    { tag: [tags.bool, tags.number, tags.atom], color: 'light-dark(#386e9a,#95c6ee)' },
    { tag: tags.comment, color: 'var(--muted)', fontStyle: 'italic' },
    { tag: tags.function(tags.variableName), color: 'var(--strong)' },
  ]),
)
function Code({
  file,
  source,
  edit,
  line,
}: {
  file: string
  source: string
  edit: (s: string) => void
  line?: number
}) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const [diagnostic] = useState(() => new Compartment())
  const change = useRef(edit)
  change.current = edit
  useEffect(() => {
    const instance = new EditorView({
      parent: host.current!,
      doc: source,
      extensions: [
        lineNumbers(),
        minimalSetup,
        syntax,
        EditorView.lineWrapping,
        highlightActiveLine(),
        diagnostic.of([]),
        file.endsWith('.json') ? json() : file.endsWith('.py') ? python() : [],
        EditorView.contentAttributes.of({ 'aria-label': '代码编辑区', spellcheck: 'false' }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) change.current(update.state.doc.toString())
        }),
      ],
    })
    view.current = instance
    return () => instance.destroy()
  }, [file, diagnostic])
  useEffect(() => {
    const cm = view.current!
    if (source !== cm.state.doc.toString())
      cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: source } })
  }, [source])
  useEffect(() => {
    const cm = view.current!
    if (!line || line < 1 || line > cm.state.doc.lines) {
      cm.dispatch({ effects: diagnostic.reconfigure([]) })
      return
    }
    const at = cm.state.doc.line(line).from
    const marker = Decoration.line({ class: 'error-line' }).range(at)
    cm.dispatch({
      selection: { anchor: at },
      effects: [
        diagnostic.reconfigure(EditorView.decorations.of(Decoration.set([marker]))),
        EditorView.scrollIntoView(at, { y: 'center' }),
      ],
    })
  }, [line, diagnostic])
  return <div className="source" ref={host} />
}

function NewPlugin({ close, select }: { close: () => void; select: (id: string) => void }) {
  const { busy, act } = useAction()
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    const text = (name: string) => String(data.get(name)).trim()
    act(async () => {
      const id = text('id')
      await api.createPlugin({
        id,
        name: text('name'),
        default_engine: text('engine'),
        default_cron: text('cron'),
        description: text('description'),
      })
      await refresh('plugins')
      select(id)
      close()
    }, '插件已创建')
  }
  return (
    <Modal close={close} title="新建插件">
      <form onSubmit={submit}>
        <label>
          插件标识
          <input
            name="id"
            placeholder="my_plugin"
            pattern="[a-z][a-z0-9_]{1,40}"
            title="小写字母开头，2 至 41 位小写字母、数字或下划线"
            required
          />
        </label>
        <label>
          插件名称
          <input name="name" required />
        </label>
        <label>
          说明
          <textarea name="description" rows={2} />
        </label>
        <div className="fields">
          <label>
            默认引擎
            <select name="engine">
              <option>http</option>
              <option>chromium</option>
              <option>camoufox</option>
            </select>
          </label>
          <label>
            默认 Cron
            <input name="cron" defaultValue="0 8 * * *" required />
          </label>
        </div>
        <button className="primary" disabled={busy}>
          创建插件
        </button>
      </form>
    </Modal>
  )
}

function Editor({
  plugin: p,
  drafts,
  write,
  removed,
}: {
  plugin: Plugin
  drafts: Record<string, string>
  write: (k: string, v?: string) => void
  removed: () => void
}) {
  const files = useQuery({ queryKey: ['files', p.id], queryFn: () => api.files(p.id) })
  const [selected, select] = useState('')
  const [popup, setPopup] = useState<'delete' | 'add'>()
  const [issue, setIssue] = useState<ApiError>()
  const [trial, setTrial] = useState<Trial>()
  const { busy, act } = useAction()
  const close = () => setPopup(undefined)
  if (!files.data) return <Loading error={files.error} />
  const sources = files.data.files
  const names = Object.keys(sources)
  const file = selected in sources ? selected : names.includes('plugin.py') ? 'plugin.py' : names[0]
  const content = drafts[file] ?? sources[file]
  const dirty = names.some((f) => drafts[f] !== undefined && drafts[f] !== sources[f])
  const reset = () => {
    setIssue(undefined)
    setTrial(undefined)
  }
  async function save() {
    reset()
    try {
      await api.saveFile(p.id, file, content)
      await refresh('files', 'plugins', 'jobs')
      write(file)
      notify('校验通过，已热重载')
    } catch (error) {
      if (error instanceof ApiError && error.status === 422) setIssue(error)
      else throw error
    }
  }
  return (
    <section className="panel editor">
      <div className="editor-head">
        <div className="row">
          <h2>
            {p.name}
            <small>v{p.version}</small>
          </h2>
          <IconButton label="删除插件" onClick={() => setPopup('delete')} disabled={busy}>
            <Trash2 />
          </IconButton>
        </div>
        <p>{p.description}</p>
        <small>
          {p.default_engine}　·　{p.job_count} 个实例　·　{p.updated_at}
        </small>
      </div>
      <div className="filebar">
        <div className="files">
          {names.map((f) => (
            <button
              key={f}
              disabled={busy}
              aria-pressed={f === file}
              onClick={() => {
                select(f)
                reset()
              }}
            >
              <FileText />
              {f}
              {drafts[f] != null && drafts[f] !== sources[f] ? ' *' : ''}
            </button>
          ))}
        </div>
        <IconButton label="新建文件" disabled={busy} onClick={() => setPopup('add')}>
          <FilePlus2 />
        </IconButton>
      </div>
      {file && (
        <div inert={busy}>
          <Code
            file={file}
            key={file}
            source={content}
            edit={(value) => {
              write(file, value)
              reset()
            }}
            line={issue?.line}
          />
        </div>
      )}
      {issue && (
        <p role="alert" className="diagnostic">
          {issue.line ? '第 ' + issue.line + ' 行 · ' : ''}
          {issue.message}
        </p>
      )}
      <div className="editor-foot">
        <small>{dirty ? '* 有未保存的修改' : '已加载'}</small>
        <button
          disabled={busy || dirty}
          title={dirty ? '请先校验并保存所有文件' : '试运行当前版本'}
          onClick={() => act(async () => setTrial(await api.trial(p.id)))}
        >
          <Play />
          试运行
        </button>
        <button className="primary" disabled={busy || !file} onClick={() => act(save)}>
          <RefreshCw />
          校验并热重载
        </button>
      </div>
      {trial && (
        <pre className="terminal" role="status">
          {trial.ok ? '试运行成功' : '试运行失败'} · {trial.duration_sec} s{'\n'}
          {trial.output}
          {trial.error && '\n' + trial.error}
        </pre>
      )}
      {popup === 'delete' && (
        <Confirm
          title="删除插件"
          close={close}
          confirm={async () => {
            if (p.job_count) throw new Error('请先移除关联实例')
            await api.removePlugin(p.id)
            await refresh('plugins')
            removed()
          }}
        >
          {p.job_count
            ? '仍有 ' + p.job_count + ' 个关联实例，请先移除。'
            : '确定删除「' + p.name + '」及全部源文件吗？'}
        </Confirm>
      )}
      {popup === 'add' && (
        <Modal title="新建文件" close={close}>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const name = String(new FormData(e.currentTarget).get('filename')).trim()
              act(async () => {
                if (name in sources || name === '.' || name === '..') throw new Error('文件名不可用')
                await api.createFile(p.id, name, name.endsWith('.json') ? '{}' : '')
                await refresh('files', 'plugins')
                select(name)
                reset()
                close()
              }, '文件已创建')
            }}
          >
            <label>
              文件名
              <input
                name="filename"
                required
                maxLength={64}
                pattern="[a-zA-Z0-9_.\-]+"
                placeholder="helpers.py"
              />
            </label>
            <button className="primary" disabled={busy}>
              创建文件
            </button>
          </form>
        </Modal>
      )}
    </section>
  )
}
export default function Plugins() {
  const plugins = useData('plugins')
  const [selected, select] = useState('')
  const [create, setCreate] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, Record<string, string>>>({})
  if (!plugins.data) return <Loading error={plugins.error} />
  const current = plugins.data.find((p) => p.id === selected) || plugins.data[0]
  function write(file: string, value?: string) {
    const id = current.id
    const next = { ...drafts[id] }
    if (value === undefined) delete next[file]
    else next[file] = value
    setDrafts({ ...drafts, [id]: next })
  }
  return (
    <>
      <PageTitle title="插件工作台" description="管理插件源码，校验通过后加载当前文件。">
        <button className="primary" onClick={() => setCreate(true)}>
          <Plus />
          新建插件
        </button>
      </PageTitle>
      {current ? (
        <div className="workspace">
          <aside className="panel">
            {plugins.data.map((p) => (
              <button key={p.id} aria-pressed={p === current} onClick={() => select(p.id)}>
                <Puzzle />
                <span>
                  {p.name}
                  <small>{p.id}</small>
                </span>
              </button>
            ))}
            <select aria-label="选择插件" value={current.id} onChange={(e) => select(e.target.value)}>
              {plugins.data.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </aside>
          <Editor
            key={current.id}
            plugin={current}
            drafts={drafts[current.id] || {}}
            write={write}
            removed={() => {
              const remaining = { ...drafts }
              delete remaining[current.id]
              setDrafts(remaining)
              select('')
            }}
          />
        </div>
      ) : (
        <div className="panel empty">暂无插件</div>
      )}
      {create && <NewPlugin close={() => setCreate(false)} select={select} />}
    </>
  )
}
