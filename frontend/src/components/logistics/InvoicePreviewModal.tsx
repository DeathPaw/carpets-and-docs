import { useEffect, useRef, useState } from 'react'
import { getOrderItems, getOrderModifiers } from '../../api/orders'
import { getAllOrderServices } from '../../api/services'
import { getCompanySettings } from '../../api/companySettings'
import { batchInvoicesHtml, buildInvoiceData, type InvoiceMode } from '../../print/printDocs'
import type { Order } from '../../types'

/**
 * ПР-031: накладные прямо из логистики — по одному заказу или все накладные
 * дня — с предварительным просмотром перед печатью. Форма та же, что в карточке
 * заказа: забор — накладная на приём, доставка — на выдачу; дата этапа берётся
 * из логистики (ПР-041).
 */
export interface InvoiceJob { order: Order; mode: InvoiceMode }

export default function InvoicePreviewModal({ jobs, title, onClose }: {
  jobs: InvoiceJob[]
  title: string
  onClose: () => void
}) {
  const [html, setHtml] = useState<string | null>(null)
  const [error, setError] = useState('')
  const frame = useRef<HTMLIFrameElement | null>(null)

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const company = await getCompanySettings()
        const list = await Promise.all(jobs.map(async ({ order, mode }) => {
          const [items, services, modifiers] = await Promise.all([
            getOrderItems(order.id),
            getAllOrderServices(order.id).catch(() => []),
            getOrderModifiers(order.id).catch(() => []),
          ])
          return { mode, data: buildInvoiceData(order, items, services as never, modifiers, mode) }
        }))
        if (alive) setHtml(batchInvoicesHtml(company, list))
      } catch {
        if (alive) setError('Не удалось подготовить накладные — попробуйте ещё раз')
      }
    })()
    return () => { alive = false }
  }, [jobs])

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}
           style={{ maxWidth: 900, width: '95vw', height: '90vh', display: 'flex', flexDirection: 'column' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <h2 style={{ margin: 0, flex: 1 }}>{title}</h2>
          <button className="btn-primary" disabled={!html}
                  onClick={() => frame.current?.contentWindow?.print()}>🖨 Печать</button>
          <button className="btn-secondary" onClick={onClose}>Закрыть</button>
        </div>
        {error && <div className="error-msg">{error}</div>}
        {!html && !error && <div className="loading">Готовлю накладные: {jobs.length} шт.…</div>}
        {html && (
          <iframe ref={frame} title="Предпросмотр накладных" srcDoc={html}
                  style={{ flex: 1, width: '100%', border: '1px solid #ddd', background: '#fff' }} />
        )}
      </div>
    </div>
  )
}
