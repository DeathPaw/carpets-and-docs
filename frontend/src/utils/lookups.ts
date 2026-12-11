import client from '../api/client'
import { CLIENT_SOURCE_LABELS, ORDER_REASON_LABELS } from '../constants/statuses'

/**
 * ПР-030: каналы привлечения и поводы обращения — из справочника на сервере.
 *
 * Списки по-прежнему лежат в CLIENT_SOURCE_LABELS / ORDER_REASON_LABELS (их
 * читают формы, отчёты и выгрузки), но при старте приложения перезаполняются
 * из базы: новые названия и варианты видны везде без правки кода. Выключенные
 * остаются в списках для подписи старых заказов, но в выпадающих списках
 * форм не предлагаются (activeEntries).
 */
export interface LookupValue {
  id: number
  kind: 'CLIENT_SOURCE' | 'ORDER_REASON'
  code: string
  name: string
  sort_order: number
  is_active: boolean
  requires_note: boolean
}

const inactive = new Set<string>()

const target = (kind: LookupValue['kind']) => kind === 'CLIENT_SOURCE' ? CLIENT_SOURCE_LABELS : ORDER_REASON_LABELS

export function applyLookups(values: LookupValue[]) {
  for (const kind of ['CLIENT_SOURCE', 'ORDER_REASON'] as const) {
    const list = values.filter(v => v.kind === kind)
    if (list.length === 0) continue
    const labels = target(kind)
    Object.keys(labels).forEach(k => delete labels[k])
    list.forEach(v => {
      labels[v.code] = v.name
      const key = `${kind}:${v.code}`
      if (v.is_active) inactive.delete(key); else inactive.add(key)
    })
  }
}

export async function loadLookups(): Promise<LookupValue[]> {
  const values = await client.get<LookupValue[]>('/api/lookups').then(r => r.data)
  applyLookups(values)
  return values
}

/** Варианты для выпадающего списка: только включённые плюс текущее значение (если выключено). */
export function activeEntries(kind: LookupValue['kind'], current?: string | null): [string, string][] {
  return Object.entries(target(kind)).filter(([code]) => !inactive.has(`${kind}:${code}`) || code === current)
}
