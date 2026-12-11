import { useEffect, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import client from '../../api/client'
import MonthRange, { useMonthRange } from './MonthRange'

/**
 * ПР-034: оборот, расходы и финансовый результат по месяцам.
 * Оборот — оплаченные заказы по дате оплаты минус возвраты; расходы — затраты,
 * закупки, помесячные статьи и ФОТ. Это финансовый результат по этой методике,
 * а не бухгалтерская чистая прибыль.
 */
interface MonthRow { month: string; revenue: number; refunds: number; payroll: number; other_expenses: number; expenses: number; result: number }

const money = (n: number) => `${Number(n).toLocaleString('ru-RU', { maximumFractionDigits: 0 })} ₽`

export default function FinanceByMonth() {
  const range = useMonthRange(6)
  const [data, setData] = useState<{ months: MonthRow[]; total_revenue: number; total_expenses: number; total_result: number } | null>(null)
  const [err, setErr] = useState('')

  useEffect(() => {
    if (!range.from || !range.to || range.to < range.from) return
    client.get('/api/expenses/summary', { params: { from: range.from, to: range.to } })
      .then(r => { setData(r.data); setErr('') })
      .catch(() => setErr('Не удалось загрузить сводку'))
  }, [range.from, range.to])

  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>Оборот, расходы и результат по месяцам</h3>
      <div style={{ fontSize: 'var(--font-sm)', color: 'var(--c-text-secondary)', marginBottom: 8 }}>
        Оборот — оплаченные заказы по дате оплаты за вычетом возвратов. Расходы — затраты и закупки
        (период делится по дням), помесячные статьи и ФОТ. Результат — разница, не бухгалтерская прибыль.
      </div>
      <MonthRange range={range} />
      {err && <div className="error-msg">{err}</div>}
      {data && (
        <>
          <div style={{ width: '100%', height: 260, marginBottom: 12 }}>
            <ResponsiveContainer>
              <BarChart data={data.months.map(m => ({ ...m, revenue: Number(m.revenue), expenses: Number(m.expenses), result: Number(m.result) }))}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="month" />
                <YAxis tickFormatter={v => `${Math.round(Number(v) / 1000)}к`} />
                <Tooltip formatter={v => money(Number(v ?? 0))} />
                <Legend />
                <Bar dataKey="revenue" name="Оборот" fill="#3498db" />
                <Bar dataKey="expenses" name="Расходы" fill="#e67e22" />
                <Bar dataKey="result" name="Результат" fill="#27ae60" />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <table>
            <thead>
              <tr>
                <th>Месяц</th><th style={{ textAlign: 'right' }}>Оборот</th><th style={{ textAlign: 'right' }}>в т.ч. возвраты</th>
                <th style={{ textAlign: 'right' }}>ФОТ</th><th style={{ textAlign: 'right' }}>Прочие расходы</th>
                <th style={{ textAlign: 'right' }}>Расходы всего</th><th style={{ textAlign: 'right' }}>Результат</th>
              </tr>
            </thead>
            <tbody>
              {data.months.map(m => (
                <tr key={m.month}>
                  <td>{m.month}</td>
                  <td style={{ textAlign: 'right' }}>{money(m.revenue)}</td>
                  <td style={{ textAlign: 'right', color: '#888' }}>{Number(m.refunds) ? `−${money(m.refunds)}` : '—'}</td>
                  <td style={{ textAlign: 'right' }}>{money(m.payroll)}</td>
                  <td style={{ textAlign: 'right' }}>{money(m.other_expenses)}</td>
                  <td style={{ textAlign: 'right' }}>{money(m.expenses)}</td>
                  <td style={{ textAlign: 'right', fontWeight: 700, color: Number(m.result) < 0 ? '#c0392b' : '#27ae60' }}>{money(m.result)}</td>
                </tr>
              ))}
              <tr>
                <td><b>Итого</b></td>
                <td style={{ textAlign: 'right' }}><b>{money(data.total_revenue)}</b></td>
                <td /><td /><td />
                <td style={{ textAlign: 'right' }}><b>{money(data.total_expenses)}</b></td>
                <td style={{ textAlign: 'right', color: Number(data.total_result) < 0 ? '#c0392b' : '#27ae60' }}><b>{money(data.total_result)}</b></td>
              </tr>
            </tbody>
          </table>
        </>
      )}
    </div>
  )
}
