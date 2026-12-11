import { useEffect, useState } from 'react'
import { useToast } from '../components/Toast'
import client from '../api/client'
import CostRegistry from '../components/expenses/CostRegistry'
import CostPerMeterReport from '../components/expenses/CostPerMeterReport'
import ExpenseStructure from '../components/expenses/ExpenseStructure'

interface ExpenseCategory { id: number; name: string; is_fixed: boolean; default_amount: number | null; sort_order: number; fixed_from?: string | null; fixed_until?: string | null }
interface MonthlyExpense { id: number; category_id: number; category_name: string; year_month: string; amount: number; comment: string }

export default function ExpensesPage() {
  const { showToast } = useToast()
  const now = new Date()
  const [yearMonth, setYearMonth] = useState(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`)
  const [categories, setCategories] = useState<ExpenseCategory[]>([])
  const [expenses, setExpenses] = useState<MonthlyExpense[]>([])
  /** ТЗ v2: два новых реестра и отчёт себестоимости рядом со старым помесячным учётом. */
  const [tab, setTab] = useState<'MONTHLY' | 'MATERIAL' | 'OTHER' | 'COST' | 'STRUCTURE'>('MATERIAL')
  const [newCatName, setNewCatName] = useState('')
  const [newCatFixed, setNewCatFixed] = useState(false)
  const [newCatDefault, setNewCatDefault] = useState('')

  const load = async () => {
    const [cats, exps] = await Promise.all([
      client.get<ExpenseCategory[]>('/api/expenses/categories').then(r => r.data),
      client.get<MonthlyExpense[]>(`/api/expenses?yearMonth=${yearMonth}`).then(r => r.data),
    ])
    setCategories(cats)
    setExpenses(exps)
  }
  useEffect(() => { void load() }, [yearMonth])

  const createCategory = async () => {
    if (!newCatName.trim()) return
    await client.post('/api/expenses/categories', {
      name: newCatName.trim(),
      is_fixed: newCatFixed,
      default_amount: newCatDefault ? Number(newCatDefault) : null,
    })
    setNewCatName(''); setNewCatFixed(false); setNewCatDefault(''); await load()
  }

  const upsert = async (categoryId: number, amount: string) => {
    if (!amount.trim()) return
    try {
      await client.post('/api/expenses', { category_id: categoryId, year_month: yearMonth, amount: Number(amount) })
      await load()
    } catch { showToast('Ошибка сохранения', 'error') }
  }

  // V14: переименовать категорию (предлагаем prompt — минимум UI). default_amount и is_fixed
  // сохраняем как было — переименование не должно их сбрасывать.
  // ПР-036: правка статьи — название и настройка регулярного расхода.
  const [editCat, setEditCat] = useState<ExpenseCategory | null>(null)
  const renameCategory = (cat: ExpenseCategory) => setEditCat({ ...cat })
  const saveCategory = async () => {
    if (!editCat || !editCat.name.trim()) return
    try {
      await client.put(`/api/expenses/categories/${editCat.id}`, {
        name: editCat.name.trim(), is_fixed: editCat.is_fixed,
        default_amount: editCat.is_fixed ? editCat.default_amount : null,
        fixed_from: editCat.is_fixed ? editCat.fixed_from || null : null,
        fixed_until: editCat.is_fixed ? editCat.fixed_until || null : null,
      })
      setEditCat(null)
      showToast('Статья сохранена', 'success'); await load()
    } catch { showToast('Ошибка сохранения статьи', 'error') }
  }

  // V14: удалить категорию (вместе со всеми её месячными суммами).
  const deleteCategory = async (cat: ExpenseCategory) => {
    if (!confirm(`Удалить категорию «${cat.name}»?\nВсе суммы по месяцам тоже удалятся.`)) return
    try {
      await client.delete(`/api/expenses/categories/${cat.id}`)
      showToast('Категория удалена', 'success'); await load()
    } catch { showToast('Ошибка удаления', 'error') }
  }

  const expenseMap = new Map(expenses.map(e => [e.category_id, e]))

  return (
    <div>
      <h1>Расходы</h1>
      {/* ТЗ v2: реестры затрат и себестоимость живут здесь же, рядом со старым
          помесячным учётом по категориям — он остаётся для отчёта P&L.
          Одну и ту же затрату вести в обоих местах нельзя: в себестоимость
          попадают только записи из реестров. */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
        {([
          ['MONTHLY', 'Месяц по категориям'],
          ['MATERIAL', 'Материальные закупки'],
          ['OTHER', 'Прочие затраты'],
          ['COST', 'Себестоимость'],
          ['STRUCTURE', 'Структура расходов'],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            className={tab === key ? 'btn-primary' : 'btn-secondary'}
            onClick={() => setTab(key)}
          >{label}</button>
        ))}
      </div>

      {tab === 'MATERIAL' && <CostRegistry kind="MATERIAL" categories={categories} />}
      {tab === 'OTHER' && <CostRegistry kind="OTHER" categories={categories} />}
      {tab === 'COST' && <CostPerMeterReport />}
      {tab === 'STRUCTURE' && <ExpenseStructure />}

      {tab === 'MONTHLY' && (
      <>
      <div style={{ display: 'flex', gap: 12, marginBottom: 16, alignItems: 'center' }}>
        <label>Месяц: <input type="month" value={yearMonth} onChange={e => setYearMonth(e.target.value)} /></label>
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <h3>Категории × месяц</h3>
        <table>
          <thead>
            <tr><th>Категория</th><th>Тип</th><th>Дефолт</th><th>Сумма за {yearMonth}</th><th style={{ width: 130 }}>Действия</th></tr>
          </thead>
          <tbody>
            {categories.map(cat => {
              const existing = expenseMap.get(cat.id)
              return (
                <tr key={cat.id}>
                  <td>{cat.name}</td>
                  <td>
                    {cat.is_fixed ? 'Регулярный' : 'Разовый'}
                    {cat.is_fixed && (cat.fixed_from || cat.fixed_until) && (
                      <div style={{ fontSize: 'var(--font-sm)', color: '#888' }}>
                        {cat.fixed_from ? `с ${cat.fixed_from.slice(0, 7)}` : ''} {cat.fixed_until ? `по ${cat.fixed_until.slice(0, 7)}` : ''}
                      </div>
                    )}
                  </td>
                  <td>{cat.default_amount != null ? Number(cat.default_amount).toLocaleString('ru') + ' ₽' : '—'}</td>
                  <td>
                    <ExpenseInput
                      initial={existing?.amount?.toString() ?? (cat.is_fixed && cat.default_amount ? cat.default_amount.toString() : '')}
                      onSave={v => upsert(cat.id, v)}
                    />
                  </td>
                  <td>
                    <button className="btn-secondary btn-sm" title="Переименовать" onClick={() => renameCategory(cat)} style={{ marginRight: 4 }}>&#9998;</button>
                    <button className="btn-danger btn-sm" title="Удалить категорию" onClick={() => deleteCategory(cat)}>&times;</button>
                  </td>
                </tr>
              )
            })}
            {categories.length === 0 && <tr><td colSpan={5} className="empty">Нет категорий</td></tr>}
          </tbody>
        </table>
      </div>

      {/* ПР-036: регулярная статья сама попадает в каждый месяц срока действия;
          сумму конкретного месяца (например, по счёту за свет) правят в таблице выше. */}
      {editCat && (
        <div className="card" style={{ marginBottom: 16 }}>
          <h3>Статья «{editCat.name}»</h3>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input value={editCat.name} onChange={e => setEditCat({ ...editCat, name: e.target.value })} style={{ flex: '1 1 200px' }} />
            <label style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
              <input type="checkbox" style={{ width: 'auto' }} checked={editCat.is_fixed} onChange={e => setEditCat({ ...editCat, is_fixed: e.target.checked })} />
              Регулярный ежемесячный
            </label>
            {editCat.is_fixed && (
              <>
                <input type="number" value={editCat.default_amount ?? ''} placeholder="Сумма в месяц" style={{ width: 140 }}
                       onChange={e => setEditCat({ ...editCat, default_amount: e.target.value ? Number(e.target.value) : null })} />
                <label>с <input type="month" value={editCat.fixed_from?.slice(0, 7) ?? ''}
                               onChange={e => setEditCat({ ...editCat, fixed_from: e.target.value ? `${e.target.value}-01` : null })} /></label>
                <label>по <input type="month" value={editCat.fixed_until?.slice(0, 7) ?? ''}
                                onChange={e => {
                                  const v = e.target.value
                                  if (!v) { setEditCat({ ...editCat, fixed_until: null }); return }
                                  const [y, m] = v.split('-').map(Number)
                                  setEditCat({ ...editCat, fixed_until: new Date(y, m, 0).toLocaleDateString('sv-SE') })
                                }} /></label>
              </>
            )}
            <button className="btn-primary" onClick={() => void saveCategory()}>Сохранить</button>
            <button className="btn-secondary" onClick={() => setEditCat(null)}>Отмена</button>
          </div>
          <div style={{ fontSize: 'var(--font-sm)', color: '#888', marginTop: 6 }}>
            Новая сумма действует на месяцы, которые ещё не появились. Чтобы приостановить — снимите флажок или укажите «по».
          </div>
        </div>
      )}

      <div className="card">
        <h3>+ Новая категория</h3>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input value={newCatName} onChange={e => setNewCatName(e.target.value)} placeholder="Название" style={{ flex: '1 1 200px' }} />
          <label style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <input type="checkbox" checked={newCatFixed} onChange={e => setNewCatFixed(e.target.checked)} /> Фиксированная
          </label>
          {newCatFixed && <input type="number" value={newCatDefault} onChange={e => setNewCatDefault(e.target.value)} placeholder="Дефолт" style={{ width: 120 }} />}
          <button className="btn-primary" onClick={createCategory}>Добавить</button>
        </div>
      </div>
      </>
      )}
    </div>
  )
}

function ExpenseInput({ initial, onSave }: { initial: string; onSave: (v: string) => void }) {
  const [val, setVal] = useState(initial)
  useEffect(() => setVal(initial), [initial])
  return (
    <input
      type="number" step="0.01" value={val}
      onChange={e => setVal(e.target.value)}
      onBlur={() => onSave(val)}
      onKeyDown={e => { if (e.key === 'Enter') onSave(val) }}
      style={{ width: 120, textAlign: 'right' }}
      placeholder="0"
    />
  )
}
