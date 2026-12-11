import { useState } from 'react'

/** Выбор периода из нескольких месяцев: пресеты 2/3/4/6/12 месяцев до текущего или свой диапазон. */
export function useMonthRange(defaultMonths = 6) {
  const cur = new Date().toLocaleDateString('sv-SE').slice(0, 7)
  const back = (n: number) => {
    const [y, m] = cur.split('-').map(Number)
    const d = new Date(y, m - 1 - (n - 1), 1)
    return d.toLocaleDateString('sv-SE').slice(0, 7)
  }
  const [from, setFrom] = useState(back(defaultMonths))
  const [to, setTo] = useState(cur)
  const preset = (n: number) => { setFrom(back(n)); setTo(cur) }
  return { from, to, setFrom, setTo, preset }
}

export default function MonthRange({ range }: { range: ReturnType<typeof useMonthRange> }) {
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
      <label>С <input type="month" value={range.from} onChange={e => range.setFrom(e.target.value)} /></label>
      <label>по <input type="month" value={range.to} onChange={e => range.setTo(e.target.value)} /></label>
      {[2, 3, 4, 6, 12].map(n => (
        <button key={n} className="btn-secondary btn-sm" onClick={() => range.preset(n)}>{n} мес.</button>
      ))}
    </div>
  )
}
