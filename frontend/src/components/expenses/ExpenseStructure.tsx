import { useEffect, useState } from 'react'
import client from '../../api/client'
import MonthRange, { useMonthRange } from './MonthRange'

/**
 * ПР-035: структура расходов по статьям за период — сумма, доля и помесячно.
 * Учитываются записи затрат, полученные закупки, помесячные (в т.ч. регулярные)
 * статьи и ФОТ — каждый расход один раз.
 */
interface CategoryRow { category: string; amount: number; percent: number; by_month: Record<string, number> }

const money = (n: number) => `${Number(n).toLocaleString('ru-RU', { maximumFractionDigits: 0 })} ₽`

export default function ExpenseStructure() {
  const range = useMonthRange(3)
  const [data, setData] = useState<{ months: string[]; categories: CategoryRow[]; total: number } | null>(null)
  const [err, setErr] = useState('')

  useEffect(() => {
    if (!range.from || !range.to || range.to < range.from) return
    client.get('/api/expenses/by-category', { params: { from: range.from, to: range.to } })
      .then(r => { setData(r.data); setErr('') })
      .catch(() => setErr('Не удалось загрузить структуру расходов'))
  }, [range.from, range.to])

  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>Структура расходов</h3>
      <MonthRange range={range} />
      {err && <div className="error-msg">{err}</div>}
      {data && (data.categories.length === 0 ? <div className="empty">Расходов за период нет</div> : (
        <div style={{ overflowX: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th>Статья</th><th style={{ minWidth: 200 }}>Доля</th><th style={{ textAlign: 'right' }}>Итого</th>
                {data.months.length > 1 && data.months.map(m => <th key={m} style={{ textAlign: 'right' }}>{m}</th>)}
              </tr>
            </thead>
            <tbody>
              {data.categories.map(c => (
                <tr key={c.category}>
                  <td>{c.category}</td>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <div style={{ height: 10, width: `${Math.max(1, Number(c.percent))}%`, maxWidth: 160, background: '#3498db', borderRadius: 3 }} />
                      <span>{Number(c.percent).toLocaleString('ru-RU')}%</span>
                    </div>
                  </td>
                  <td style={{ textAlign: 'right', fontWeight: 600 }}>{money(c.amount)}</td>
                  {data.months.length > 1 && data.months.map(m => (
                    <td key={m} style={{ textAlign: 'right' }}>{c.by_month[m] ? money(c.by_month[m]) : '—'}</td>
                  ))}
                </tr>
              ))}
              <tr>
                <td><b>Всего</b></td><td /><td style={{ textAlign: 'right' }}><b>{money(data.total)}</b></td>
                {data.months.length > 1 && data.months.map(m => (
                  <td key={m} style={{ textAlign: 'right' }}>
                    <b>{money(data.categories.reduce((s, c) => s + Number(c.by_month[m] ?? 0), 0))}</b>
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      ))}
    </div>
  )
}
