import { useEffect, useMemo, useState } from 'react'
import { todayIso } from '../utils/format'
import client from '../api/client'
import { loadLookups, type LookupValue } from '../utils/lookups'
import { MODIFIER_KIND_LABELS, type ModifierKind, modifierText, isDiscount } from '../utils/modifiers'
import {
  getItemTypes, createItemType, updateItemType, deleteItemType,
  getPriceModifiers, createPriceModifier, updatePriceModifier, deletePriceModifier, type PriceModifierInput,
  getCancellationReasons, createCancellationReason, updateCancellationReason, deactivateCancellationReason,
} from '../api/references'
import {
  getSkus, createSku, updateSku, deleteSku, getSkuHistory,
  getSkuGroups, createSkuGroup, updateSkuGroup, deleteSkuGroup,
  getAttributeDefinitions, createAttributeDefinition, deleteAttributeDefinition,
} from '../api/sku'
import type { SkuRequest, SkuVersion } from '../api/sku'
import { getDistricts, createDistrict, updateDistrict, deleteDistrict } from '../api/districts'
import {
  getAllDeliverySlots, createDeliverySlot, updateDeliverySlot, deleteDeliverySlot,
  slotLabel, type DeliverySlot,
} from '../api/deliverySlots'
import {
  getAllBanners, createBanner, updateBanner, deleteBanner, type UpdateBanner,
} from '../api/updateBanners'
import { invalidateDistrictCache } from '../components/DistrictSelect'
import { useToast } from '../components/Toast'
import ConfirmModal from '../components/ConfirmModal'
import { getCompanySettings, updateCompanySettings, saveInvoiceBlocks, parseInvoiceBlocks, type CompanySettings, type InvoiceBlock } from '../api/companySettings'
import { printAcceptance, printIssue } from '../print/printDocs'
import type {
  ItemType, PriceModifier, District,
  Sku, SkuGroup, AttributeDefinition, SkuPricingType, CancellationReason,
} from '../types'

/**
 * V10: Справочники.
 *
 * <p>Раньше прайс-лист был 2D-таблицей (тип позиции × шаблон услуги). Теперь это плоский
 * каталог SKU: каждая «учётная единица» (например, «Стирка ковёр шерсть 5–10 кг»)
 * — отдельная запись с EAV-атрибутами (тип позиции, материал, диапазон веса и т.д.).
 *
 * <p>Поиск подходящего SKU для позиции выполняется через атрибуты — см.
 * {@code GET /api/skus/matching} (используется в форме заказа, не здесь).
 */

const PRICING_LABEL: Record<SkuPricingType, string> = {
  FIXED: 'Фикс.',
  BY_WEIGHT: 'По весу',
  BY_AREA: 'По площ.',
  BY_PERIMETER: 'По перим.',
  BY_LENGTH: 'По длине',
  BY_WIDTH: 'По ширине',
  BY_RUNNING_METERS: 'По пог. метру',
}

const PRICING_OPTIONS: { value: SkuPricingType; label: string }[] = [
  { value: 'FIXED', label: 'Фиксированная' },
  { value: 'BY_WEIGHT', label: 'По весу' },
  { value: 'BY_AREA', label: 'По площади' },
  { value: 'BY_PERIMETER', label: 'По периметру' },
  { value: 'BY_LENGTH', label: 'По длине' },
  { value: 'BY_WIDTH', label: 'По ширине' },
  { value: 'BY_RUNNING_METERS', label: 'По пог. метру' },
]

export default function ReferencesPage() {
  const { showToast } = useToast()
  const [confirmAction, setConfirmAction] = useState<{title: string, message: string, action: () => void, danger?: boolean} | null>(null)

  // --- Данные ---
  const [types, setTypes] = useState<ItemType[]>([])
  const [skus, setSkus] = useState<Sku[]>([])
  const [groups, setGroups] = useState<SkuGroup[]>([])
  const [attrs, setAttrs] = useState<AttributeDefinition[]>([])
  const [modifiers, setModifiers] = useState<PriceModifier[]>([])
  const [districts, setDistricts] = useState<District[]>([])
  const [slots, setSlots] = useState<DeliverySlot[]>([])
  const [banners, setBanners] = useState<UpdateBanner[]>([])
  /** Правка №3 (13.09): причины отмены заказа — владелец правит формулировки сам. */
  const [cancelReasons, setCancelReasons] = useState<CancellationReason[]>([])

  const load = async () => {
    const [ts, sks, gs, ads, mods, dists, slts, bnrs, crs] = await Promise.all([
      getItemTypes(), getSkus(), getSkuGroups(), getAttributeDefinitions(),
      getPriceModifiers(), getDistricts(false), getAllDeliverySlots(),
      getAllBanners().catch(() => [] as UpdateBanner[]),
      getCancellationReasons(false).catch(() => [] as CancellationReason[]),
    ])
    setCancelReasons(crs)
    setTypes(ts)
    setSkus(sks)
    setGroups(gs)
    setAttrs(ads)
    setModifiers(mods)
    setDistricts(dists)
    setSlots(slts)
    setBanners(bnrs)
  }
  useEffect(() => { void load() }, [])

  return (
    <div>
      <h1>Справочники</h1>

      <ItemTypesCard types={types} reload={load} setConfirm={setConfirmAction} showToast={showToast} />
      <SkuGroupsCard groups={groups} reload={load} setConfirm={setConfirmAction} showToast={showToast} />
      <AttributeDefinitionsCard attrs={attrs} reload={load} setConfirm={setConfirmAction} showToast={showToast} />
      <SkuCatalogCard
        skus={skus} groups={groups} attrs={attrs} types={types}
        reload={load} setConfirm={setConfirmAction} showToast={showToast}
      />
      <PriceModifiersCard modifiers={modifiers} reload={load} setConfirm={setConfirmAction} showToast={showToast} />
      <DeliverySlotsCard slots={slots} reload={load} setConfirm={setConfirmAction} showToast={showToast} />
      <DistrictsCard districts={districts} reload={load} setConfirm={setConfirmAction} showToast={showToast} />
      <CancellationReasonsCard reasons={cancelReasons} reload={load} setConfirm={setConfirmAction} showToast={showToast} />
      <LookupsCard kind="CLIENT_SOURCE" title="Каналы привлечения" showToast={showToast} />
      <LookupsCard kind="ORDER_REASON" title="Поводы обращения" showToast={showToast} />
      <CompanySettingsCard showToast={showToast} />
      <InvoiceBlocksCard showToast={showToast} />
      <UpdateBannersCard banners={banners} reload={load} setConfirm={setConfirmAction} showToast={showToast} />

      {confirmAction && (
        <ConfirmModal
          title={confirmAction.title}
          message={confirmAction.message}
          danger={confirmAction.danger}
          onConfirm={() => { setConfirmAction(null); confirmAction.action() }}
          onCancel={() => setConfirmAction(null)}
        />
      )}
    </div>
  )
}

type CardProps<T> = {
  reload: () => Promise<void>
  setConfirm: (c: {title: string, message: string, action: () => void, danger?: boolean}) => void
  showToast: (msg: string, kind?: 'success' | 'error' | 'warning') => void
} & T

