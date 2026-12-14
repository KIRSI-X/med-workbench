/**
 * 病历工作台：dsh 网页/桌面的浏览器端。
 * 在左侧栏「插件市场」下面加一栏，点开是同一个全局面板：病人库、共用模板库两个选项，
 * 读写的就是插件自己的数据目录（走 /local-med-workbench/api，读取无限制，写入只放同源）。
 * 这里手写成 dsh 认的 bundle 形式，不依赖构建工具。
 */
window.__ModuleLoader__.load({
  id: 'local-med-workbench',
  factory: require => {
    var module = { exports: {} }
    var exports = module.exports

    const React = require('react')
    const h = React.createElement

    const PANEL_ID = 'med-workbench'
    const API = '/local-med-workbench/api'

    // ---------- 小工具 ----------

    function pad2(n) { return String(n).padStart(2, '0') }

    function fmtTime(ms) {
      if (!ms) return ''
      const d = new Date(ms)
      if (Number.isNaN(d.getTime())) return ''
      return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
    }

    function patientTitle(p) {
      const bits = [p.name || '（未命名）']
      if (p.sex) bits.push(p.sex)
      if (p.age) bits.push(`${p.age}岁`)
      return bits.join(' · ')
    }

    function patientMeta(p) {
      return [p.dept, p.bed ? `${p.bed}床` : '', p.mrno ? `住院号 ${p.mrno}` : '', p.count ? `病程 ${p.count} 条` : '']
        .filter(Boolean).join(' · ')
    }

    async function postJson(path, body) {
      const res = await fetch(API + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body || {}),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error((data && data.error) || `保存失败（${res.status}）`)
      return data
    }

    // ---------- 取数 ----------

    function useApi(path, enabled) {
      const [state, setState] = React.useState({ loading: !!enabled, error: '', data: null })
      const [tick, setTick] = React.useState(0)
      React.useEffect(() => {
        if (!enabled) return undefined
        let alive = true
        const ctrl = new AbortController()
        setState(prev => ({ loading: true, error: '', data: prev.data }))
        fetch(API + path, { signal: ctrl.signal, headers: { accept: 'application/json' } })
          .then(r => r.json().catch(() => ({})).then(body => ({ ok: r.ok, status: r.status, body })))
          .then(({ ok, status, body }) => {
            if (!alive) return
            if (!ok) {
              const msg = (body && body.error) || (status === 403 ? '只允许在本机浏览器里使用' : `读取失败（${status}）`)
              setState({ loading: false, error: msg, data: null })
              return
            }
            setState({ loading: false, error: '', data: body })
          })
          .catch(err => {
            if (!alive || (err && err.name === 'AbortError')) return
            setState({ loading: false, error: `读不到数据：${(err && err.message) || '未知原因'}`, data: null })
          })
        return () => { alive = false; ctrl.abort() }
      }, [path, tick, enabled])
      return [state, () => setTick(t => t + 1)]
    }

    // ---------- 通用小组件 ----------

    function Loading({ text }) {
      return h('div', { className: 'lmw-hint' }, text || '正在读取…')
    }

    function ErrorBox({ text, onRetry }) {
      return h('div', { className: 'lmw-error' },
        h('div', { className: 'lmw-error-text' }, text),
        onRetry ? h('button', { className: 'lmw-btn', type: 'button', onClick: onRetry }, '重试') : null,
      )
    }

    function Empty({ title, text }) {
      return h('div', { className: 'lmw-empty' },
        h('div', { className: 'lmw-empty-title' }, title),
        h('div', { className: 'lmw-empty-text' }, text),
      )
    }

    function Field({ label, value }) {
      if (!value) return null
      return h('div', { className: 'lmw-field' },
        h('span', { className: 'lmw-field-label' }, label),
        h('span', { className: 'lmw-field-value' }, value),
      )
    }

    const PATIENT_FIELDS = [
      { key: 'name', label: '姓名', required: true, placeholder: '如：张三' },
      { key: 'sex', label: '性别', placeholder: '男 / 女' },
      { key: 'age', label: '年龄', placeholder: '如：46' },
      { key: 'dept', label: '科室', placeholder: '留空用默认科室' },
      { key: 'bed', label: '床号' },
      { key: 'mrno', label: '住院号' },
      { key: 'admit', label: '入院日期', placeholder: '2026-11-25' },
      { key: 'allergy', label: '过敏史', placeholder: '无 / 青霉素过敏' },
      { key: 'diagnosis', label: '主诊断', wide: true, placeholder: '如：慢性肾脏病5期' },
      { key: 'note', label: '重要提示', multiline: true, wide: true },
    ]

    function PatientForm({ initial, onCancel, onSaved }) {
      const seed = initial || {}
      const [values, setValues] = React.useState(() => {
        const v = {}
        for (const f of PATIENT_FIELDS) v[f.key] = String(seed[f.key] || '')
        return v
      })
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')

      function set(key, value) { setValues(prev => ({ ...prev, [key]: value })) }

      async function submit(event) {
        if (event) event.preventDefault()
        if (!String(values.name || '').trim() && !seed.id) { setError('请填写姓名'); return }
        setBusy(true); setError('')
        try {
          const body = { ...values }
          if (seed.id) body.id = seed.id
          const data = await postJson('/patient/save', body)
          setBusy(false)
          onSaved(data.id || seed.id || '')
        } catch (err) {
          setBusy(false)
          setError(String((err && err.message) || err))
        }
      }

      return h('form', { className: 'lmw-form', onSubmit: submit },
        h('div', { className: 'lmw-form-title' }, seed.id ? '修改病人档案' : '新建病人'),
        h('div', { className: 'lmw-form-grid' },
          PATIENT_FIELDS.map(f => h('label', {
            key: f.key,
            className: `lmw-form-item${f.wide ? ' lmw-form-wide' : ''}`,
          },
          h('span', { className: 'lmw-form-label' }, f.required ? `${f.label} *` : f.label),
          f.multiline
            ? h('textarea', {
              className: 'lmw-input lmw-textarea', rows: 3, value: values[f.key],
              onChange: e => set(f.key, e.target.value), placeholder: f.placeholder || '',
            })
            : h('input', {
              className: 'lmw-input', type: 'text', value: values[f.key],
              onChange: e => set(f.key, e.target.value), placeholder: f.placeholder || '',
            }),
          )),
        ),
        error ? h('div', { className: 'lmw-form-error' }, error) : null,
        h('div', { className: 'lmw-form-actions' },
          h('button', { className: 'lmw-btn lmw-btn-primary', type: 'submit', disabled: busy }, busy ? '保存中…' : '保存'),
          h('button', { className: 'lmw-btn', type: 'button', onClick: onCancel, disabled: busy }, '取消'),
        ),
      )
    }

    function TemplateForm({ initial, onCancel, onSaved }) {
      const seed = initial || {}
      const [label, setLabel] = React.useState(String(seed.label || ''))
      const [content, setContent] = React.useState(String(seed.content || ''))
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')

      async function submit(event) {
        if (event) event.preventDefault()
        if (!label.trim()) { setError('请填写模板名称'); return }
        if (!content.trim()) { setError('模板内容为空'); return }
        setBusy(true); setError('')
        try {
          const body = { label: label.trim(), content }
          if (seed.id) body.id = seed.id
          const data = await postJson('/template/save', body)
          setBusy(false)
          onSaved(data.id || seed.id || '')
        } catch (err) {
          setBusy(false)
          setError(String((err && err.message) || err))
        }
      }

      return h('form', { className: 'lmw-form', onSubmit: submit },
        h('div', { className: 'lmw-form-title' }, seed.id ? '修改模板' : '新建模板'),
        h('label', { className: 'lmw-form-item lmw-form-wide' },
          h('span', { className: 'lmw-form-label' }, '模板名称 *'),
          h('input', {
            className: 'lmw-input', type: 'text', value: label,
            onChange: e => setLabel(e.target.value), placeholder: '如：日常病程记录',
          }),
        ),
        h('label', { className: 'lmw-form-item lmw-form-wide' },
          h('span', { className: 'lmw-form-label' }, '模板内容 *'),
          h('textarea', {
            className: 'lmw-input lmw-textarea lmw-textarea-tall', value: content,
            onChange: e => setContent(e.target.value),
            placeholder: '用 {姓名}、{初步诊断} 这样的占位符，生成病历时会替换成病人资料。',
          }),
        ),
        error ? h('div', { className: 'lmw-form-error' }, error) : null,
        h('div', { className: 'lmw-form-actions' },
          h('button', { className: 'lmw-btn lmw-btn-primary', type: 'submit', disabled: busy }, busy ? '保存中…' : '保存'),
          h('button', { className: 'lmw-btn', type: 'button', onClick: onCancel, disabled: busy }, '取消'),
        ),
      )
    }

    // ---------- 病人库 ----------

    function PatientList() {
      const [state, reload] = useApi('/patients', true)
      const [openId, setOpenId] = React.useState('')
      const [creating, setCreating] = React.useState(false)

      const data = state.data
      const patients = (data && data.patients) || []

      function afterWrite(id) {
        setCreating(false)
        setOpenId(id || '')
        reload()
      }

      return h('div', { className: 'lmw-body' },
        h('div', { className: 'lmw-toolbar' },
          h('button', {
            className: 'lmw-btn lmw-btn-primary', type: 'button',
            onClick: () => { setCreating(true); setOpenId('') },
          }, creating ? '正在新建…' : '＋ 新建病人'),
          h('button', { className: 'lmw-btn', type: 'button', onClick: reload }, '刷新'),
        ),
        state.loading && !data ? h(Loading) : null,
        state.error ? h(ErrorBox, { text: state.error, onRetry: reload }) : null,
        creating
          ? h(PatientForm, {
            initial: null,
            onCancel: () => setCreating(false),
            onSaved: id => afterWrite(id),
          })
          : null,
        data && data.count === 0 && !creating
          ? h(Empty, { title: '还没有病人', text: '点上面「新建病人」填一份档案；也可以直接在对话里让我建档。' })
          : null,
        patients.length
          ? h('div', { className: 'lmw-grid' },
            patients.map(p => h('button', {
              key: p.id,
              type: 'button',
              className: `lmw-card${openId === p.id ? ' lmw-card-active' : ''}`,
              onClick: () => setOpenId(openId === p.id ? '' : p.id),
            },
            h('div', { className: 'lmw-card-top' },
              h('span', { className: 'lmw-card-title' }, patientTitle(p)),
              h('span', { className: 'lmw-card-time' }, fmtTime(p.updated)),
            ),
            patientMeta(p) ? h('div', { className: 'lmw-card-meta' }, patientMeta(p)) : null,
            p.diagnosis ? h('div', { className: 'lmw-card-diag' }, p.diagnosis) : null,
            )))
          : null,
        openId
          ? h(PatientDetail, { id: openId, onClose: () => setOpenId(''), onChanged: reload })
          : null,
        data
          ? h('div', { className: 'lmw-foot' }, `数据目录 ${data.root} · 共 ${data.count} 位病人`)
          : null,
      )
    }

    function PatientDetail({ id, onClose, onChanged }) {
      const [state, reload] = useApi(`/patient?id=${encodeURIComponent(id)}`, true)
      const [editing, setEditing] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')
      const p = state.data && state.data.patient

      async function remove() {
        if (!p) return
        if (typeof window !== 'undefined' && !window.confirm(`把 ${p.name} 的档案移入回收站？`)) return
        setBusy(true); setError('')
        try {
          await postJson('/patient/delete', { id })
          setBusy(false)
          onChanged()
          onClose()
        } catch (err) {
          setBusy(false)
          setError(String((err && err.message) || err))
        }
      }

      if (editing && p) {
        return h('div', { className: 'lmw-detail' },
          h(PatientForm, {
            initial: p,
            onCancel: () => setEditing(false),
            onSaved: () => { setEditing(false); reload(); onChanged() },
          }),
        )
      }

      return h('div', { className: 'lmw-detail' },
        h('div', { className: 'lmw-detail-head' },
          h('button', { className: 'lmw-link', type: 'button', onClick: onClose }, '‹ 返回病人库'),
          h('span', { className: 'lmw-detail-title' }, p ? patientTitle(p) : ''),
          h('span', { className: 'lmw-detail-actions' },
            h('button', { className: 'lmw-btn', type: 'button', onClick: () => setEditing(true), disabled: !p || busy }, '编辑'),
            h('button', { className: 'lmw-btn lmw-btn-danger', type: 'button', onClick: remove, disabled: !p || busy }, '删除'),
          ),
        ),
        state.loading && !p ? h(Loading) : null,
        state.error ? h(ErrorBox, { text: state.error, onRetry: reload }) : null,
        error ? h('div', { className: 'lmw-form-error' }, error) : null,
        p ? h('div', { className: 'lmw-detail-body' },
          h('div', { className: 'lmw-fields' },
            h(Field, { label: '科室', value: p.dept }),
            h(Field, { label: '床号', value: p.bed }),
            h(Field, { label: '住院号', value: p.mrno }),
            h(Field, { label: '入院日期', value: p.admit }),
            h(Field, { label: '过敏史', value: p.allergy }),
            h(Field, { label: '主诊断', value: p.diagnosis }),
            h(Field, { label: '重要提示', value: p.note }),
            h(Field, { label: '更新时间', value: fmtTime(p.updated) }),
          ),
          p.materials && p.materials.length
            ? h('section', { className: 'lmw-section' },
              h('div', { className: 'lmw-section-title' }, `素材 ${p.materials.length} 条`),
              p.materials.slice(0, 8).map((m, i) => h('div', { key: i, className: 'lmw-line' },
                h('span', { className: 'lmw-line-time' }, m.time),
                h('span', {}, `${m.kindLabel} · ${m.title}`),
              )),
            )
            : null,
          p.orders && p.orders.length
            ? h('section', { className: 'lmw-section' },
              h('div', { className: 'lmw-section-title' }, `医嘱 ${p.orders.length} 条`),
              p.orders.slice(0, 10).map((o, i) => h('div', { key: i, className: 'lmw-line' },
                h('span', { className: 'lmw-line-time' }, o.day || ''),
                h('span', {}, `${o.stopped ? '（已停）' : ''}${o.kind ? `[${o.kind}] ` : ''}${o.content}`),
              )),
            )
            : null,
          p.labs && p.labs.length
            ? h('section', { className: 'lmw-section' },
              h('div', { className: 'lmw-section-title' }, `检验检查 ${p.labs.length} 条`),
              p.labs.slice(0, 6).map((l, i) => h('div', { key: i, className: 'lmw-line' },
                h('span', { className: 'lmw-line-time' }, l.day || ''),
                h('span', {}, `${l.kind}：${l.items}`),
              )),
            )
            : null,
          h('section', { className: 'lmw-section' },
            h('div', { className: 'lmw-section-title' }, `病程记录 ${p.recordCount || 0} 段`),
            p.records
              ? h('pre', { className: 'lmw-pre' }, p.records)
              : h('div', { className: 'lmw-hint' }, '还没有病程记录。在对话里写一段就会追加到这里。'),
          ),
        ) : null,
      )
    }

    // ---------- 共用模板库 ----------

    function TemplateList() {
      const [state, reload] = useApi('/templates', true)
      const [openId, setOpenId] = React.useState('')
      const [creating, setCreating] = React.useState(false)
      const [editing, setEditing] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')
      const data = state.data
      const list = (data && data.templates) || []
      const open = list.find(t => t.id === openId)

      function afterWrite(id) {
        setCreating(false)
        setEditing(false)
        setOpenId(id || '')
        reload()
      }

      async function remove() {
        if (!open) return
        if (typeof window !== 'undefined' && !window.confirm(`删除模板「${open.label}」？`)) return
        setBusy(true); setError('')
        try {
          await postJson('/template/delete', { id: open.id })
          setBusy(false)
          setOpenId('')
          reload()
        } catch (err) {
          setBusy(false)
          setError(String((err && err.message) || err))
        }
      }

      return h('div', { className: 'lmw-body' },
        h('div', { className: 'lmw-toolbar' },
          h('button', {
            className: 'lmw-btn lmw-btn-primary', type: 'button',
            onClick: () => { setCreating(true); setEditing(false); setOpenId('') },
          }, '＋ 新建模板'),
          h('button', { className: 'lmw-btn', type: 'button', onClick: reload }, '刷新'),
        ),
        state.loading && !data ? h(Loading) : null,
        state.error ? h(ErrorBox, { text: state.error, onRetry: reload }) : null,
        creating
          ? h(TemplateForm, { initial: null, onCancel: () => setCreating(false), onSaved: id => afterWrite(id) })
          : null,
        data && data.count === 0 && !creating
          ? h(Empty, { title: '模板库是空的', text: '点上面「新建模板」写一份；也可以在对话里让我建，或恢复内置模板。' })
          : null,
        list.length
          ? h('div', { className: 'lmw-rows' },
            list.map(t => h('button', {
              key: t.id,
              type: 'button',
              className: `lmw-row${openId === t.id ? ' lmw-row-active' : ''}`,
              onClick: () => { setOpenId(openId === t.id ? '' : t.id); setEditing(false) },
            },
            h('span', { className: 'lmw-row-title' }, t.label),
            h('span', { className: 'lmw-row-meta' }, `${t.length} 字${t.updated ? ` · ${fmtTime(t.updated)}` : ''}${t.broken ? ' · 文件异常' : ''}`),
            )))
          : null,
        editing && open
          ? h('div', { className: 'lmw-detail' },
            h(TemplateForm, { initial: open, onCancel: () => setEditing(false), onSaved: id => afterWrite(id) }),
          )
          : null,
        !editing && open
          ? h('div', { className: 'lmw-detail' },
            h('div', { className: 'lmw-detail-head' },
              h('button', { className: 'lmw-link', type: 'button', onClick: () => setOpenId('') }, '‹ 收起'),
              h('span', { className: 'lmw-detail-title' }, open.label),
              h('span', { className: 'lmw-detail-actions' },
                h('button', { className: 'lmw-btn', type: 'button', onClick: () => setEditing(true), disabled: busy }, '编辑'),
                h('button', { className: 'lmw-btn lmw-btn-danger', type: 'button', onClick: remove, disabled: busy }, '删除'),
              ),
            ),
            error ? h('div', { className: 'lmw-form-error' }, error) : null,
            h('pre', { className: 'lmw-pre' }, open.content || '（空模板）'),
          )
          : null,
        data ? h('div', { className: 'lmw-foot' }, `共用模板 ${data.count} 个，所有病人共用`) : null,
      )
    }

    // ---------- 对话绑定 ----------

    function shortSid(sid) {
      const s = String(sid || '')
      if (s.length <= 12) return s
      return `${s.slice(0, 8)}…${s.slice(-4)}`
    }

    function BindingsTab() {
      const [state, reload] = useApi('/bindings', true)
      const [busy, setBusy] = React.useState('')
      const [error, setError] = React.useState('')
      const data = state.data
      const list = (data && data.bindings) || []

      async function unbind(sessionId) {
        if (typeof window !== 'undefined' && !window.confirm('解绑这个对话？解绑后那个对话要重新绑定病人才录入数据。')) return
        setBusy(sessionId); setError('')
        try {
          await postJson('/binding/delete', { sessionId })
          setBusy('')
          reload()
        } catch (err) {
          setBusy('')
          setError(String((err && err.message) || err))
        }
      }

      return h('div', { className: 'lmw-body' },
        h('div', { className: 'lmw-toolbar' },
          h('button', { className: 'lmw-btn', type: 'button', onClick: reload }, '刷新'),
        ),
        state.loading && !data ? h(Loading) : null,
        state.error ? h(ErrorBox, { text: state.error, onRetry: reload }) : null,
        error ? h('div', { className: 'lmw-form-error' }, error) : null,
        data && list.length === 0
          ? h(Empty, { title: '还没有对话绑定病人', text: '绑定要在对话里做：说「把张三绑到这个对话」，我就会绑定。这里只负责看和解绑。' })
          : null,
        list.length
          ? h('div', { className: 'lmw-rows' },
            list.map(b => h('div', { key: b.sessionId, className: 'lmw-row' },
              h('span', { className: 'lmw-row-title' }, b.name || (b.missing ? '（病人已不存在）' : b.patientId || '（空）')),
              h('span', { className: 'lmw-card-meta' }, [b.dept, b.diagnosis ? `诊断：${b.diagnosis}` : ''].filter(Boolean).join(' · ')),
              h('span', { className: 'lmw-row-meta' }, `会话 ${shortSid(b.sessionId)}`),
              h('button', {
                className: 'lmw-btn lmw-btn-danger', type: 'button', disabled: busy === b.sessionId,
                onClick: () => unbind(b.sessionId),
              }, '解绑'),
            )))
          : null,
        data ? h('div', { className: 'lmw-foot' }, `共 ${data.count} 个对话绑着病人；绑定记录存在 配置/会话绑定.json`) : null,
      )
    }

    // ---------- 设置 ----------

    function SettingsTab() {
      const [state, reload] = useApi('/config', true)
      const [dept, setDept] = React.useState('')
      const [doctor, setDoctor] = React.useState('')
      const [seeded, setSeeded] = React.useState(false)
      const [busy, setBusy] = React.useState('')
      const [error, setError] = React.useState('')
      const [toast, setToast] = React.useState('')
      const data = state.data

      React.useEffect(() => {
        if (!data || seeded) return
        setDept(data.department || '')
        setDoctor(data.doctor || '')
        setSeeded(true)
      }, [data, seeded])

      async function save() {
        setBusy('save'); setError(''); setToast('')
        try {
          await postJson('/config/save', { department: dept, doctor })
          setBusy(''); setToast('设置已保存')
          reload()
        } catch (err) { setBusy(''); setError(String((err && err.message) || err)) }
      }

      async function seed() {
        setBusy('seed'); setError(''); setToast('')
        try {
          const r = await postJson('/templates/seed', {})
          const added = (r && r.added) || []
          setBusy('')
          setToast(added.length ? `已写入内置模板：${added.join('、')}` : '四份内置模板都已经在了，没有重复写入')
          reload()
        } catch (err) { setBusy(''); setError(String((err && err.message) || err)) }
      }

      return h('div', { className: 'lmw-body' },
        state.loading && !data ? h(Loading) : null,
        state.error ? h(ErrorBox, { text: state.error, onRetry: reload }) : null,
        h('div', { className: 'lmw-form' },
          h('div', { className: 'lmw-form-title' }, '全局设置'),
          h('div', { className: 'lmw-form-grid' },
            h('div', { className: 'lmw-form-item' },
              h('span', { className: 'lmw-form-label' }, '默认科室'),
              h('input', {
                className: 'lmw-input', value: dept, placeholder: '如：肾内科',
                onChange: e => setDept(e.target.value),
              }),
            ),
            h('div', { className: 'lmw-form-item' },
              h('span', { className: 'lmw-form-label' }, '医师签名'),
              h('input', {
                className: 'lmw-input', value: doctor, placeholder: '留空则生成时写「待补充」',
                onChange: e => setDoctor(e.target.value),
              }),
            ),
          ),
          h('div', { className: 'lmw-form-actions' },
            h('button', { className: 'lmw-btn lmw-btn-primary', type: 'button', onClick: save, disabled: !!busy }, '保存设置'),
            h('button', { className: 'lmw-btn', type: 'button', onClick: seed, disabled: !!busy }, '写入内置模板'),
          ),
          error ? h('div', { className: 'lmw-form-error' }, error) : null,
          toast ? h('div', { className: 'lmw-hint' }, toast) : null,
        ),
        data
          ? h('div', { className: 'lmw-detail' },
            h('div', { className: 'lmw-detail-head' }, h('span', { className: 'lmw-detail-title' }, '这一本账')),
            h('div', { className: 'lmw-fields' },
              h(Field, { label: '数据目录', value: data.root }),
              h(Field, { label: '插件版本', value: data.version ? 'v' + data.version : '' }),
              h(Field, { label: '病人', value: `${data.patientCount} 位` }),
              h(Field, { label: '模板', value: `${data.templateCount} 份` }),
              h(Field, { label: '对话绑定', value: `${data.bindingCount} 个` }),
            ),
            h('div', { className: 'lmw-hint' }, '科室和签名写进 配置/config.json，工具、手机面板、这里改的是同一份。'),
          )
          : null,
        h('div', { className: 'lmw-foot' }, '想换数据目录：启动 DSH 前设置环境变量 DSH_MED_ROOT，重启生效；旧数据不会自动搬。'),
      )
    }

    // ---------- 面板页 ----------

    // ---------- 当前病历：网页端对应手机「病案」胶囊里的病历栏 ----------
    // 手机胶囊拿得到当前对话绑定的病人，网页端拿不到 sessionId，所以这里改成手动选病人。
    // 病历正文只在面板里读写，不进对话上下文。

    function RecordTab() {
      const [listState] = useApi('/patients', true)
      const patients = (listState.data && listState.data.patients) || []
      const [pid, setPid] = React.useState('')
      const [entries, setEntries] = React.useState(null)
      const [err, setErr] = React.useState('')
      const [tick, setTick] = React.useState(0)
      const [editing, setEditing] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [msg, setMsg] = React.useState('')
      const [qcText, setQcText] = React.useState('')
      const [qcBusy, setQcBusy] = React.useState(false)

      React.useEffect(() => {
        if (!pid && patients.length) setPid(String(patients[0].id || ''))
      }, [patients.length, pid])

      React.useEffect(() => {
        if (!pid) return undefined
        let alive = true
        fetch(`${API}/entries?patient=${encodeURIComponent(pid)}`, { headers: { accept: 'application/json' } })
          .then(r => r.json().catch(() => ({})).then(body => ({ ok: r.ok, body })))
          .then(({ ok, body }) => {
            if (!alive) return
            if (!ok) { setErr((body && body.error) || '读取失败'); setEntries([]); return }
            setErr('')
            setEntries(Array.isArray(body.entries) ? body.entries : [])
          })
          .catch(e => { if (alive) setErr(`读不到数据：${(e && e.message) || '未知原因'}`) })
        return () => { alive = false }
      }, [pid, tick])

      function switchPatient(next) {
        setPid(next)
        setEditing(null)
        setEntries(null)
        setMsg('')
        setQcText('')
      }

      function startNew() { setEditing({ key: 'new', label: '', content: '' }); setMsg('') }

      async function openEntry(id) {
        setMsg('')
        try {
          const res = await fetch(`${API}/entry?patient=${encodeURIComponent(pid)}&id=${encodeURIComponent(id)}`, { headers: { accept: 'application/json' } })
          const body = await res.json().catch(() => ({}))
          if (!res.ok) throw new Error((body && body.error) || '打不开这一条')
          setEditing({ key: id, label: String((body.entry && body.entry.label) || ''), content: String((body.entry && body.entry.content) || '') })
        } catch (e) { setMsg(String((e && e.message) || e)) }
      }

      function setField(key, value) { setEditing(prev => (prev ? { ...prev, [key]: value } : prev)) }

      async function saveEntry() {
        if (!editing) return
        if (!String(editing.content || '').trim()) { setMsg('正文是空的'); return }
        setBusy(true); setMsg('')
        try {
          const body = { patient: pid, content: editing.content }
          if (editing.key !== 'new') body.id = editing.key
          if (String(editing.label || '').trim()) body.label = String(editing.label).trim()
          const r = await postJson('/entry/save', body)
          setBusy(false)
          setMsg(`已存成一条：${r.label || '未命名'}`)
          setEditing(null)
          setQcText('')
          setTick(v => v + 1)
        } catch (e) { setBusy(false); setMsg(String((e && e.message) || e)) }
      }

      async function delEntry() {
        if (!editing || editing.key === 'new') return
        if (!window.confirm('删掉这一条？删了不能恢复。')) return
        setBusy(true); setMsg('')
        try {
          await postJson('/entry/delete', { patient: pid, id: editing.key })
          setBusy(false); setMsg('已删除这一条'); setEditing(null); setQcText('')
          setTick(v => v + 1)
        } catch (e) { setBusy(false); setMsg(String((e && e.message) || e)) }
      }

      async function runQC() {
        setQcBusy(true); setQcText('')
        try {
          const res = await fetch(`${API}/qc?patient=${encodeURIComponent(pid)}`, { headers: { accept: 'application/json' } })
          const body = await res.json().catch(() => ({}))
          if (!res.ok) throw new Error((body && body.error) || '质控失败')
          setQcText(String(body.text || ''))
        } catch (e) { setQcText(`质控失败：${(e && e.message) || '未知原因'}`) }
        setQcBusy(false)
      }

      if (listState.error) return h(ErrorBox, { text: listState.error })
      if (listState.loading && !patients.length) return h(Loading)

      return h('div', { className: 'lmw-body' },
        h('div', { className: 'lmw-form' },
          h('div', { className: 'lmw-form-title' }, '当前病历'),
          patients.length
            ? h('div', { className: 'lmw-form-grid' },
              h('label', { className: 'lmw-form-item' },
                h('span', { className: 'lmw-form-label' }, '选病人'),
                h('select', {
                  className: 'lmw-input', value: pid, onChange: e => switchPatient(e.target.value),
                }, patients.map(p => h('option', { key: p.id, value: p.id }, `${patientTitle(p)}${p.dept ? ` · ${p.dept}` : ''}`))),
                ),
              )
            : h(Empty, { title: '还没有病人', text: '先到「病人库」建一位病人，再回来写病历。' }),
          h('div', { className: 'lmw-hint' },
            '这里按你写的内容自动成条：第一行写「入院记录」「首次病程记录」「血液透析记录」这类标题，就能认出来；认不出就归到「其他记录」。条目按病历顺序和时间排。'),
          msg ? h('div', { className: 'lmw-hint' }, msg) : null,
          err ? h(ErrorBox, { text: err }) : null,
        ),

        editing
          ? h('div', { className: 'lmw-form' },
            h('div', { className: 'lmw-form-title' }, editing.key === 'new' ? '新建一条' : '编辑这一条'),
            h('label', { className: 'lmw-form-item' },
              h('span', { className: 'lmw-form-label' }, '类型（可留空，留空按正文第一行认）'),
              h('input', {
                className: 'lmw-input', type: 'text', value: editing.label,
                placeholder: '如：血液透析记录', onChange: e => setField('label', e.target.value),
              }),
            ),
            h('label', { className: 'lmw-form-item' },
              h('span', { className: 'lmw-form-label' }, '正文'),
              h('textarea', {
                className: 'lmw-input lmw-textarea lmw-textarea-tall', value: editing.content,
                placeholder: '第一行写标题，第二行起写内容；正文里写「记录时间：2026-12-07 08:00」方便算时限',
                onChange: e => setField('content', e.target.value),
              }),
            ),
            h('div', { className: 'lmw-form-actions' },
              h('button', { className: 'lmw-btn lmw-btn-primary', type: 'button', disabled: busy, onClick: saveEntry }, busy ? '保存中…' : '保存'),
              h('button', { className: 'lmw-btn', type: 'button', disabled: busy, onClick: () => { setEditing(null); setMsg('') } }, '取消'),
              editing.key !== 'new'
                ? h('button', { className: 'lmw-btn', type: 'button', disabled: busy, onClick: delEntry }, '删除这一条')
                : null,
            ),
          )
          : h('div', { className: 'lmw-form-actions' },
            h('button', { className: 'lmw-btn lmw-btn-primary', type: 'button', disabled: !pid, onClick: startNew }, '新建一条'),
          ),

        entries
          ? h('div', { className: 'lmw-detail' },
            h('div', { className: 'lmw-detail-head' },
              h('span', { className: 'lmw-detail-title' }, `当前病历（${entries.length} 条）`),
            ),
            entries.length
              ? h('div', { className: 'lmw-list' }, entries.map(e => h('button', {
                key: e.id, type: 'button', className: 'lmw-item lmw-item-btn',
                onClick: () => openEntry(e.id),
              },
              h('div', { className: 'lmw-item-title' }, e.label),
              h('div', { className: 'lmw-item-meta' }, `${e.day || ''} · ${e.chars || 0} 字 · 改于 ${fmtTime(e.updated)}`),
              )))
              : h('div', { className: 'lmw-hint' }, '还没有文书，点「新建一条」写第一份。'),
          )
          : null,

        pid
          ? h('div', { className: 'lmw-form' },
            h('div', { className: 'lmw-form-actions' },
              h('button', { className: 'lmw-btn', type: 'button', disabled: qcBusy, onClick: runQC }, qcBusy ? '质控中…' : '病例质控'),
            ),
            qcText
              ? h('pre', { className: 'lmw-qc' }, qcText)
              : h('div', { className: 'lmw-hint' }, '按下「病例质控」，按《安徽省病历质量评定标准（试行）》（皖卫医〔2018〕40 号）核一遍，结果显示在按钮下面。'),
          )
          : null,
      )
    }

    // ---------- 本对话病历：右侧栏页签 ----------
    // 这个组件挂在 session 作用域，能直接拿到 sessionId，所以认的就是「当前这条对话」绑定的病人，
    // 和手机端「病案」胶囊同源：绑同一位病人，读同一份 会话绑定.json / 病历文书.json。

    const RECORD_KIND = 'medRecords'
    const RECORD_TAB_ID = 'local-med-workbench/records'

    function SessionRecords({ sessionId }) {
      const [data, setData] = React.useState(null)
      const [err, setErr] = React.useState('')
      const [tick, setTick] = React.useState(0)
      const [editing, setEditing] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [msg, setMsg] = React.useState('')
      const [qcText, setQcText] = React.useState('')
      const [qcBusy, setQcBusy] = React.useState(false)
      const [picks, setPicks] = React.useState(null)
      const qcRef = React.useRef(null)

      // 提示条自己消失，免得「已存成一条」一直挂着像没生效
      React.useEffect(() => {
        if (!msg) return undefined
        const t = setTimeout(() => setMsg(''), 6000)
        return () => clearTimeout(t)
      }, [msg])

      // 质控结果在按钮下面，长面板里常常看不见，出来就滚过去
      React.useEffect(() => {
        if (qcText && qcRef.current && qcRef.current.scrollIntoView) {
          qcRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
        }
      }, [qcText])

      React.useEffect(() => {
        if (!sessionId) return undefined
        let alive = true
        setErr('')
        fetch(`${API}/session?session=${encodeURIComponent(sessionId)}`, { headers: { accept: 'application/json' } })
          .then(r => r.json().catch(() => ({})).then(body => ({ ok: r.ok, body })))
          .then(({ ok, body }) => {
            if (!alive) return
            if (!ok) { setErr((body && body.error) || '读取失败'); return }
            setData(body)
          })
          .catch(e => { if (alive) setErr(`读不到数据：${(e && e.message) || '未知原因'}`) })
        return () => { alive = false }
      }, [sessionId, tick])

      React.useEffect(() => {
        if (!data || data.bound) return
        let alive = true
        fetch(`${API}/patients`, { headers: { accept: 'application/json' } })
          .then(r => r.json().catch(() => ({})))
          .then(body => { if (alive) setPicks(Array.isArray(body.patients) ? body.patients : []) })
          .catch(() => { if (alive) setPicks([]) })
        return () => { alive = false }
      }, [data && data.bound, tick])

      async function bindTo(pid) {
        setBusy(true); setMsg('')
        try {
          await postJson('/session/bind', { session: sessionId, patient: pid })
          setBusy(false); setMsg('已绑定到这条对话'); setEditing(null); setQcText('')
          setTick(v => v + 1)
        } catch (e) { setBusy(false); setMsg(String((e && e.message) || e)) }
      }

      function startNew() { setEditing({ key: 'new', label: '', content: '' }); setMsg('') }

      function reload() { setData(null); setQcText(''); setEditing(null); setTick(v => v + 1) }

      async function unbind() {
        if (typeof window !== 'undefined' && !window.confirm('这条对话不再绑定这位病人？病历不会删，只是回到没绑定的状态。')) return
        setBusy(true); setMsg('')
        try {
          await postJson('/binding/delete', { sessionId })
          setBusy(false); setMsg('已解除绑定'); reload()
        } catch (e) { setBusy(false); setMsg(String((e && e.message) || e)) }
      }

      async function openEntry(id) {
        setMsg('')
        try {
          const res = await fetch(`${API}/entry?patient=${encodeURIComponent(data.bound)}&id=${encodeURIComponent(id)}`, { headers: { accept: 'application/json' } })
          const body = await res.json().catch(() => ({}))
          if (!res.ok) throw new Error((body && body.error) || '打不开这一条')
          setEditing({ key: id, label: String((body.entry && body.entry.label) || ''), content: String((body.entry && body.entry.content) || '') })
        } catch (e) { setMsg(String((e && e.message) || e)) }
      }

      function setField(key, value) { setEditing(prev => (prev ? { ...prev, [key]: value } : prev)) }

      async function saveEntry() {
        if (!editing) return
        if (!String(editing.content || '').trim()) { setMsg('正文是空的'); return }
        setBusy(true); setMsg('')
        try {
          const body = { patient: data.bound, content: editing.content }
          if (editing.key !== 'new') body.id = editing.key
          if (String(editing.label || '').trim()) body.label = String(editing.label).trim()
          const r = await postJson('/entry/save', body)
          setBusy(false)
          setMsg(`已存成一条：${r.label || '未命名'}`)
          setEditing(null); setQcText('')
          setTick(v => v + 1)
        } catch (e) { setBusy(false); setMsg(String((e && e.message) || e)) }
      }

      async function delEntry() {
        if (!editing || editing.key === 'new') return
        if (!window.confirm('删掉这一条？删了不能恢复。')) return
        setBusy(true); setMsg('')
        try {
          await postJson('/entry/delete', { patient: data.bound, id: editing.key })
          setBusy(false); setMsg('已删除这一条'); setEditing(null); setQcText('')
          setTick(v => v + 1)
        } catch (e) { setBusy(false); setMsg(String((e && e.message) || e)) }
      }

      async function runQC() {
        setQcBusy(true); setQcText('')
        try {
          const res = await fetch(`${API}/qc?patient=${encodeURIComponent(data.bound)}`, { headers: { accept: 'application/json' } })
          const body = await res.json().catch(() => ({}))
          if (!res.ok) throw new Error((body && body.error) || '质控失败')
          setQcText(String(body.text || ''))
        } catch (e) { setQcText(`质控失败：${(e && e.message) || '未知原因'}`) }
        setQcBusy(false)
      }

      if (!sessionId) return h('div', { className: 'lmw-panel' }, h('div', { className: 'lmw-hint' }, '没拿到当前对话，换一条对话再打开。'))
      if (err) return h('div', { className: 'lmw-panel' }, h(ErrorBox, { text: err }))
      if (!data) return h('div', { className: 'lmw-panel' }, h(Loading))

      const entries = data.entries || []

      return h('div', { className: 'lmw-panel' },
        data.patient
          ? h('div', { className: 'lmw-detail-head', style: { marginBottom: '10px' } },
            h('span', { className: 'lmw-detail-title' },
              `${data.patient.name || ''}${data.patient.sex ? ` · ${data.patient.sex}` : ''}${data.patient.age ? ` ${data.patient.age}岁` : ''}${data.patient.bed ? ` · ${data.patient.bed}床` : ''}`),
            data.patient.diagnosis ? h('div', { className: 'lmw-hint' }, data.patient.diagnosis) : null,
            h('div', { className: 'lmw-form-actions', style: { marginTop: '8px' } },
              h('button', { className: 'lmw-btn', type: 'button', disabled: busy, onClick: reload }, '刷新'),
              h('button', { className: 'lmw-btn', type: 'button', disabled: busy, onClick: unbind }, '换一位病人'),
            ),
          )
          : null,

        msg ? h('div', { className: 'lmw-hint' }, msg) : null,

        data.missing
          ? h('div', { className: 'lmw-hint' }, '这条对话绑的病人已经找不到了，重新选一位。')
          : null,

        !data.bound
          ? h('div', null,
            h('div', { className: 'lmw-hint' }, '这条对话还没绑病人，选一位就能看他的病历：'),
            picks === null ? h(Loading, { text: '正在读病人…' })
              : picks.length
                ? h('div', { className: 'lmw-list' }, picks.map(p => h('button', {
                  key: p.id, type: 'button', className: 'lmw-item lmw-item-btn', disabled: busy,
                  onClick: () => bindTo(p.id),
                },
                h('div', { className: 'lmw-item-title' }, patientTitle(p)),
                h('div', { className: 'lmw-item-meta' }, patientMeta(p)),
                )))
                : h('div', { className: 'lmw-hint' }, '还没有病人，先去左侧栏「病人库」建一位。'),
          )
          : h('div', null,
            h('div', { className: 'lmw-detail-head' },
              h('span', { className: 'lmw-detail-title' }, `本次住院病历（${entries.length} 条）`),
            ),
            h('div', { className: 'lmw-hint', style: { margin: '2px 0 8px' } },
              data.admission && data.admission.from
                ? `${data.admission.from} 入院${data.admission.to ? ` · ${data.admission.to} 出院` : '（未写出院日期）'}${data.collapsed ? `；另有 ${data.collapsed} 条重复（同类或同日）已只留最新一份` : ''}`
                : '病人档案里没写入院日期，先按全部记录显示；在「病人库」补上入院日期后会自动按本次住院取。',
            ),
            editing
              ? h('div', { className: 'lmw-form' },
                h('div', { className: 'lmw-form-title' }, editing.key === 'new' ? '新建一条' : '编辑这一条'),
                h('label', { className: 'lmw-form-item' },
                  h('span', { className: 'lmw-form-label' }, '类型（可留空，按正文第一行认）'),
                  h('input', {
                    className: 'lmw-input', type: 'text', value: editing.label,
                    placeholder: '如：血液透析记录', onChange: e => setField('label', e.target.value),
                  }),
                ),
                h('label', { className: 'lmw-form-item' },
                  h('span', { className: 'lmw-form-label' }, '正文'),
                  h('textarea', {
                    className: 'lmw-input lmw-textarea lmw-textarea-tall', value: editing.content,
                    placeholder: '第一行写标题；正文里写「记录时间：2026-12-07 08:00」方便算时限',
                    onChange: e => setField('content', e.target.value),
                  }),
                ),
                h('div', { className: 'lmw-form-actions' },
                  h('button', { className: 'lmw-btn lmw-btn-primary', type: 'button', disabled: busy, onClick: saveEntry }, busy ? '保存中…' : '保存'),
                  h('button', { className: 'lmw-btn', type: 'button', disabled: busy, onClick: () => { setEditing(null); setMsg('') } }, '取消'),
                  editing.key !== 'new'
                    ? h('button', { className: 'lmw-btn', type: 'button', disabled: busy, onClick: delEntry }, '删除这一条')
                    : null,
                ),
              )
              : h('div', { className: 'lmw-form-actions' },
                h('button', { className: 'lmw-btn lmw-btn-primary', type: 'button', disabled: busy, onClick: startNew }, '新建一条'),
              ),

            entries.length
              ? h('div', { className: 'lmw-list' }, entries.map(e => h('button', {
                key: e.id, type: 'button', className: 'lmw-item lmw-item-btn', onClick: () => openEntry(e.id),
              },
              h('div', { className: 'lmw-item-title' }, e.label),
              h('div', { className: 'lmw-item-meta' }, `${e.day || ''} · ${e.chars || 0} 字 · 改于 ${fmtTime(e.updated)}`),
              )))
              : h('div', { className: 'lmw-hint' }, '还没有文书，点「新建一条」写第一份。'),

            h('div', { className: 'lmw-form-actions', style: { marginTop: '14px' } },
              h('button', { className: 'lmw-btn', type: 'button', disabled: qcBusy, onClick: runQC }, qcBusy ? '质控中…' : '病例质控'),
            ),
            qcText
              ? h('pre', { className: 'lmw-qc', ref: qcRef }, qcText)
              : h('div', { className: 'lmw-hint' }, '按《安徽省病历质量评定标准（试行）》（皖卫医〔2018〕40 号）核一遍，结果显示在按钮下面。'),

            h('div', { className: 'lmw-hint', style: { marginTop: '12px' } },
              '这里和手机端「病案」胶囊读的是同一份数据；病历正文只在面板里走，不进对话，不占 token。'),
          ),
      )
    }

    const TABS = [
      { key: 'records', label: '当前病历' },
      { key: 'patients', label: '病人库' },
      { key: 'templates', label: '共用模板库' },
      { key: 'bindings', label: '对话绑定' },
      { key: 'settings', label: '设置' },
    ]

    function MedPanelPage() {
      const [tab, setTab] = React.useState('patients')
      const [cfg, setCfg] = React.useState(null)
      const [tick, setTick] = React.useState(0)

      React.useEffect(() => {
        let alive = true
        fetch(`${API}/config`, { headers: { accept: 'application/json' } })
          .then(r => (r.ok ? r.json() : null))
          .then(body => { if (alive && body) setCfg(body) })
          .catch(() => { })
        return () => { alive = false }
      }, [tick])

      let content = null
      if (tab === 'records') content = h(RecordTab, { key: 'r' })
      else if (tab === 'patients') content = h(PatientList, { key: 'p' })
      else if (tab === 'templates') content = h(TemplateList, { key: 't' })
      else if (tab === 'bindings') content = h(BindingsTab, { key: 'b' })
      else content = h(SettingsTab, { key: 's' })

      return h('div', { className: 'lmw-root' },
        h('div', { className: 'lmw-head' },
          h('div', null,
            h('h1', { className: 'lmw-title' }, '病历工作台'),
            h('div', { className: 'lmw-sub' },
              cfg ? `${cfg.department || '未设科室'}${cfg.doctor ? ` · ${cfg.doctor}` : ''}` : '本地病历数据',
            ),
          ),
        ),
        h('div', { className: 'lmw-tabs', role: 'tablist' },
          TABS.map(t => h('button', {
            key: t.key, type: 'button', role: 'tab', 'aria-selected': tab === t.key,
            className: `lmw-tab${tab === t.key ? ' lmw-tab-on' : ''}`,
            onClick: () => { setTab(t.key); setTick(v => v + 1) },
          }, t.label)),
        ),
        content,
      )
    }

    // ---------- 侧栏图标 ----------

    function MedPanelIcon(props) {
      const size = (props && props.size) || 16
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.3, 'aria-hidden': 'true',
        style: { display: 'block' },
      },
      h('rect', { x: 3, y: 1.6, width: 10, height: 12.8, rx: 1.6 }),
      h('path', { d: 'M5.6 5.2h4.8M5.6 7.6h4.8M5.6 10h3' }),
      )
    }

    // ---------- 样式 ----------

    const CSS = `
.lmw-root{display:flex;flex-direction:column;height:100%;min-height:0;box-sizing:border-box;padding-top:var(--dsh-frame-top-clearance,0px);color:inherit;font-size:14px;line-height:1.55}
.lmw-head{display:flex;align-items:flex-start;gap:16px;padding:16px 24px 6px}
.lmw-title{font-size:18px;font-weight:600;margin:0}
.lmw-sub{font-size:12px;opacity:.55;margin-top:4px;word-break:break-all}
.lmw-tabs{display:flex;gap:4px;padding:8px 24px 0}
.lmw-tab{font:inherit;font-size:13px;padding:6px 14px;border-radius:999px;border:1px solid transparent;background:transparent;color:inherit;opacity:.7;cursor:pointer}
.lmw-tab:hover{opacity:1;background:rgba(127,127,127,.1)}
.lmw-tab-on{opacity:1;border-color:var(--dsh-border-color,rgba(127,127,127,.35));background:rgba(127,127,127,.1)}
.lmw-body{flex:1;min-height:0;overflow:auto;padding:14px 24px 24px}
.lmw-toolbar{display:flex;gap:8px;margin-bottom:12px}
.lmw-hint{font-size:13px;opacity:.65;padding:6px 0}
.lmw-error{display:flex;align-items:center;gap:12px;padding:10px 12px;border-radius:10px;border:1px solid rgba(200,60,60,.45);background:rgba(200,60,60,.08);font-size:13px;margin-bottom:10px}
.lmw-error-text{flex:1}
.lmw-empty{padding:28px 4px;opacity:.8}
.lmw-empty-title{font-size:14px;font-weight:600;margin-bottom:4px}
.lmw-empty-text{font-size:13px;opacity:.7}
.lmw-btn{font:inherit;font-size:13px;padding:5px 12px;border-radius:8px;border:1px solid var(--dsh-border-color,rgba(127,127,127,.35));background:transparent;color:inherit;cursor:pointer}
.lmw-btn:hover{background:rgba(127,127,127,.12)}
.lmw-btn:disabled{opacity:.5;cursor:default}
.lmw-btn-primary{border-color:var(--dsh-accent-color,#4c7cf3);color:var(--dsh-accent-color,#4c7cf3)}
.lmw-btn-danger{border-color:rgba(200,60,60,.5);color:#c84a4a}
.lmw-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:10px}
.lmw-card{text-align:left;font:inherit;color:inherit;cursor:pointer;border:1px solid var(--dsh-border-color,rgba(127,127,127,.3));background:transparent;border-radius:12px;padding:10px 12px;display:flex;flex-direction:column;gap:4px}
.lmw-card:hover{background:rgba(127,127,127,.08)}
.lmw-card-active{border-color:var(--dsh-accent-color,#4c7cf3);background:rgba(76,124,243,.08)}
.lmw-card-top{display:flex;align-items:baseline;gap:8px}
.lmw-card-title{font-size:14px;font-weight:600}
.lmw-card-time{margin-left:auto;font-size:11px;opacity:.5}
.lmw-card-meta{font-size:12px;opacity:.7}
.lmw-card-diag{font-size:12px;opacity:.85}
.lmw-rows{display:flex;flex-direction:column;gap:6px}
.lmw-row{display:flex;align-items:baseline;gap:10px;text-align:left;font:inherit;color:inherit;cursor:pointer;border:1px solid var(--dsh-border-color,rgba(127,127,127,.28));background:transparent;border-radius:10px;padding:9px 12px}
.lmw-row:hover{background:rgba(127,127,127,.08)}
.lmw-row-active{border-color:var(--dsh-accent-color,#4c7cf3);background:rgba(76,124,243,.08)}
.lmw-row-title{font-size:14px;font-weight:600}
.lmw-row-meta{margin-left:auto;font-size:11px;opacity:.55}
.lmw-detail{margin-top:14px;border:1px solid var(--dsh-border-color,rgba(127,127,127,.3));border-radius:12px;padding:12px 14px}
.lmw-detail-head{display:flex;align-items:baseline;gap:12px;margin-bottom:8px}
.lmw-detail-actions{margin-left:auto;display:flex;gap:8px}
.lmw-link{font:inherit;font-size:12px;color:inherit;opacity:.7;background:none;border:0;cursor:pointer;padding:0}
.lmw-link:hover{opacity:1}
.lmw-detail-title{font-size:14px;font-weight:600}
.lmw-fields{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:6px 16px;margin-bottom:10px}
.lmw-field{display:flex;gap:8px;font-size:13px}
.lmw-field-label{opacity:.55;flex:none}
.lmw-field-value{word-break:break-all}
.lmw-section{margin-top:12px}
.lmw-section-title{font-size:13px;font-weight:600;opacity:.85;margin-bottom:6px}
.lmw-line{display:flex;gap:10px;font-size:12px;padding:2px 0}
.lmw-line-time{flex:none;opacity:.55;font-variant-numeric:tabular-nums}
.lmw-pre{margin:0;padding:10px 12px;border-radius:10px;background:rgba(127,127,127,.1);font-size:12.5px;line-height:1.7;white-space:pre-wrap;word-break:break-word;max-height:420px;overflow:auto;font-family:inherit}
.lmw-form{margin:0 0 14px}
.lmw-form-title{font-size:14px;font-weight:600;margin-bottom:10px}
.lmw-form-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:10px 14px}
.lmw-form-item{display:flex;flex-direction:column;gap:4px}
.lmw-form-wide{grid-column:1/-1}
.lmw-form-label{font-size:12px;opacity:.6}
.lmw-input{font:inherit;font-size:13px;color:inherit;background:rgba(127,127,127,.08);border:1px solid var(--dsh-border-color,rgba(127,127,127,.3));border-radius:8px;padding:6px 9px;outline:none}
.lmw-input:focus{border-color:var(--dsh-accent-color,#4c7cf3)}
.lmw-textarea{resize:vertical;min-height:64px;font-family:inherit}
.lmw-textarea-tall{min-height:clamp(220px,42vh,560px);resize:vertical}
.lmw-item-btn{font:inherit;text-align:left;width:100%;cursor:pointer}
.lmw-panel{padding:12px 14px;box-sizing:border-box;font-size:14px}
.lmw-head-btn{font:inherit;font-size:12.5px;line-height:1;padding:5px 10px;border-radius:8px;border:1px solid var(--dsh-border-color,rgba(127,127,127,.35));background:rgba(127,127,127,.08);color:inherit;cursor:pointer}
.lmw-head-btn:disabled{opacity:.5;cursor:default}
.lmw-qc{font:inherit;font-size:12.5px;line-height:1.6;white-space:pre-wrap;margin:8px 0 0;padding:10px 12px;border-radius:8px;background:rgba(127,127,127,.08);overflow:auto;max-height:360px}
.lmw-form-error{font-size:12px;color:#c84a4a;margin-top:8px}
.lmw-form-actions{display:flex;gap:8px;margin-top:10px}
.lmw-foot{margin-top:16px;font-size:11px;opacity:.45;word-break:break-all}
`

    function installStyle() {
      if (typeof document === 'undefined' || !document.head) return () => { }
      const el = document.createElement('style')
      el.setAttribute('data-local-med-workbench', '1')
      el.textContent = CSS
      document.head.appendChild(el)
      return () => { try { el.remove() } catch { } }
    }

    // ---------- 注册 ----------

    exports.apply = function apply(ctx) {
      ctx.effect(() => installStyle(), 'local-med-workbench: styles')
      // 全局面板：root 作用域 main 的 keyed slot，key 与侧栏项的 id 相同
      ctx.slots.inject('main', function* () {
        yield ctx.slots.register({ name: 'main', key: PANEL_ID }, MedPanelPage)
      })
      // 本对话病历：右侧栏页签 + 会话头部按钮。
      // 关键点：sidebarRight 必须在这里用 ctx.inject 拿，直接 ctx.sidebarRight 会报
      // "cannot get property sidebarRight without inject"。宿主没有右栏时整块跳过，不影响左侧栏。
      ctx.inject(['sidebarRightTabs', 'sidebarRight'], (inner) => {
        try {
          inner.effect(() => inner.sidebarRightTabs.register({
            id: RECORD_TAB_ID, kind: RECORD_KIND, priority: 'builtin', title: () => '病历',
          }), 'local-med-workbench: record tab type')
        } catch (e) { try { console.warn('[病历工作台] 右栏页签注册失败', e) } catch { } }
        ctx.slots.inject('sidebar.right.pane.tab', function* () {
          yield ctx.slots.register({ name: 'sidebar.right.pane.tab', key: RECORD_TAB_ID }, SessionRecords)
        })
        ctx.slots.inject('conversation.session.header.utilities', function* () {
          yield ctx.slots.register({
            name: 'conversation.session.header.utilities', id: 'med-records', order: 90, label: '病历',
          }, function RecordsButton({ sessionId }) {
            if (!sessionId) return null
            return h('button', {
              type: 'button', className: 'lmw-head-btn', title: '打开本对话病历（正文不进对话上下文）',
              onClick: () => {
                try { inner.sidebarRight.openTab(RECORD_KIND) } catch (e) { console.warn('[病历工作台] 打开右栏失败', e) }
              },
            }, '病历')
          })
        })
      })
      // 左侧栏里的一栏；order 9 让它排在「插件市场」之后、「自动化任务」之前
      ctx.slots.inject('sidebar.panellist', function* () {
        yield ctx.slots.register({
          name: 'sidebar.panellist', id: PANEL_ID, order: 9, label: '病历工作台',
        }, MedPanelIcon)
      })
    }

    exports.inject = ['slots']
    exports.PANEL_ID = PANEL_ID
    exports.TABS = TABS
    // 给离线测试用：单独渲染某一块，确认不会崩
    exports.__parts = { PatientList, TemplateList, BindingsTab, SettingsTab }

    return module.exports
  },
})