// ============================================================================
// Типы позиций — теперь просто справочник имён. Авто-добавление вынесено в SKU.
// ============================================================================
function ItemTypesCard({ types, reload, setConfirm, showToast }: CardProps<{ types: ItemType[] }>) {
  const [newName, setNewName] = useState('')
  const [editId, setEditId] = useState<number | null>(null)
  const [editName, setEditName] = useState('')
  const [err, setErr] = useState('')

  const create = async () => {
    if (!newName.trim()) { setErr('Введите название'); return }
    try {
      await createItemType({ name: newName.trim() })
      setNewName(''); setErr(''); await reload()
    } catch { setErr('Ошибка создания') }
  }
  const save = async (id: number) => {
    if (!editName.trim()) return
    try {
      await updateItemType(id, { name: editName.trim() })
      setEditId(null); await reload()
    } catch (e: unknown) { showToast((e as any)?.response?.data?.message || 'Ошибка сохранения', 'error') }
  }
  const remove = (id: number) => setConfirm({
    title: 'Удалить тип позиции', message: 'Удалить тип позиции?', danger: true,
    action: async () => {
      try { await deleteItemType(id); await reload() }
      catch (e: unknown) { showToast((e as any)?.response?.data?.message || 'Ошибка удаления', 'error') }
    },
  })

  return (
    <div className="card">
      <h2>Типы позиций</h2>
      <div style={{ color: '#666', fontSize: 'var(--font-sm)', marginBottom: 8 }}>
        Категория вещи клиента (ковёр, тюль, плед…). Используется как один из атрибутов SKU.
      </div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
        <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="Название типа" style={{ flex: '1 1 200px' }} />
        <button className="btn-primary" onClick={create} style={{ whiteSpace: 'nowrap' }}>+ Добавить</button>
      </div>
      {err && <div className="error-msg" style={{ marginBottom: 8 }}>{err}</div>}
      <table>
        <thead><tr><th>#</th><th>Название</th><th>Действия</th></tr></thead>
        <tbody>
          {types.length === 0 ? (
            <tr><td colSpan={3} className="empty">Нет типов</td></tr>
          ) : types.map(t => (
            <tr key={t.id}>
              <td>{t.id}</td>
              <td>
                {editId === t.id
                  ? <input value={editName} onChange={e => setEditName(e.target.value)} />
                  : t.name}
              </td>
              <td>
                <div className="actions">
                  {editId === t.id ? (
                    <>
                      <button className="btn-success btn-sm" onClick={() => void save(t.id)}>✓</button>
                      <button className="btn-secondary btn-sm" onClick={() => setEditId(null)}>✕</button>
                    </>
                  ) : (
                    <>
                      <button className="btn-secondary btn-sm" onClick={() => { setEditId(t.id); setEditName(t.name) }}>✏️</button>
                      <button className="btn-danger btn-sm" onClick={() => remove(t.id)}>✕</button>
                    </>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ============================================================================
// Группы SKU — Чистка / Стирка / Доставка / …
// ============================================================================
function SkuGroupsCard({ groups, reload, setConfirm, showToast }: CardProps<{ groups: SkuGroup[] }>) {
  const [newName, setNewName] = useState('')
  const [editId, setEditId] = useState<number | null>(null)
  const [editName, setEditName] = useState('')
  const [err, setErr] = useState('')

  const create = async () => {
    if (!newName.trim()) { setErr('Введите название'); return }
    try {
      const maxSort = groups.reduce((m, g) => Math.max(m, g.sort_order), 0)
      await createSkuGroup({ name: newName.trim(), sort_order: maxSort + 10 })
      setNewName(''); setErr(''); await reload()
    } catch { setErr('Ошибка создания') }
  }
  const save = async (id: number) => {
    if (!editName.trim()) return
    try {
      const existing = groups.find(g => g.id === id)
      await updateSkuGroup(id, { name: editName.trim(), sort_order: existing?.sort_order ?? 0 })
      setEditId(null); await reload()
    } catch (e: unknown) { showToast((e as any)?.response?.data?.message || 'Ошибка сохранения', 'error') }
  }
  const remove = (id: number) => setConfirm({
    title: 'Удалить группу SKU', message: 'Удалить группу?', danger: true,
    action: async () => {
      try { await deleteSkuGroup(id); await reload() }
      catch (e: unknown) { showToast((e as any)?.response?.data?.message || 'Ошибка удаления (есть SKU в группе?)', 'error') }
    },
  })

  return (
    <div className="card">
      <h2>Группы SKU</h2>
      <div style={{ color: '#666', fontSize: 'var(--font-sm)', marginBottom: 8 }}>
        Логические группы каталога — Чистка, Стирка, Доставка и т.п. Удобно для группировки в интерфейсе.
      </div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
        <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="Название группы" style={{ flex: '1 1 200px' }} />
        <button className="btn-primary" onClick={create} style={{ whiteSpace: 'nowrap' }}>+ Добавить</button>
      </div>
      {err && <div className="error-msg" style={{ marginBottom: 8 }}>{err}</div>}
      <table>
        <thead><tr><th>#</th><th>Название</th><th>Действия</th></tr></thead>
        <tbody>
          {groups.length === 0 ? (
            <tr><td colSpan={3} className="empty">Нет групп</td></tr>
          ) : groups.map(g => (
            <tr key={g.id}>
              <td>{g.id}</td>
              <td>
                {editId === g.id
                  ? <input value={editName} onChange={e => setEditName(e.target.value)} />
                  : g.name}
              </td>
              <td>
                <div className="actions">
                  {editId === g.id ? (
                    <>
                      <button className="btn-success btn-sm" onClick={() => void save(g.id)}>✓</button>
                      <button className="btn-secondary btn-sm" onClick={() => setEditId(null)}>✕</button>
                    </>
                  ) : (
                    <>
                      <button className="btn-secondary btn-sm" onClick={() => { setEditId(g.id); setEditName(g.name) }}>✏️</button>
                      <button className="btn-danger btn-sm" onClick={() => remove(g.id)}>✕</button>
                    </>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ============================================================================
// Справочник атрибутов (ключи для EAV)
// ============================================================================
function AttributeDefinitionsCard({ attrs, reload, setConfirm, showToast }: CardProps<{ attrs: AttributeDefinition[] }>) {
  const [key, setKey] = useState('')
  const [label, setLabel] = useState('')
  const [valueType, setValueType] = useState<'NUMBER' | 'STRING' | 'REFERENCE_ITEM_TYPE'>('STRING')
  const [unit, setUnit] = useState('')
  const [err, setErr] = useState('')

  const create = async () => {
    if (!key.trim() || !label.trim()) { setErr('Заполните ключ и название'); return }
    try {
      const maxSort = attrs.reduce((m, a) => Math.max(m, a.sort_order), 0)
      await createAttributeDefinition({
        key: key.trim(), label: label.trim(), value_type: valueType,
        unit: unit.trim() || null, sort_order: maxSort + 10,
      })
      setKey(''); setLabel(''); setValueType('STRING'); setUnit(''); setErr(''); await reload()
    } catch (e: unknown) { setErr((e as any)?.response?.data?.message || 'Ошибка создания') }
  }
  const remove = (k: string) => setConfirm({
    title: 'Удалить атрибут', message: `Удалить атрибут «${k}»? У всех SKU значения этого атрибута будут потеряны.`, danger: true,
    action: async () => {
      try { await deleteAttributeDefinition(k); await reload() }
      catch (e: unknown) { showToast((e as any)?.response?.data?.message || 'Ошибка удаления', 'error') }
    },
  })

  return (
    <div className="card">
      <h2>Атрибуты SKU</h2>
      <div style={{ color: '#666', fontSize: 'var(--font-sm)', marginBottom: 8 }}>
        Ключи EAV-атрибутов SKU. Примеры: <code>material</code>, <code>weight_min</code>, <code>weight_max</code>,
        <code>item_type</code>. Тип значений — STRING/NUMBER/REFERENCE_ITEM_TYPE.
      </div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
        <input value={key} onChange={e => setKey(e.target.value)} placeholder="ключ (latin)" style={{ flex: '1 1 130px' }} />
        <input value={label} onChange={e => setLabel(e.target.value)} placeholder="Лейбл (рус.)" style={{ flex: '1 1 160px' }} />
        <select value={valueType} onChange={e => setValueType(e.target.value as any)} style={{ flex: '0 0 200px' }}>
          <option value="STRING">Строка</option>
          <option value="NUMBER">Число</option>
          <option value="REFERENCE_ITEM_TYPE">Ссылка на тип позиции</option>
        </select>
        <input value={unit} onChange={e => setUnit(e.target.value)} placeholder="ед. изм. (кг, м²…)" style={{ flex: '0 0 120px' }} />
        <button className="btn-primary" onClick={create} style={{ whiteSpace: 'nowrap' }}>+ Добавить</button>
      </div>
      {err && <div className="error-msg" style={{ marginBottom: 8 }}>{err}</div>}
      <table>
        <thead><tr><th>Ключ</th><th>Лейбл</th><th>Тип</th><th>Ед.</th><th>Действия</th></tr></thead>
        <tbody>
          {attrs.length === 0 ? (
            <tr><td colSpan={5} className="empty">Нет атрибутов</td></tr>
          ) : attrs.map(a => (
            <tr key={a.key}>
              <td><code>{a.key}</code></td>
              <td>{a.label}</td>
              <td>{a.value_type}</td>
              <td>{a.unit || '—'}</td>
              <td>
                <button className="btn-danger btn-sm" onClick={() => remove(a.key)}>✕</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ============================================================================
// Каталог SKU — главная таблица + редактор
// ============================================================================
function SkuCatalogCard({
  skus, groups, attrs, types, reload, setConfirm, showToast,
}: CardProps<{ skus: Sku[]; groups: SkuGroup[]; attrs: AttributeDefinition[]; types: ItemType[] }>) {
  const [filterGroup, setFilterGroup] = useState<number | ''>('')
  const [editingId, setEditingId] = useState<number | null>(null)
  const [creating, setCreating] = useState(false)

  const visibleSkus = useMemo(
    () => filterGroup === '' ? skus : skus.filter(s => s.group_id === filterGroup),
    [skus, filterGroup],
  )

  const remove = (id: number) => setConfirm({
    title: 'Удалить SKU', message: 'SKU будет помечен удалённым. Его нельзя будет выбрать в новых заказах, но в старых он останется.', danger: true,
    action: async () => {
      try { await deleteSku(id); await reload() }
      catch (e: unknown) { showToast((e as any)?.response?.data?.message || 'Ошибка удаления', 'error') }
    },
  })

  return (
    <div className="card">
      <h2>Каталог SKU</h2>
      <div style={{ color: '#666', fontSize: 'var(--font-sm)', marginBottom: 8 }}>
        Каждая запись — конкретная учётная единица: например, «Стирка ковёр шерсть 5–10 кг».
        Атрибуты задают, для каких позиций SKU подходит (используется в авто-подборе на форме заказа).
        История изменений каждой цены доступна через 🕒.
      </div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          Группа:
          <select value={filterGroup} onChange={e => setFilterGroup(e.target.value === '' ? '' : Number(e.target.value))}>
            <option value="">Все</option>
            {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        </label>
        <button className="btn-primary" onClick={() => setCreating(true)}>+ Новый SKU</button>
      </div>

      <table>
        <thead>
          <tr>
            <th>#</th><th>Группа</th><th>Название</th><th>Тип расчёта</th>
            <th>Цена / Себест.</th><th>Авто</th><th>Беспл. от</th><th>Атрибуты</th><th>Действия</th>
          </tr>
        </thead>
        <tbody>
          {visibleSkus.length === 0 ? (
            <tr><td colSpan={9} className="empty">Нет SKU</td></tr>
          ) : visibleSkus.map(s => (
            <tr key={s.id} style={{ opacity: s.is_deleted ? 0.4 : 1 }}>
              <td>
                {s.id}
                <SkuHistoryButton skuId={s.id} />
              </td>
              <td>{s.group_name || '—'}</td>
              <td>
                {s.name}
                {s.is_deleted && <span style={{ marginLeft: 6, color: '#c0392b', fontSize: 'var(--font-sm)' }}>(удалён)</span>}
              </td>
              <td>{PRICING_LABEL[s.pricing_type] || s.pricing_type}</td>
              <td>
                <div>{s.price != null ? Number(s.price).toFixed(2) + ' ₽' : '—'}</div>
                <div style={{ fontSize: 'var(--font-sm)', color: '#888' }}>
                  себ. {s.cost_price != null ? Number(s.cost_price).toFixed(2) : '—'}
                </div>
              </td>
              <td>{s.is_auto_add ? '✓' : '—'}</td>
              <td>{s.free_threshold != null ? `${s.free_threshold} ₽` : '—'}</td>
              <td style={{ fontSize: 'var(--font-sm)', color: '#555', maxWidth: 280 }}>
                {Object.entries(s.attributes).length === 0
                  ? <span style={{ color: '#aaa' }}>—</span>
                  : Object.entries(s.attributes).map(([k, vs]) => (
                      <div key={k}><strong>{k}</strong>: {vs.join(', ')}</div>
                    ))}
              </td>
              <td>
                <div className="actions">
                  <button className="btn-secondary btn-sm" onClick={() => setEditingId(s.id)}>✏️</button>
                  {!s.is_deleted && <button className="btn-danger btn-sm" onClick={() => remove(s.id)}>✕</button>}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {creating && (
        <SkuEditorModal
          mode="create"
          groups={groups} attrs={attrs} types={types}
          onClose={() => setCreating(false)}
          onSaved={async () => { setCreating(false); await reload() }}
          showToast={showToast}
        />
      )}
      {editingId != null && (() => {
        const sku = skus.find(s => s.id === editingId)
        if (!sku) return null
        return (
          <SkuEditorModal
            mode="edit"
            existing={sku}
            groups={groups} attrs={attrs} types={types}
            onClose={() => setEditingId(null)}
            onSaved={async () => { setEditingId(null); await reload() }}
            showToast={showToast}
          />
        )
      })()}
    </div>
  )
}

// ----------------------------------------------------------------------------
// История версий SKU — popover «🕒»
// ----------------------------------------------------------------------------
function SkuHistoryButton({ skuId }: { skuId: number }) {
  const [open, setOpen] = useState(false)
  const [history, setHistory] = useState<SkuVersion[] | null>(null)

  const toggle = async () => {
    if (open) { setOpen(false); return }
    setOpen(true)
    if (history === null) {
      try { setHistory(await getSkuHistory(skuId)) } catch { setHistory([]) }
    }
  }

  return (
    <>
      <button
        onClick={toggle}
        title="История изменений"
        style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '0 2px', marginLeft: 4, color: '#3498db' }}
      >🕒</button>
      {open && (
        // Раньше popover был position:absolute внутри <td>, из-за чего его обрезала
        // прокрутка таблицы. Перешли на центрированную модалку — она поверх всего,
        // прокручивается внутри себя и не ломается на узких экранах.
        <div className="modal-overlay" onClick={() => setOpen(false)}>
          <div
            className="modal"
            onClick={e => e.stopPropagation()}
            style={{ maxWidth: 480, maxHeight: '85vh', overflowY: 'auto' }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <h3 style={{ margin: 0 }}>История изменений SKU #{skuId}</h3>
              <button onClick={() => setOpen(false)} className="btn-secondary btn-sm">×</button>
            </div>
            {history === null ? <div style={{ color: '#888' }}>Загрузка…</div>
              : history.length === 0 ? <div style={{ color: '#95a5a6' }}>Изменений нет</div>
              : (
                <div style={{ fontSize: 'var(--font-sm)' }}>
                  {history.map(h => (
                    <div key={h.id} style={{ padding: '8px 0', borderBottom: '1px dashed #ecf0f1' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                        <strong>v{h.version_num}: {h.price == null ? '—' : Number(h.price).toFixed(2) + ' ₽'}</strong>
                        {h.cost_price != null && (<span style={{ color: '#7f8c8d' }}>себ. {Number(h.cost_price).toFixed(2)}</span>)}
                      </div>
                      <div style={{ color: '#7f8c8d' }}>{h.name} · {h.pricing_type}</div>
                      <div style={{ color: '#95a5a6', fontSize: 'var(--font-sm)' }}>
                        {new Date(h.valid_from).toLocaleString('ru')}{h.changed_by ? ' · ' + h.changed_by : ''}
                      </div>
                    </div>
                  ))}
                </div>
              )}
          </div>
        </div>
      )}
    </>
  )
}

// ----------------------------------------------------------------------------
// Модалка создания/редактирования SKU
// ----------------------------------------------------------------------------
function SkuEditorModal({
  mode, existing, groups, attrs, types, onClose, onSaved, showToast,
}: {
  mode: 'create' | 'edit'
  existing?: Sku
  groups: SkuGroup[]
  attrs: AttributeDefinition[]
  types: ItemType[]
  onClose: () => void
  onSaved: () => Promise<void>
  showToast: (msg: string, kind?: 'success' | 'error' | 'warning') => void
}) {
  const [groupId, setGroupId] = useState<number>(existing?.group_id ?? groups[0]?.id ?? 0)
  const [name, setName] = useState(existing?.name ?? '')
  const [pricingType, setPricingType] = useState<SkuPricingType>(existing?.pricing_type ?? 'FIXED')
  const [price, setPrice] = useState<string>(existing?.price?.toString() ?? '')
  const [costPrice, setCostPrice] = useState<string>(existing?.cost_price?.toString() ?? '')
  const [isAutoAdd, setIsAutoAdd] = useState<boolean>(existing?.is_auto_add ?? false)
  const [freeThreshold, setFreeThreshold] = useState<string>(existing?.free_threshold?.toString() ?? '')
  // V11 lifecycle
  const [autoCompleteOn, setAutoCompleteOn] = useState<string>(existing?.auto_complete_on_status ?? '')
  const [triggersStatus, setTriggersStatus] = useState<string>(existing?.triggers_order_status ?? '')
  const [excludeCalc, setExcludeCalc] = useState<boolean>(existing?.exclude_from_status_calc ?? false)
  const [attrValues, setAttrValues] = useState<Record<string, string[]>>(existing?.attributes ?? {})
  const [err, setErr] = useState('')
  const [saving, setSaving] = useState(false)

  const updateAttr = (key: string, idx: number, val: string) => {
    setAttrValues(prev => {
      const arr = [...(prev[key] || [])]
      arr[idx] = val
      return { ...prev, [key]: arr }
    })
  }
  const addAttrValue = (key: string) => {
    setAttrValues(prev => ({ ...prev, [key]: [...(prev[key] || []), ''] }))
  }
  const removeAttrValue = (key: string, idx: number) => {
    setAttrValues(prev => {
      const arr = (prev[key] || []).filter((_, i) => i !== idx)
      const next = { ...prev }
      if (arr.length === 0) delete next[key]
      else next[key] = arr
      return next
    })
  }

  const save = async () => {
    if (!name.trim()) { setErr('Введите название'); return }
    if (!groupId) { setErr('Выберите группу'); return }
    // Чистим пустые значения атрибутов
    const cleanedAttrs: Record<string, string[]> = {}
    for (const [k, vs] of Object.entries(attrValues)) {
      const filtered = vs.map(v => v.trim()).filter(v => v !== '')
      if (filtered.length > 0) cleanedAttrs[k] = filtered
    }
    const body: SkuRequest = {
      group_id: groupId,
      name: name.trim(),
      pricing_type: pricingType,
      price: price.trim() === '' ? null : Number(price),
      cost_price: costPrice.trim() === '' ? null : Number(costPrice),
      is_auto_add: isAutoAdd,
      free_threshold: freeThreshold.trim() === '' ? null : Number(freeThreshold),
      auto_complete_on_status: autoCompleteOn || null,
      triggers_order_status: triggersStatus || null,
      exclude_from_status_calc: excludeCalc,
      attributes: cleanedAttrs,
    }
    setSaving(true)
    try {
      if (mode === 'create') await createSku(body)
      else if (existing) await updateSku(existing.id, body)
      await onSaved()
    } catch (e: unknown) {
      const msg = (e as any)?.response?.data?.message || 'Ошибка сохранения'
      setErr(msg); showToast(msg, 'error')
    } finally { setSaving(false) }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal"
        onClick={e => e.stopPropagation()}
        style={{ maxWidth: 700, width: '92%', maxHeight: '90vh', overflowY: 'auto' }}
      >
        <h3>{mode === 'create' ? 'Новый SKU' : `Редактирование: ${existing?.name}`}</h3>

        <div className="form-group">
          <label>Группа</label>
          <select value={groupId} onChange={e => setGroupId(Number(e.target.value))}>
            {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        </div>

        <div className="form-group">
          <label>Название</label>
          <input value={name} onChange={e => setName(e.target.value)} placeholder="Например: Стирка ковёр шерсть 5–10 кг" />
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <div className="form-group" style={{ flex: 1 }}>
            <label>Тип расчёта</label>
            <select value={pricingType} onChange={e => setPricingType(e.target.value as SkuPricingType)}>
              {PRICING_OPTIONS.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
            </select>
          </div>
          <div className="form-group" style={{ flex: 1 }}>
            <label>Цена</label>
            <input type="number" step="0.01" value={price} onChange={e => setPrice(e.target.value)} placeholder="0.00" />
          </div>
          <div className="form-group" style={{ flex: 1 }}>
            <label>Себестоимость</label>
            <input type="number" step="0.01" value={costPrice} onChange={e => setCostPrice(e.target.value)} placeholder="0.00" />
          </div>
        </div>

        <div style={{ display: 'flex', gap: 16, alignItems: 'center', marginBottom: 12 }}>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
            <input type="checkbox" checked={isAutoAdd} onChange={e => setIsAutoAdd(e.target.checked)} />
            Авто-добавлять в каждый новый заказ
          </label>
          <div className="form-group" style={{ flex: '0 0 220px', marginBottom: 0 }}>
            <label>Бесплатно от (₽)</label>
            <input type="number" step="0.01" value={freeThreshold} onChange={e => setFreeThreshold(e.target.value)} placeholder="например, 4000" />
          </div>
        </div>

        {/* V11 lifecycle — видно только если auto-add включён */}
        {isAutoAdd && (
          <div style={{ border: '1px solid #ffeaa7', borderRadius: 6, padding: 12, marginBottom: 12, background: '#fffef5' }}>
            <div style={{ fontSize: 'var(--font-sm)', fontWeight: 600, color: '#f39c12', marginBottom: 8 }}>Lifecycle (авто-добавляемые SKU)</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <div className="form-group" style={{ flex: '1 1 200px', marginBottom: 0 }}>
                <label>Авто-завершить при статусе заказа</label>
                <select value={autoCompleteOn} onChange={e => setAutoCompleteOn(e.target.value)}>
                  <option value="">— нет —</option>
                  <option value="CREATED">Создан</option>
                  <option value="FOR_PICKUP">К забору</option>
                  <option value="IN_PROGRESS">В работе</option>
                  <option value="DONE">Готов</option>
                  <option value="DELIVERED">Доставлен</option>
                </select>
              </div>
              <div className="form-group" style={{ flex: '1 1 200px', marginBottom: 0 }}>
                <label>При завершении → статус заказа</label>
                <select value={triggersStatus} onChange={e => setTriggersStatus(e.target.value)}>
                  <option value="">— нет —</option>
                  <option value="CREATED">Создан</option>
                  <option value="FOR_PICKUP">К забору</option>
                  <option value="IN_PROGRESS">В работе</option>
                  <option value="DONE">Готов</option>
                  <option value="DELIVERED">Доставлен</option>
                </select>
              </div>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer', marginTop: 20 }}>
                <input type="checkbox" checked={excludeCalc} onChange={e => setExcludeCalc(e.target.checked)} />
                Не учитывать при вычислении статуса заказа
              </label>
            </div>
          </div>
        )}

        <div className="form-group">
          <label style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span>Атрибуты</span>
            <span style={{ fontSize: 'var(--font-sm)', color: '#888', fontWeight: 'normal' }}>
              Каждый атрибут может иметь несколько значений (диапазон, список типов)
            </span>
          </label>
          <div style={{ border: '1px solid #ecf0f1', borderRadius: 4, padding: 8 }}>
            {attrs.length === 0 && <div style={{ color: '#aaa' }}>Сначала добавьте атрибуты в справочнике</div>}
            {attrs.map(a => (
              <div key={a.key} style={{ marginBottom: 8, paddingBottom: 8, borderBottom: '1px dashed #ecf0f1' }}>
                <div style={{ fontSize: 'var(--font-sm)', fontWeight: 600, color: '#34495e' }}>
                  {a.label} <code style={{ fontSize: 'var(--font-sm)', color: '#7f8c8d' }}>{a.key}</code>
                  {a.unit && <span style={{ color: '#7f8c8d' }}> ({a.unit})</span>}
                </div>
                <div style={{ marginTop: 4 }}>
                  {(attrValues[a.key] || []).map((v, idx) => (
                    <div key={idx} style={{ display: 'flex', gap: 4, marginBottom: 4 }}>
                      {a.value_type === 'REFERENCE_ITEM_TYPE' ? (
                        <select
                          value={v}
                          onChange={e => updateAttr(a.key, idx, e.target.value)}
                          style={{ flex: 1 }}
                        >
                          <option value="">— выбрать тип —</option>
                          {types.map(t => <option key={t.id} value={String(t.id)}>{t.name}</option>)}
                        </select>
                      ) : (
                        <input
                          type={a.value_type === 'NUMBER' ? 'number' : 'text'}
                          step={a.value_type === 'NUMBER' ? '0.01' : undefined}
                          value={v}
                          onChange={e => updateAttr(a.key, idx, e.target.value)}
                          style={{ flex: 1 }}
                          placeholder={a.value_type === 'NUMBER' ? '0' : ''}
                        />
                      )}
                      <button className="btn-secondary btn-sm" type="button" onClick={() => removeAttrValue(a.key, idx)}>−</button>
                    </div>
                  ))}
                  <button className="btn-secondary btn-sm" type="button" onClick={() => addAttrValue(a.key)}>
                    + значение
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        {err && <div className="error-msg">{err}</div>}

        <div className="actions" style={{ justifyContent: 'flex-end' }}>
          <button className="btn-secondary" onClick={onClose} disabled={saving}>Отмена</button>
          <button className="btn-primary" onClick={save} disabled={saving}>
            {saving ? 'Сохранение…' : 'Сохранить'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ============================================================================
// Модификаторы цены (без изменений, перенесены как есть)
// ============================================================================
/**
 * Конструктор скидок и надбавок (ПР-004, ПР-018).
 *
 * У каждой скидки: тип (процент / фиксированная сумма / бесплатная доставка),
 * необязательный промокод, срок и лимит использований, и настройка
 * «закреплять за клиентом» — при первом применении к заказу скидка сама
 * попадает в карточку клиента (пенсионер, многодетные). Разовые скидки и
 * промокоды эту настройку обычно не включают.
 */
type ModForm = {
  name: string; kind: ModifierKind; percent: string; amount: string; promo_code: string
  auto_assign_to_client: boolean; valid_from: string; valid_to: string; usage_limit: string; is_active: boolean
}
const EMPTY_MOD: ModForm = {
  name: '', kind: 'PERCENT', percent: '', amount: '', promo_code: '', auto_assign_to_client: false,
  valid_from: '', valid_to: '', usage_limit: '', is_active: true,
}

function PriceModifiersCard({ modifiers, reload, setConfirm, showToast }: CardProps<{ modifiers: PriceModifier[] }>) {
  const [form, setForm] = useState<ModForm | null>(null)
  const [editId, setEditId] = useState<number | null>(null)
  const [err, setErr] = useState('')
  const set = (patch: Partial<ModForm>) => setForm(f => f ? { ...f, ...patch } : f)

  const openNew = () => { setEditId(null); setForm({ ...EMPTY_MOD }); setErr('') }
  const openEdit = (m: PriceModifier) => {
    setEditId(m.id); setErr('')
    setForm({
      name: m.name, kind: (m.kind ?? 'PERCENT') as ModifierKind, percent: String(m.percent ?? ''),
      amount: m.amount != null ? String(m.amount) : '', promo_code: m.promo_code ?? '',
      auto_assign_to_client: !!m.auto_assign_to_client, valid_from: m.valid_from ?? '', valid_to: m.valid_to ?? '',
      usage_limit: m.usage_limit != null ? String(m.usage_limit) : '', is_active: m.is_active !== false,
    })
  }

  const save = async () => {
    if (!form) return
    if (!form.name.trim()) { setErr('Введите название'); return }
    if (form.kind === 'PERCENT' && !form.percent) { setErr('Введите процент (минус — скидка, плюс — надбавка)'); return }
    if (form.kind === 'FIXED' && !form.amount) { setErr('Введите сумму скидки в рублях'); return }
    const data: PriceModifierInput = {
      name: form.name.trim(),
      kind: form.kind,
      percent: form.kind === 'PERCENT' ? Number(form.percent) : 0,
      amount: form.kind === 'FIXED' ? Number(form.amount) : null,
      promo_code: form.promo_code.trim() || null,
      auto_assign_to_client: form.auto_assign_to_client,
      valid_from: form.valid_from || null,
      valid_to: form.valid_to || null,
      usage_limit: form.usage_limit ? Number(form.usage_limit) : null,
      is_active: form.is_active,
    }
    try {
      if (editId) await updatePriceModifier(editId, data); else await createPriceModifier(data)
      setForm(null); setEditId(null); await reload()
    } catch (e: unknown) { setErr((e as any)?.response?.data?.message || 'Ошибка сохранения') }
  }
  const remove = (id: number) => setConfirm({
    title: 'Удалить скидку', message: 'Удалить? Если скидка уже применялась в заказах, её можно только выключить.', danger: true,
    action: async () => {
      try { await deletePriceModifier(id); await reload() }
      catch (e: unknown) { showToast((e as any)?.response?.data?.message || 'Ошибка удаления', 'error') }
    },
  })

  return (
    <div className="card">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0 }}>Скидки, надбавки и промокоды</h2>
        <button className="btn-primary" onClick={openNew}>+ Добавить</button>
      </div>
      {form && (
        <div style={{ border: '1px solid #e5e8e8', borderRadius: 6, padding: 12, margin: '12px 0', display: 'grid', gap: 10,
                      gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))' }}>
          <div className="form-group" style={{ marginBottom: 0, gridColumn: 'span 2' }}>
            <label>Название *</label>
            <input value={form.name} onChange={e => set({ name: e.target.value })} placeholder="Например: Пенсионер, Скидка за отзыв" />
          </div>
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label>Тип</label>
            <select value={form.kind} onChange={e => set({ kind: e.target.value as ModifierKind })}>
              {(Object.keys(MODIFIER_KIND_LABELS) as ModifierKind[]).map(k => <option key={k} value={k}>{MODIFIER_KIND_LABELS[k]}</option>)}
            </select>
          </div>
          {form.kind === 'PERCENT' && (
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Процент (−10 скидка, +25 надбавка) *</label>
              <input type="number" step="0.01" value={form.percent} onChange={e => set({ percent: e.target.value })} />
            </div>
          )}
          {form.kind === 'FIXED' && (
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Сумма скидки, ₽ *</label>
              <input type="number" step="1" min="1" value={form.amount} onChange={e => set({ amount: e.target.value })} />
            </div>
          )}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label>Промокод</label>
            <input value={form.promo_code} onChange={e => set({ promo_code: e.target.value.toUpperCase() })} placeholder="необязательно, например LETO" />
          </div>
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label>Действует с</label>
            <input type="date" value={form.valid_from} onChange={e => set({ valid_from: e.target.value })} />
          </div>
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label>Действует по</label>
            <input type="date" value={form.valid_to} onChange={e => set({ valid_to: e.target.value })} />
          </div>
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label>Лимит заказов</label>
            <input type="number" min="1" value={form.usage_limit} onChange={e => set({ usage_limit: e.target.value })} placeholder="без лимита" />
          </div>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center', gridColumn: 'span 2' }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={form.auto_assign_to_client}
                   onChange={e => set({ auto_assign_to_client: e.target.checked })} />
            Автоматически закреплять за клиентом при применении
            <span style={{ color: 'var(--c-text-secondary)', fontSize: 'var(--font-sm)' }}>(постоянные льготы)</span>
          </label>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={form.is_active} onChange={e => set({ is_active: e.target.checked })} />
            Включена
          </label>
          {err && <div className="error-msg" style={{ gridColumn: '1 / -1' }}>{err}</div>}
          <div style={{ gridColumn: '1 / -1', display: 'flex', gap: 8 }}>
            <button className="btn-success" onClick={() => void save()}>Сохранить</button>
            <button className="btn-secondary" onClick={() => { setForm(null); setEditId(null) }}>Отмена</button>
          </div>
        </div>
      )}
      <table>
        <thead><tr><th>Название</th><th>Размер</th><th>Промокод</th><th>Условия</th><th>За клиентом</th><th>Действия</th></tr></thead>
        <tbody>
          {modifiers.length === 0 ? (
            <tr><td colSpan={6} className="empty">Нет скидок</td></tr>
          ) : modifiers.map(m => (
            <tr key={m.id} style={{ opacity: m.is_active === false ? 0.5 : 1 }}>
              <td>{m.name}{m.is_active === false && <span style={{ color: '#888' }}> (выключена)</span>}</td>
              <td><span style={{ color: isDiscount(m) ? '#27ae60' : '#e74c3c', fontWeight: 600 }}>{modifierText(m)}</span></td>
              <td>{m.promo_code ? <code>{m.promo_code}</code> : '—'}</td>
              <td style={{ fontSize: 'var(--font-sm)', color: 'var(--c-text-secondary)' }}>
                {[
                  m.valid_from && `с ${new Date(m.valid_from).toLocaleDateString('ru')}`,
                  m.valid_to && `по ${new Date(m.valid_to).toLocaleDateString('ru')}`,
                  m.usage_limit != null && `лимит ${m.used_count ?? 0}/${m.usage_limit}`,
                ].filter(Boolean).join(', ') || `применена в ${m.used_count ?? 0} заказах`}
              </td>
              <td>{m.auto_assign_to_client ? 'автоматически' : 'вручную'}</td>
              <td>
                <div className="actions">
                  <button className="btn-secondary btn-sm" onClick={() => openEdit(m)}>✏️</button>
                  <button className="btn-danger btn-sm" onClick={() => remove(m.id)}>✕</button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ============================================================================
// Районы (без изменений)
// ============================================================================
function DistrictsCard({ districts, reload, setConfirm, showToast }: CardProps<{ districts: District[] }>) {
  const [newName, setNewName] = useState('')
  const [editId, setEditId] = useState<number | null>(null)
  const [editName, setEditName] = useState('')
  const [editActive, setEditActive] = useState(true)
  const [err, setErr] = useState('')

  const create = async () => {
    if (!newName.trim()) { setErr('Введите название района'); return }
    try {
      const maxSort = districts.reduce((m, d) => Math.max(m, d.sort_order), 0)
      await createDistrict({ name: newName.trim(), sort_order: maxSort + 10, is_active: true })
      setNewName(''); setErr(''); invalidateDistrictCache(); await reload()
    } catch (e: unknown) {
      setErr((e as any)?.response?.data?.message || 'Ошибка создания района')
    }
  }
  const save = async (id: number) => {
    if (!editName.trim()) return
    try {
      const existing = districts.find(d => d.id === id)
      await updateDistrict(id, {
        name: editName.trim(),
        sort_order: existing?.sort_order ?? 0,
        is_active: editActive,
      })
      setEditId(null); invalidateDistrictCache(); await reload()
    } catch (e: unknown) { showToast((e as any)?.response?.data?.message || 'Ошибка сохранения', 'error') }
  }
  const remove = (id: number) => setConfirm({
    title: 'Удалить район',
    message: 'Удалить район? У существующих заказов значение сохранится как текст, в новых записях его уже не будет.',
    danger: true,
    action: async () => {
      try { await deleteDistrict(id); invalidateDistrictCache(); await reload() }
      catch (e: unknown) { showToast((e as any)?.response?.data?.message || 'Ошибка удаления', 'error') }
    },
  })

  return (
    <div className="card">
      <h2>Районы</h2>
      <div style={{ color: '#666', fontSize: 'var(--font-sm)', marginBottom: 8 }}>
        Используются для выбора района в адресах клиентов и заказов.
      </div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
        <input
          value={newName} onChange={e => setNewName(e.target.value)}
          placeholder="Название района" style={{ flex: '1 1 200px' }}
          onKeyDown={e => { if (e.key === 'Enter') void create() }}
        />
        <button className="btn-primary" onClick={create} style={{ whiteSpace: 'nowrap' }}>+ Добавить</button>
      </div>
      {err && <div className="error-msg" style={{ marginBottom: 8 }}>{err}</div>}
      <table>
        <thead><tr><th>#</th><th>Название</th><th>Активен</th><th>Действия</th></tr></thead>
        <tbody>
          {districts.length === 0 ? (
            <tr><td colSpan={4} className="empty">Нет районов</td></tr>
          ) : districts.map(d => (
            <tr key={d.id} style={{ opacity: d.is_active ? 1 : 0.5 }}>
              <td>{d.id}</td>
              <td>
                {editId === d.id
                  ? <input value={editName} onChange={e => setEditName(e.target.value)} />
                  : d.name}
              </td>
              <td>
                {editId === d.id
                  ? <input type="checkbox" checked={editActive} onChange={e => setEditActive(e.target.checked)} />
                  : (d.is_active ? '✓' : '—')}
              </td>
              <td>
                <div className="actions">
                  {editId === d.id ? (
                    <>
                      <button className="btn-success btn-sm" onClick={() => void save(d.id)}>✓</button>
                      <button className="btn-secondary btn-sm" onClick={() => setEditId(null)}>✕</button>
                    </>
                  ) : (
                    <>
                      <button className="btn-secondary btn-sm" onClick={() => {
                        setEditId(d.id); setEditName(d.name); setEditActive(d.is_active)
                      }}>✏️</button>
                      <button className="btn-danger btn-sm" onClick={() => remove(d.id)}>✕</button>
                    </>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ============================================================================
// Причины отмены заказа (правка №3 от 13.09).
//
// При отмене оператор выбирает причину отсюда — свободный текст в аналитику
// не годился. Причины не удаляются, а скрываются: на них ссылаются уже
// отменённые заказы, и статистика прошлых периодов не должна терять строки.
// ============================================================================

function CancellationReasonsCard({ reasons, reload, setConfirm, showToast }: CardProps<{ reasons: CancellationReason[] }>) {
  const [newName, setNewName] = useState('')
  const [editId, setEditId] = useState<number | null>(null)
  const [editName, setEditName] = useState('')
  const [editActive, setEditActive] = useState(true)
  const [editNote, setEditNote] = useState(false)
  const [err, setErr] = useState('')

  const create = async () => {
    if (!newName.trim()) { setErr('Введите формулировку причины'); return }
    try {
      const maxSort = reasons.reduce((m, r) => Math.max(m, r.sort_order), 0)
      await createCancellationReason({ name: newName.trim(), sort_order: maxSort + 10, is_active: true })
      setNewName(''); setErr(''); await reload()
    } catch (e: unknown) {
      setErr((e as any)?.response?.data?.message || 'Ошибка создания причины')
    }
  }
  const save = async (id: number) => {
    if (!editName.trim()) return
    try {
      const existing = reasons.find(r => r.id === id)
      await updateCancellationReason(id, {
        name: editName.trim(),
        requires_note: editNote,
        sort_order: existing?.sort_order ?? 0,
        is_active: editActive,
      })
      setEditId(null); await reload()
    } catch (e: unknown) { showToast((e as any)?.response?.data?.message || 'Ошибка сохранения', 'error') }
  }
  const hide = (id: number) => setConfirm({
    title: 'Скрыть причину',
    message: 'Причина исчезнет из списка при отмене заказа. В уже отменённых заказах и в статистике она останется.',
    danger: true,
    action: async () => {
      try { await deactivateCancellationReason(id); await reload() }
      catch (e: unknown) { showToast((e as any)?.response?.data?.message || 'Ошибка', 'error') }
    },
  })

  return (
    <div className="card">
      <h2>Причины отмены заказа</h2>
      <div style={{ color: '#666', fontSize: 'var(--font-sm)', marginBottom: 8 }}>
        Оператор выбирает причину при отмене заказа. «Нужно уточнение» — к выбору
        обязательно дописать текст (как у «Другой причины»).
      </div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
        <input
          value={newName} onChange={e => setNewName(e.target.value)}
          placeholder="Формулировка причины" style={{ flex: '1 1 260px' }}
          onKeyDown={e => { if (e.key === 'Enter') void create() }}
        />
        <button className="btn-primary" onClick={create} style={{ whiteSpace: 'nowrap' }}>+ Добавить</button>
      </div>
      {err && <div className="error-msg" style={{ marginBottom: 8 }}>{err}</div>}
      <table>
        <thead>
          <tr><th>#</th><th>Причина</th><th>Нужно уточнение</th><th>Активна</th><th>Действия</th></tr>
        </thead>
        <tbody>
          {reasons.length === 0 ? (
            <tr><td colSpan={5} className="empty">Нет причин</td></tr>
          ) : reasons.map(r => (
            <tr key={r.id} style={{ opacity: r.is_active ? 1 : 0.5 }}>
              <td>{r.id}</td>
              <td>
                {editId === r.id
                  ? <input value={editName} onChange={e => setEditName(e.target.value)} style={{ width: '100%' }} />
                  : r.name}
              </td>
              <td>
                {editId === r.id
                  ? <input type="checkbox" checked={editNote} onChange={e => setEditNote(e.target.checked)} />
                  : (r.requires_note ? '✓' : '—')}
              </td>
              <td>
                {editId === r.id
                  ? <input type="checkbox" checked={editActive} onChange={e => setEditActive(e.target.checked)} />
                  : (r.is_active ? '✓' : '—')}
              </td>
              <td>
                <div className="actions">
                  {editId === r.id ? (
                    <>
                      <button className="btn-success btn-sm" onClick={() => void save(r.id)}>✓</button>
                      <button className="btn-secondary btn-sm" onClick={() => setEditId(null)}>✕</button>
                    </>
                  ) : (
                    <>
                      <button className="btn-secondary btn-sm" onClick={() => {
                        setEditId(r.id); setEditName(r.name)
                        setEditActive(r.is_active); setEditNote(r.requires_note)
                      }}>✏️</button>
                      {r.is_active && (
                        <button className="btn-danger btn-sm" title="Скрыть" onClick={() => hide(r.id)}>✕</button>
                      )}
                    </>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ============================================================================
// Слоты доставки — шаблон рабочего времени на каждый день недели (правка №4).
// ============================================================================

const DOW_NAMES = ['Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота']
/** Порядок показа: с понедельника, воскресенье последним. */
const DOW_ORDER = [1, 2, 3, 4, 5, 6, 0]

function DeliverySlotsCard({ slots, reload, setConfirm, showToast }: CardProps<{ slots: DeliverySlot[] }>) {
  // Форма добавления привязана к дню недели: у каждого дня своя строка ввода.
  const [addFor, setAddFor] = useState<number | null>(null)
  const [start, setStart] = useState('17:00')
  const [end, setEnd] = useState('20:30')
  // «Точное время» — слот без конца интервала, доставка строго к указанному часу.
  const [exact, setExact] = useState(false)
  const [label, setLabel] = useState('')
  const [err, setErr] = useState('')

  const resetForm = () => { setStart('17:00'); setEnd('20:30'); setExact(false); setLabel(''); setErr('') }

  const create = async (dow: number) => {
    const s = start.trim()
    if (!/^\d{2}:\d{2}$/.test(s)) { setErr('Время начала — в формате ЧЧ:ММ'); return }
    if (!exact && !/^\d{2}:\d{2}$/.test(end.trim())) { setErr('Время окончания — в формате ЧЧ:ММ'); return }
    if (!exact && end.trim() <= s) { setErr('Окончание должно быть позже начала'); return }
    try {
      const maxSort = slots.filter(x => x.day_of_week === dow)
        .reduce((m, x) => Math.max(m, x.sort_order), 0)
      await createDeliverySlot({
        day_of_week: dow,
        start_time: s,
        // Пустая строка на бэке превращается в NULL (NULLIF) = точное время.
        end_time: exact ? '' : end.trim(),
        label: label.trim() || null,
        is_active: true,
        sort_order: maxSort + 1,
      })
      setAddFor(null); resetForm(); await reload()
    } catch (e: unknown) {
      setErr((e as any)?.response?.data?.message || 'Не удалось добавить слот')
    }
  }

  const toggleActive = async (slot: DeliverySlot) => {
    try {
      await updateDeliverySlot(slot.id, { ...slot, end_time: slot.end_time ?? '', is_active: !slot.is_active })
      await reload()
    } catch (e: unknown) {
      showToast((e as any)?.response?.data?.message || 'Ошибка сохранения', 'error')
    }
  }

  const remove = (slot: DeliverySlot) => setConfirm({
    title: 'Удалить слот',
    message: `Удалить слот ${slotLabel(slot)} (${DOW_NAMES[slot.day_of_week]})? `
      + 'У заказов, уже назначенных на этот слот, время сохранится — они просто попадут в «Без слота» на доске логистики.',
    danger: true,
    action: async () => {
      try { await deleteDeliverySlot(slot.id); await reload() }
      catch (e: unknown) { showToast((e as any)?.response?.data?.message || 'Ошибка удаления', 'error') }
    },
  })

  return (
    <div className="card">
      <h2>Слоты доставки</h2>
      <div style={{ color: '#666', fontSize: 'var(--font-sm)', marginBottom: 12 }}>
        Рабочее время развозки для каждого дня недели. Эти слоты видны в Логистике
        (колонки внутри дня, куда перетаскиваются заказы) и в выборе времени у заказа.
        День без слотов = выходной. Слот «точное время» — для клиентов, которым нужна
        доставка строго к часу.
      </div>

      {DOW_ORDER.map(dow => {
        const daySlots = slots
          // V31: разовые слоты (заведены на конкретную дату из Логистики) в
          // шаблоне дня недели не показываем — иначе админ решит, что интервал
          // повторяется еженедельно. Они идут отдельным списком ниже.
          .filter(s => s.day_of_week === dow && !s.specific_date)
          .sort((a, b) => (a.sort_order - b.sort_order) || a.start_time.localeCompare(b.start_time))
        return (
          <div key={dow} style={{ marginBottom: 10, paddingBottom: 10, borderBottom: '1px solid #f0f0f0' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <strong style={{ minWidth: 130 }}>{DOW_NAMES[dow]}</strong>
              {daySlots.length === 0 && (
                <span style={{ color: '#95a5a6', fontSize: 'var(--font-sm)' }}>выходной (слотов нет)</span>
              )}
              {daySlots.map(s => (
                <span
                  key={s.id}
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: 6,
                    padding: '3px 8px', borderRadius: 12, fontSize: 'var(--font-sm)',
                    background: s.is_active ? '#eaf4fd' : '#f4f6f7',
                    color: s.is_active ? '#1b4f72' : '#95a5a6',
                    border: `1px solid ${s.is_active ? '#aed6f1' : '#dfe4e6'}`,
                    textDecoration: s.is_active ? 'none' : 'line-through',
                  }}
                >
                  {slotLabel(s)}{s.label ? ` · ${s.label}` : ''}
                  <button
                    title={s.is_active ? 'Выключить слот' : 'Включить слот'}
                    onClick={() => void toggleActive(s)}
                    style={chipBtn}
                  >{s.is_active ? '⏻' : '↺'}</button>
                  <button title="Удалить слот" onClick={() => remove(s)} style={{ ...chipBtn, color: '#c0392b' }}>
                    &times;
                  </button>
                </span>
              ))}
              <button
                className="btn-secondary btn-sm"
                onClick={() => { setAddFor(addFor === dow ? null : dow); resetForm() }}
              >{addFor === dow ? 'Отмена' : '+ Слот'}</button>
            </div>

            {addFor === dow && (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
                <label style={{ fontSize: 'var(--font-sm)', color: '#7f8c8d' }}>с</label>
                <input type="time" value={start} onChange={e => setStart(e.target.value)} style={{ width: 'auto' }} />
                {!exact && (
                  <>
                    <label style={{ fontSize: 'var(--font-sm)', color: '#7f8c8d' }}>до</label>
                    <input type="time" value={end} onChange={e => setEnd(e.target.value)} style={{ width: 'auto' }} />
                  </>
                )}
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 'var(--font-sm)' }}>
                  <input type="checkbox" checked={exact} onChange={e => setExact(e.target.checked)} style={{ margin: 0 }} />
                  точное время
                </label>
                <input
                  value={label}
                  onChange={e => setLabel(e.target.value)}
                  placeholder="Подпись (необязательно)"
                  style={{ width: 180 }}
                />
                <button className="btn-primary btn-sm" onClick={() => void create(dow)}>Добавить</button>
                {err && <span className="error-msg" style={{ margin: 0 }}>{err}</span>}
              </div>
            )}
          </div>
        )
      })}

      {/* V31: разовые слоты — заводятся из Логистики кнопкой «+ слот» в дне и
          действуют только в свою дату. Здесь их видно списком, чтобы можно было
          подчистить старые, не разыскивая нужную неделю на доске. */}
      {slots.some(s => s.specific_date) && (
        <div style={{ marginTop: 14 }}>
          <strong style={{ fontSize: 'var(--font-sm)' }}>Разовые слоты (на конкретные даты)</strong>
          <div style={{ fontSize: 'var(--font-sm)', color: '#7f8c8d', margin: '4px 0 8px' }}>
            Добавляются из раздела «Логистика» кнопкой «+ слот» в нужном дне.
            На еженедельное расписание не влияют.
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {slots
              .filter(s => s.specific_date)
              .sort((a, b) => (a.specific_date || '').localeCompare(b.specific_date || '')
                || a.start_time.localeCompare(b.start_time))
              .map(s => (
                <span
                  key={s.id}
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: 6,
                    padding: '3px 8px', borderRadius: 12, fontSize: 'var(--font-sm)',
                    background: '#fdf2e9', color: '#7e5109', border: '1px solid #f5cba7',
                  }}
                >
                  {new Date(s.specific_date!).toLocaleDateString('ru')} · {slotLabel(s)}
                  {s.label ? ` · ${s.label}` : ''}
                  <button
                    title="Удалить разовый слот"
                    onClick={() => void remove(s)}
                    style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#c0392b', padding: 0 }}
                  >&times;</button>
                </span>
              ))}
          </div>
        </div>
      )}
    </div>
  )
}

const chipBtn: React.CSSProperties = {
  background: 'none', border: 'none', cursor: 'pointer',
  padding: 0, fontSize: 'var(--font-sm)', lineHeight: 1, color: 'inherit',
}

// ============================================================================
// V32: баннеры «Обновления» — то, что оператор видит по кнопке «Обновления».
// Отдельный справочник, чтобы релизные заметки можно было писать без правки кода.
// ============================================================================
function UpdateBannersCard({ banners, reload, setConfirm, showToast }: CardProps<{ banners: UpdateBanner[] }>) {
  const empty = { title: '', body: '', starts_on: '', ends_on: '', sort_order: 0, is_active: true }
  const [form, setForm] = useState<{
    id?: number; title: string; body: string
    starts_on: string; ends_on: string; sort_order: number; is_active: boolean
  }>(empty)
  const [editing, setEditing] = useState(false)
  const [err, setErr] = useState('')

  const today = todayIso()

  /** Виден ли баннер оператору прямо сейчас — по датам и флагу активности. */
  const isLive = (b: UpdateBanner) =>
    b.is_active
    && (!b.starts_on || b.starts_on <= today)
    && (!b.ends_on || b.ends_on >= today)

  const startEdit = (b: UpdateBanner) => {
    setForm({
      id: b.id, title: b.title, body: b.body,
      starts_on: b.starts_on ?? '', ends_on: b.ends_on ?? '',
      sort_order: b.sort_order, is_active: b.is_active,
    })
    setEditing(true)
    setErr('')
  }

  const save = async () => {
    if (!form.title.trim()) { setErr('Укажите заголовок'); return }
    if (!form.body.trim()) { setErr('Укажите текст'); return }
    if (form.starts_on && form.ends_on && form.ends_on < form.starts_on) {
      setErr('Дата окончания раньше даты начала'); return
    }
    const payload = {
      title: form.title.trim(),
      body: form.body,
      starts_on: form.starts_on || null,
      ends_on: form.ends_on || null,
      sort_order: Number(form.sort_order) || 0,
      is_active: form.is_active,
    }
    try {
      if (form.id) await updateBanner(form.id, payload)
      else await createBanner(payload)
      setForm(empty); setEditing(false); setErr('')
      await reload()
      showToast(form.id ? 'Баннер обновлён' : 'Баннер добавлен', 'success')
    } catch (e: unknown) {
      setErr((e as any)?.response?.data?.message || 'Не удалось сохранить')
    }
  }

  const remove = (b: UpdateBanner) => setConfirm({
    title: 'Удалить баннер',
    message: `Удалить «${b.title}»? Оператор перестанет его видеть в «Обновлениях».`,
    danger: true,
    action: async () => {
      try { await deleteBanner(b.id); await reload() }
      catch (e: unknown) { showToast((e as any)?.response?.data?.message || 'Ошибка удаления', 'error') }
    },
  })

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <h2 style={{ marginTop: 0 }}>Баннеры обновлений</h2>
      <div style={{ fontSize: 'var(--font-sm)', color: 'var(--c-text-secondary)', marginBottom: 12 }}>
        Показываются оператору по кнопке «Обновления» внизу экрана. Баннер виден,
        если сегодня попадает в интервал дат и он включён. Пустая дата — граница не задана.
      </div>

      {banners.length === 0 ? (
        <div style={{ color: 'var(--c-text-muted)', marginBottom: 12 }}>Баннеров пока нет</div>
      ) : (
        <div style={{ marginBottom: 12 }}>
          {banners.map(b => {
            const live = isLive(b)
            return (
              <div key={b.id} style={{
                border: '1px solid var(--c-border)', borderRadius: 'var(--radius)',
                padding: '10px 12px', marginBottom: 8,
                background: live ? '#fff' : 'var(--c-bg-hover)',
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <div style={{ minWidth: 0 }}>
                    <strong style={{ color: live ? 'var(--c-text)' : 'var(--c-text-muted)' }}>{b.title}</strong>
                    <span style={{
                      marginLeft: 8, fontSize: 'var(--font-sm)', padding: '2px 7px', borderRadius: 10,
                      background: live ? 'var(--c-success-light)' : '#eceff1',
                      color: live ? '#186a3b' : 'var(--c-text-muted)',
                    }}>{live ? 'показывается' : 'скрыт'}</span>
                    <div style={{ fontSize: 'var(--font-sm)', color: 'var(--c-text-secondary)', marginTop: 3 }}>
                      {b.starts_on ? new Date(b.starts_on).toLocaleDateString('ru') : '—'}
                      {' … '}
                      {b.ends_on ? new Date(b.ends_on).toLocaleDateString('ru') : 'бессрочно'}
                      {` · порядок ${b.sort_order}`}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button className="btn-secondary btn-sm" onClick={() => startEdit(b)}>Изменить</button>
                    <button className="btn-danger btn-sm" onClick={() => remove(b)}>Удалить</button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {editing ? (
        <div style={{ borderTop: '1px solid var(--c-border)', paddingTop: 12 }}>
          <div className="form-group">
            <label>Заголовок *</label>
            <input
              value={form.title}
              onChange={e => setForm(f => ({ ...f, title: e.target.value }))}
              placeholder="Например: Что нового в этой версии"
            />
          </div>
          <div className="form-group">
            <label>Текст *</label>
            <textarea
              rows={8}
              value={form.body}
              onChange={e => setForm(f => ({ ...f, body: e.target.value }))}
              placeholder={'Переносы строк сохраняются как есть.\nМожно списком через •'}
            />
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <div className="form-group" style={{ flex: '1 1 160px' }}>
              <label>Показывать с</label>
              <input type="date" value={form.starts_on}
                onChange={e => setForm(f => ({ ...f, starts_on: e.target.value }))} />
            </div>
            <div className="form-group" style={{ flex: '1 1 160px' }}>
              <label>Показывать по</label>
              <input type="date" value={form.ends_on}
                onChange={e => setForm(f => ({ ...f, ends_on: e.target.value }))} />
            </div>
            <div className="form-group" style={{ flex: '0 0 110px' }}>
              <label>Порядок</label>
              <input type="number" value={form.sort_order}
                onChange={e => setForm(f => ({ ...f, sort_order: Number(e.target.value) }))} />
            </div>
            <div className="form-group" style={{ display: 'flex', alignItems: 'flex-end' }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 8 }}>
                <input type="checkbox" checked={form.is_active} style={{ width: 'auto' }}
                  onChange={e => setForm(f => ({ ...f, is_active: e.target.checked }))} />
                Включён
              </label>
            </div>
          </div>
          {err && <div className="error-msg">{err}</div>}
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn-primary btn-sm" onClick={() => void save()}>
              {form.id ? 'Сохранить' : 'Добавить'}
            </button>
            <button className="btn-secondary btn-sm" onClick={() => { setForm(empty); setEditing(false); setErr('') }}>
              Закрыть
            </button>
          </div>
        </div>
      ) : (
        <button className="btn-primary btn-sm" onClick={() => { setForm(empty); setEditing(true) }}>
          + Добавить баннер
        </button>
      )}
    </div>
  )
}

/**
 * V39: реквизиты для печатных форм (правка №6 от 09.09).
 *
 * Одно место на всю систему: поправили телефон — он сразу печатается во всех
 * накладных, пустых бланках и маршрутных листах. ИНН, ОГРНИП и банковских
 * реквизитов нет намеренно: заказчик просил их не печатать.
 */
function CompanySettingsCard({ showToast }: {
  showToast: (msg: string, kind?: 'success' | 'error' | 'warning') => void
}) {
  const [form, setForm] = useState<CompanySettings | null>(null)
  const [saved, setSaved] = useState<CompanySettings | null>(null)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    getCompanySettings({ fresh: true })
      .then(c => { setForm(c); setSaved(c) })
      .catch(() => setErr('Не удалось загрузить реквизиты'))
  }, [])

  if (!form) {
    return (
      <div className="card" style={{ marginBottom: 16 }}>
        <h2 style={{ marginTop: 0 }}>Реквизиты для печатных форм</h2>
        <div style={{ color: err ? 'var(--c-danger)' : 'var(--c-text-muted)' }}>{err || 'Загрузка…'}</div>
      </div>
    )
  }

  const dirty = JSON.stringify(form) !== JSON.stringify(saved)
  const setField = (key: keyof CompanySettings, value: string) => setForm(f => f && { ...f, [key]: value })

  const pickLogo = (file: File | undefined) => {
    if (!file) return
    if (!file.type.startsWith('image/')) { setErr('Логотип — это картинка: PNG, JPG или SVG'); return }
    if (file.size > 1024 * 1024) { setErr('Файл логотипа больше 1 МБ — уменьшите его'); return }
    const reader = new FileReader()
    reader.onload = () => { setErr(''); setForm(f => f && { ...f, logo_data: String(reader.result) }) }
    reader.readAsDataURL(file)
  }

  const save = async () => {
    setSaving(true)
    setErr('')
    try {
      const c = await updateCompanySettings(form)
      setForm(c)
      setSaved(c)
      showToast('Реквизиты сохранены — уже во всех печатных формах')
    } catch (e: unknown) {
      setErr((e as any)?.response?.data?.message || 'Не удалось сохранить')
    } finally {
      setSaving(false)
    }
  }

  const fields: { key: keyof CompanySettings; label: string; hint?: string }[] = [
    { key: 'brand_name', label: 'Название', hint: 'крупно в шапке' },
    { key: 'tagline', label: 'Подзаголовок', hint: 'под названием, жирным' },
    { key: 'subtitle', label: 'Строка под подзаголовком' },
    { key: 'header_address', label: 'Адрес в шапке', hint: 'короткой формой' },
    { key: 'executor', label: 'Исполнитель', hint: 'в реквизитах справа' },
    { key: 'legal_address', label: 'Адрес в реквизитах', hint: 'полной формой' },
    { key: 'phones', label: 'Телефоны', hint: 'через запятую, печатаются как есть' },
  ]

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <h2 style={{ marginTop: 0 }}>Реквизиты для печатных форм</h2>
      <div style={{ fontSize: 'var(--font-sm)', color: 'var(--c-text-secondary)', marginBottom: 12 }}>
        Шапка и контакты накладных на приём и выдачу, пустых бланков и маршрутного листа.
        После сохранения сразу печатаются во всех документах.
      </div>
      <div className="company-form">
        {fields.map(f => (
          <div className="form-group" key={f.key}>
            <label>{f.label}{f.hint && <span className="field-hint"> · {f.hint}</span>}</label>
            <input value={(form[f.key] as string | null) ?? ''} onChange={e => setField(f.key, e.target.value)} />
          </div>
        ))}
        <div className="form-group">
          <label>Логотип<span className="field-hint"> · PNG, JPG или SVG до 1 МБ</span></label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 'var(--control-h)' }}>
            {form.logo_data
              ? <img src={form.logo_data} alt="Логотип" style={{ height: 'var(--control-h)', maxWidth: 140, objectFit: 'contain' }} />
              : <span style={{ color: 'var(--c-text-muted)' }}>не загружен</span>}
            <label className="btn-secondary btn-control-h" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', marginBottom: 0 }}>
              {form.logo_data ? 'Заменить' : 'Загрузить'}
              <input
                type="file" accept="image/png,image/jpeg,image/svg+xml" hidden
                onChange={e => { pickLogo(e.target.files?.[0]); e.target.value = '' }}
              />
            </label>
            {form.logo_data && (
              <button className="btn-secondary btn-control-h" onClick={() => setForm(f => f && { ...f, logo_data: null })}>
                Убрать
              </button>
            )}
          </div>
        </div>
      </div>
      {err && <div className="error-msg">{err}</div>}
      <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
        <button className="btn-primary" disabled={!dirty || saving} onClick={() => void save()}>
          {saving ? 'Сохранение…' : 'Сохранить'}
        </button>
        <button
          className="btn-secondary"
          onClick={() => printAcceptance(form, null)}
          title="Пустая накладная на приём с реквизитами из формы — проверить шапку до сохранения"
        >🖨 Пробная печать</button>
      </div>
    </div>
  )
}

/**
 * ПР-005: конструктор блоков накладной. Текст, картинка (логотип, фото,
 * графика) или QR-код по ссылке (сайт, отзывы в Яндекс Картах, чаевые).
 * Для блока выбирается место в документе, накладные и экземпляры, порядок —
 * стрелками. Применяется ко всем новым накладным без изменения кода.
 */
const BLOCK_POSITION_LABELS: Record<InvoiceBlock['position'], string> = {
  AFTER_HEADER: 'после шапки',
  AFTER_TABLE: 'после таблицы ковров',
  FOOTER: 'внизу документа',
}
const BLOCK_TYPE_LABELS: Record<InvoiceBlock['type'], string> = { TEXT: 'Текст', IMAGE: 'Картинка', QR: 'QR-код' }

function InvoiceBlocksCard({ showToast }: {
  showToast: (msg: string, kind?: 'success' | 'error' | 'warning') => void
}) {
  const [settings, setSettings] = useState<CompanySettings | null>(null)
  const [blocks, setBlocks] = useState<InvoiceBlock[]>([])
  const [savedJson, setSavedJson] = useState('[]')
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    getCompanySettings({ fresh: true }).then(c => {
      setSettings(c)
      const b = parseInvoiceBlocks(c)
      setBlocks(b); setSavedJson(JSON.stringify(b))
    }).catch(() => setErr('Не удалось загрузить блоки'))
  }, [])

  const update = (i: number, patch: Partial<InvoiceBlock>) =>
    setBlocks(list => list.map((b, j) => j === i ? { ...b, ...patch } : b))
  const move = (i: number, dir: -1 | 1) => setBlocks(list => {
    const j = i + dir
    if (j < 0 || j >= list.length) return list
    const next = [...list]; [next[i], next[j]] = [next[j], next[i]]; return next
  })
  const add = (type: InvoiceBlock['type']) => setBlocks(list => [...list, {
    type, position: type === 'TEXT' ? 'AFTER_TABLE' : 'FOOTER', docs: ['acceptance', 'issue'], copies: 'CLIENT',
    text: type === 'QR' ? 'Оставьте отзыв о нашей работе' : '',
  }])
  const pickImage = (i: number, file: File | undefined) => {
    if (!file) return
    if (!file.type.startsWith('image/')) { setErr('Нужна картинка: PNG, JPG или SVG'); return }
    if (file.size > 1024 * 1024) { setErr('Картинка больше 1 МБ — уменьшите её'); return }
    const reader = new FileReader()
    reader.onload = () => { setErr(''); update(i, { image_data: String(reader.result) }) }
    reader.readAsDataURL(file)
  }

  const save = async () => {
    setSaving(true); setErr('')
    try {
      const c = await saveInvoiceBlocks(blocks)
      setSettings(c)
      const b = parseInvoiceBlocks(c)
      setBlocks(b); setSavedJson(JSON.stringify(b))
      showToast('Блоки накладной сохранены — уже во всех новых накладных')
    } catch (e: unknown) {
      setErr((e as any)?.response?.data?.message || 'Не удалось сохранить')
    } finally { setSaving(false) }
  }

  /** Пробная печать пустых бланков с блоками из формы — до сохранения. */
  const preview = (doc: 'acceptance' | 'issue') => {
    if (!settings) return
    const draft = { ...settings, invoice_blocks: JSON.stringify(blocks) }
    if (doc === 'acceptance') printAcceptance(draft, null); else printIssue(draft, null)
  }

  const dirty = JSON.stringify(blocks) !== savedJson

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <h2 style={{ marginTop: 0 }}>Блоки накладной</h2>
      <div style={{ fontSize: 'var(--font-sm)', color: 'var(--c-text-secondary)', marginBottom: 12 }}>
        Свои тексты, картинки и QR-коды в накладных на приём и выдачу: условия обслуживания,
        реклама, ссылка на сайт, отзывы в Яндекс Картах, страница чаевых. Следите, чтобы
        экземпляр помещался на лист — проверяйте пробной печатью.
      </div>
      {blocks.length === 0 && <div className="empty">Блоков нет — накладные печатаются как раньше.</div>}
      {blocks.map((b, i) => (
        <div key={i} style={{ border: '1px solid #e5e8e8', borderRadius: 6, padding: 10, marginBottom: 8,
                              display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))' }}>
          <div style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: 8 }}>
            <strong>{i + 1}. {BLOCK_TYPE_LABELS[b.type]}</strong>
            <span style={{ marginLeft: 'auto', display: 'flex', gap: 4 }}>
              <button className="btn-secondary btn-sm" disabled={i === 0} onClick={() => move(i, -1)} title="Выше">↑</button>
              <button className="btn-secondary btn-sm" disabled={i === blocks.length - 1} onClick={() => move(i, 1)} title="Ниже">↓</button>
              <button className="btn-danger btn-sm" onClick={() => setBlocks(list => list.filter((_, j) => j !== i))} title="Удалить">✕</button>
            </span>
          </div>
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label>Где печатать</label>
            <select value={b.position} onChange={e => update(i, { position: e.target.value as InvoiceBlock['position'] })}>
              {(Object.keys(BLOCK_POSITION_LABELS) as InvoiceBlock['position'][]).map(p => <option key={p} value={p}>{BLOCK_POSITION_LABELS[p]}</option>)}
            </select>
          </div>
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label>Экземпляры</label>
            <select value={b.copies} onChange={e => update(i, { copies: e.target.value as InvoiceBlock['copies'] })}>
              <option value="CLIENT">только клиента</option>
              <option value="BOTH">оба</option>
              <option value="ORGANIZATION">только организации</option>
            </select>
          </div>
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label>Накладные</label>
            <div style={{ display: 'flex', gap: 12, minHeight: 'var(--control-h)', alignItems: 'center' }}>
              {(['acceptance', 'issue'] as const).map(d => (
                <label key={d} style={{ display: 'flex', gap: 4, alignItems: 'center', marginBottom: 0 }}>
                  <input type="checkbox" style={{ width: 'auto' }} checked={b.docs.includes(d)}
                         onChange={e => update(i, { docs: e.target.checked ? [...b.docs, d] : b.docs.filter(x => x !== d) })} />
                  {d === 'acceptance' ? 'приём' : 'выдача'}
                </label>
              ))}
            </div>
          </div>
          {b.type === 'QR' && (
            <div className="form-group" style={{ marginBottom: 0, gridColumn: 'span 2' }}>
              <label>Ссылка для QR-кода *</label>
              <input value={b.url ?? ''} onChange={e => update(i, { url: e.target.value })} placeholder="https://yandex.ru/maps/org/..." />
            </div>
          )}
          {b.type === 'IMAGE' && (
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Картинка *</label>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                {b.image_data && <img src={b.image_data} alt="" style={{ height: 'var(--control-h)', maxWidth: 120, objectFit: 'contain' }} />}
                <label className="btn-secondary btn-control-h" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', marginBottom: 0 }}>
                  {b.image_data ? 'Заменить' : 'Загрузить'}
                  <input type="file" accept="image/png,image/jpeg,image/svg+xml" hidden
                         onChange={e => { pickImage(i, e.target.files?.[0]); e.target.value = '' }} />
                </label>
              </div>
            </div>
          )}
          <div className="form-group" style={{ marginBottom: 0, gridColumn: '1 / -1' }}>
            <label>{b.type === 'TEXT' ? 'Текст *' : 'Подпись (необязательно)'}</label>
            <textarea rows={b.type === 'TEXT' ? 3 : 1} value={b.text ?? ''} onChange={e => update(i, { text: e.target.value })} />
          </div>
        </div>
      ))}
      {err && <div className="error-msg">{err}</div>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
        <button className="btn-secondary" onClick={() => add('TEXT')}>+ Текст</button>
        <button className="btn-secondary" onClick={() => add('IMAGE')}>+ Картинка</button>
        <button className="btn-secondary" onClick={() => add('QR')}>+ QR-код</button>
        <button className="btn-primary" disabled={!dirty || saving} onClick={() => void save()}>{saving ? 'Сохранение…' : 'Сохранить'}</button>
        <button className="btn-secondary" disabled={!settings} onClick={() => preview('acceptance')}>🖨 Пробная: приём</button>
        <button className="btn-secondary" disabled={!settings} onClick={() => preview('issue')}>🖨 Пробная: выдача</button>
      </div>
    </div>
  )
}

/**
 * ПР-030: каналы привлечения и поводы обращения — добавить, переименовать,
 * выключить. Код значения не меняется, поэтому уже созданные клиенты, заказы
 * и отчёты остаются верными; выключенное не предлагается в формах.
 */
function LookupsCard({ kind, title, showToast }: {
  kind: LookupValue['kind']
  title: string
  showToast: (msg: string, kind?: 'success' | 'error' | 'warning') => void
}) {
  const [values, setValues] = useState<LookupValue[]>([])
  const [newName, setNewName] = useState('')
  const load = async () => {
    try { setValues((await loadLookups()).filter(v => v.kind === kind)) }
    catch { showToast('Не удалось загрузить справочник', 'error') }
  }
  useEffect(() => { void load() }, [kind])

  const save = async (v: LookupValue, patch: Partial<LookupValue>) => {
    try {
      await client.put(`/api/lookups/${v.id}`, { ...v, ...patch })
      await load()
    } catch (e: unknown) { showToast((e as any)?.response?.data?.message || 'Ошибка сохранения', 'error') }
  }
  const add = async () => {
    if (!newName.trim()) return
    try {
      await client.post('/api/lookups', { kind, name: newName.trim() })
      setNewName(''); await load()
    } catch (e: unknown) { showToast((e as any)?.response?.data?.message || 'Ошибка добавления', 'error') }
  }

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <h2 style={{ marginTop: 0 }}>{title}</h2>
      <table>
        <thead><tr><th>Название</th><th style={{ width: 120 }}>Включено</th><th style={{ width: 90 }}></th></tr></thead>
        <tbody>
          {values.map(v => (
            <tr key={v.id} style={{ opacity: v.is_active ? 1 : 0.5 }}>
              <td>{v.name}</td>
              <td>
                <input type="checkbox" style={{ width: 'auto' }} checked={v.is_active}
                       onChange={e => void save(v, { is_active: e.target.checked })} />
              </td>
              <td>
                <button className="btn-secondary btn-sm" title="Переименовать" onClick={() => {
                  const name = prompt('Новое название:', v.name)?.trim()
                  if (name && name !== v.name) void save(v, { name })
                }}>✏️</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
        <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="Новое значение" style={{ flex: '1 1 200px' }}
               onKeyDown={e => { if (e.key === 'Enter') void add() }} />
        <button className="btn-primary" onClick={() => void add()}>+ Добавить</button>
      </div>
    </div>
  )
}
