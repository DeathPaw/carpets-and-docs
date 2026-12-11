import { useEffect, useState, useRef } from 'react'
import { activeEntries } from '../utils/lookups'
import { modifierText, isDiscount, isApplicableNow } from '../utils/modifiers'
import { type CallLeg, legConfirmed, legConfirmedBy, lastCall, formatCall } from '../utils/callConfirm'
import { useParams, useNavigate } from 'react-router-dom'
import {
  getOrder, getOrderItems, getOrderHistory,
  updateOrderStatus, rollbackOrderStatus, payOrder, createWarrantyOrder, convertToWarranty, getWarrantyOrders,
  setItemQuantity, groupIdenticalItems, splitOneItem,
  updateOrderItemDescription, updateOrderItemDimensions, updateOrderItemStatus, duplicateOrder, duplicateItem, repriceOrder, setClientConfirmed, getOrderAdjustments,
  getOrderRefunds, addOrderRefund, deleteOrderRefund, setOrderReason,
  updateOrderComment,
  updateOrderDetails, updateActualDates,
  getOrderModifiers, addOrderModifier, removeOrderModifier, pushModifiersToClient, setOrderProblem, applyPromoCode, getDeliveryZones,
  getItemPhotos, uploadItemPhoto, deleteItemPhoto, getAllOrderPhotos,
  setPreliminaryPayment,
  type ItemPhoto,
} from '../api/orders'
import { getItemServices, getAllOrderServices, updateServiceStatus, updateServicePrice, assignServiceEmployees, addServiceToItem } from '../api/services'
import { getItemTypes, getEmployees, getPriceModifiers, getEmployeeRoles } from '../api/references'
import { getClient, getClientModifiers, getClientEvents, addClientEvent, addClientModifier, updateClientSource, getClientOrders } from '../api/clients'
import { useToast } from '../components/Toast'
import ConfirmModal from '../components/ConfirmModal'
import CancelReasonModal from '../components/CancelReasonModal'
import StatusLegend from '../components/StatusLegend'
import DistrictSelect from '../components/DistrictSelect'
import AddressInput from '../components/AddressInput'
import TimeSlotSelect from '../components/TimeSlotSelect'
import MapMarkers, { type MapPoint } from '../components/MapMarkers'
import { WarrantyModal, ConvertToWarrantyModal, AddItemModal, PayModal, DeliverAndPayModal, RefundModal } from '../components/orders/order-detail-modals'
import SkuPicker from '../components/SkuPicker'
import { getCompanySettings } from '../api/companySettings'
import { buildInvoiceData, printAcceptance, printIssue } from '../print/printDocs'
import type {
  Order, OrderItem, OrderItemService, OrderStatusHistory,
  ItemType, Employee, OrderStatus, ServiceStatus,
  PaymentType, PreliminaryPaymentType,
  PriceModifier, OrderModifier, Client, EmployeeRole, OrderItemAdjustment,
  OrderRefund, RefundKind,
} from '../types'

// Подписи статусов и оплаты — общие, см. constants/statuses.ts
import {
  ORDER_STATUS_LABELS,
  ITEM_STATUS_LABELS,
  SERVICE_STATUS_LABELS,
  PAYMENT_LABELS,
  PRELIMINARY_PAYMENT_LABELS,
  REFUND_KIND_LABELS,
  ALL_PRELIMINARY_PAYMENTS,
} from '../constants/statuses'

// Ручные переходы статусов заказа.
// IN_PROGRESS, PARTIALLY_DONE, DONE — автоматически из позиций.
// Ручные только: LEAD→CREATED, CREATED→FOR_PICKUP, FOR_PICKUP (ждём позиции), DONE→DELIVERED
const ALLOWED_TRANSITIONS: Record<string, OrderStatus[]> = {
  LEAD: ['CREATED', 'CANCELLED'],
  CREATED: ['FOR_PICKUP', 'CANCELLED'],
  FOR_PICKUP: ['CANCELLED'],
  IN_PROGRESS: ['CANCELLED'],
  PARTIALLY_DONE: ['CANCELLED'],
  DONE: ['DELIVERED'],
  // DELIVERED → COMPLETED делается через оплату, не вручную
  DELIVERED: [],
  COMPLETED: [],   // финальный — никаких изменений
  CANCELLED: [],
}

function Badge({ status, labels }: { status: string; labels: Record<string, string> }) {
  return <span className={`badge badge-${status.toLowerCase()}`}>{labels[status] ?? status}</span>
}

// formatOrderNumber теперь общая — см. utils/format.ts
import { formatOrderNumber, todayIso } from '../utils/format'
import { useEscapeClose } from '../hooks/useEscapeClose'
import StyledSelect from '../components/StyledSelect'
import { useAuth } from '../auth/AuthContext'
import { contractsApi, contractNo } from '../api/contracts'
import type { Contract } from '../api/contracts'

// Проверяет, заполнены ли нужные размеры для данного pricing_type
function checkDimensionsForPricing(pricingType: string | null | undefined, item: OrderItem): { ok: boolean; missing: string } {
  switch (pricingType) {
    case 'BY_AREA':
      if (!item.length || !item.width) return { ok: false, missing: 'длина и ширина' }
      return { ok: true, missing: '' }
    case 'BY_WEIGHT':
      if (!item.weight) return { ok: false, missing: 'вес' }
      return { ok: true, missing: '' }
    case 'BY_PERIMETER':
      if (!item.running_meters && (!item.length || !item.width)) return { ok: false, missing: 'погонные метры или длина и ширина' }
      return { ok: true, missing: '' }
    default:
      return { ok: true, missing: '' }
  }
}

// Разбивка цены услуги: «480 ₽/м² × 6 = 2880 ₽» — оператор сразу видит,
// откуда взялась сумма (помогает заметить кривую расценку или забытый параметр).
// Возвращает null если разбивка неуместна (FIXED, ручная цена, нет данных).
function formatPriceBreakdown(svc: OrderItemService, item: OrderItem): string | null {
  if (svc.is_manual_price) return null
  if (svc.sku_unit_price == null) return null
  const unit = svc.sku_unit_price
  const pt = svc.pricing_type
  // Для FIXED показывать «480 ₽ × 1 = 480 ₽» бессмысленно — просто прячем разбивку.
  if (!pt || pt === 'FIXED') return null
  let factor: number | null = null
  let unitLabel = ''
  switch (pt) {
    case 'BY_WEIGHT':         factor = item.weight ?? null;         unitLabel = 'кг'; break
    case 'BY_AREA':           factor = item.area ?? null;           unitLabel = 'м²'; break
    case 'BY_PERIMETER':
      // Периметр клиент не вводит — берём 2·(L+W) если есть размеры.
      factor = (item.length != null && item.width != null) ? 2 * (item.length + item.width) : null
      unitLabel = 'м'
      break
    case 'BY_LENGTH':         factor = item.length ?? null;         unitLabel = 'м';  break
    case 'BY_WIDTH':          factor = item.width ?? null;          unitLabel = 'м';  break
    case 'BY_RUNNING_METERS': factor = item.running_meters ?? null; unitLabel = 'п.м.'; break
    default: return null
  }
  if (factor == null) return null
  const total = unit * factor
  return `${unit.toFixed(0)} ₽/${unitLabel} × ${factor} = ${total.toFixed(0)} ₽`
}

// ---- Services Panel ----
/** Подкарточка внутри развёрнутой позиции: «Фото» и «Услуги». Белый фон и
 *  рамка отделяют их от серой подложки строки и друг от друга — раньше это
 *  были два заголовка с кнопками, висящие в пустоте. */
const subCard: React.CSSProperties = {
  background: '#fff',
  border: '1px solid var(--c-border)',
  borderRadius: 'var(--radius)',
  padding: '10px 12px',
  marginBottom: 0,
}

/** Ширина главной кнопки секции: «+ Добавить позицию», «+ Добавить услугу»,
 *  «Добавить фото». Они стоят столбиком друг под другом, и разная ширина
 *  бросалась в глаза сильнее, чем экономия места. */
const sectionActionBtn: React.CSSProperties = { width: 190, whiteSpace: 'nowrap' }

function ServicesPanel({
  orderId, item, itemTypeId, employees, roles, onRefresh, isEditable, onOpenDimensions, isDefaultType,
}: {
  orderId: number
  item: OrderItem
  itemTypeId: number
  employees: Employee[]
  /** Все роли (для фильтрации исполнителей по типу позиции). Если undefined — фильтрация пропускается. */
  roles: EmployeeRole[]
  onRefresh: () => void
  isEditable: boolean
  /** Открыть форму редактирования размеров позиции (вызывается из модалки «Заполните размеры»). */
  onOpenDimensions: () => void
  /**
   * Тип позиции — дефолтный (доставка/оформление). У таких услуг цена не показывается:
   * фактическая стоимость уже отображена на самой позиции (default_price /
   * free_threshold-логика), а дублирование цены услуги вводит в заблуждение
   * («200 на позиции + 200 на услуге = 400» → нет, это одна и та же сумма).
   */
  isDefaultType: boolean
}) {
  const { showToast } = useToast()
  const itemId = item.id
  const [services, setServices] = useState<OrderItemService[]>([])
  const [loading, setLoading] = useState(true)
  // V19 (#1): отменённые услуги по дефолту скрыты. Снять галку — показать.
  const [hideCancelledServices, setHideCancelledServices] = useState(true)
  const [skuPickerOpen, setSkuPickerOpen] = useState(false)
  const [assignModal, setAssignModal] = useState<number | null>(null)
  const [selectedEmployees, setSelectedEmployees] = useState<number[]>([])
  const [employeeSearch, setEmployeeSearch] = useState('')
  const [editingPrice, setEditingPrice] = useState<number | null>(null)
  const [priceValue, setPriceValue] = useState('')
  const [dimWarning, setDimWarning] = useState('')
  // Модалка «Заполните размеры» при попытке перевести услугу в работу/готова без размеров.
  // Раньше блок приходил из бэка как 422-ошибка с тостом — оператор не сразу понимал что делать.
  // Теперь спрашиваем заранее и предлагаем кнопку «Заполнить размеры».
  const [statusBlockModal, setStatusBlockModal] = useState<{serviceId: number, missing: string} | null>(null)

  const load = async () => {
    setLoading(true)
    try {
      const servicesData = await getItemServices(orderId, itemId)
      setServices(servicesData)
      void itemTypeId // unused after V10 — SKU выбирается через SkuPicker по атрибутам
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load() }, [orderId, itemId, itemTypeId])
  // V19 (#5): когда родитель обновил позицию (например, после updateDimensions меняется
  // item.updated_at), услуги тоже могли пересчитаться на бэке — перезагружаем их список,
  // иначе цена услуги отображалась stale (480 ₽ вместо 480 × 6 = 2880 ₽).
  useEffect(() => { if (item.updated_at) void load() }, [item.updated_at])

  const [cancelServiceId, setCancelServiceId] = useState<number | null>(null)

  const changeStatus = async (serviceId: number, status: ServiceStatus) => {
    // Отмена — спросим причину в модалке.
    if (status === 'CANCELLED') {
      setCancelServiceId(serviceId)
      return
    }
    // Превентивная проверка размеров. Бэк тоже валидирует и вернёт 422,
    // но фронт может сразу показать понятное окно с кнопкой «Заполнить».
    if (status === 'IN_PROGRESS' || status === 'DONE') {
      const svc = services.find(s => s.id === serviceId)
      // V10: pricing_type теперь приходит на самой услуге (OrderItemService.pricing_type),
      // не нужно искать в каталоге.
      const check = checkDimensionsForPricing(svc?.pricing_type, item)
      if (!check.ok) {
        setStatusBlockModal({ serviceId, missing: check.missing })
        return
      }
    }
    try {
      await updateServiceStatus(orderId, itemId, serviceId, { status })
      await load()
      onRefresh()
    } catch (e: unknown) { const msg = (e as any)?.response?.data?.message || 'Ошибка смены статуса услуги'; showToast(msg, 'error') }
  }

  const confirmCancelService = async (reason: string) => {
    if (cancelServiceId === null) return
    try {
      await updateServiceStatus(orderId, itemId, cancelServiceId, {
        status: 'CANCELLED',
        cancellation_reason: reason,
      })
      setCancelServiceId(null)
      await load()
      onRefresh()
    } catch (e: unknown) {
      const msg = (e as any)?.response?.data?.message || 'Ошибка отмены услуги'
      showToast(msg, 'error')
    }
  }

  const openAssign = (serviceId: number, current: Employee[]) => {
    setAssignModal(serviceId)
    setSelectedEmployees(current.map(e => e.id))
    setEmployeeSearch('')
  }

  const saveAssign = async () => {
    if (assignModal === null) return
    try {
      await assignServiceEmployees(orderId, itemId, assignModal, { employee_ids: selectedEmployees })
      setAssignModal(null)
      await load()
    } catch (e: unknown) { const msg = (e as any)?.response?.data?.message || 'Ошибка назначения исполнителей'; showToast(msg, 'error') }
  }

  /**
   * V10: добавление услуги через SkuPicker. Picker сам показывает «подходящие»
   * по атрибутам SKU. Превентивная проверка размеров теперь делается на бэке
   * при попытке перевести услугу в работу — не блокируем сам факт добавления.
   */
  const doAddService = async (skuId: number) => {
    try {
      await addServiceToItem(orderId, itemId, { sku_id: skuId })
      setDimWarning('')
      await load()
      onRefresh()
    } catch (e: unknown) { const msg = (e as any)?.response?.data?.message || 'Ошибка добавления услуги'; showToast(msg, 'error') }
  }

  /** Открыть редактирование — поле всегда пустое (placeholder = текущая цена). */
  const openPriceEdit = (serviceId: number) => {
    setEditingPrice(serviceId)
    setPriceValue('')
  }

  const savePriceEdit = async () => {
    if (editingPrice === null) return
    try {
      // Пустое поле → null → бэк снимает is_manual_price и пересчитывает
      // через SKU.price × параметр позиции. 0 — валидная ручная цена.
      const priceParam = priceValue.trim() === '' ? null : Number(priceValue)
      await updateServicePrice(orderId, itemId, editingPrice, { price: priceParam as number })
      setEditingPrice(null)
      setPriceValue('')
      await load()
      onRefresh()
    } catch (e: unknown) { const msg = (e as any)?.response?.data?.message || 'Ошибка изменения цены'; showToast(msg, 'error') }
  }

  /** Кнопка «А» — мгновенный сброс ручной цены, без открытия редактирования. */
  const resetServicePriceToAuto = async (serviceId: number) => {
    try {
      await updateServicePrice(orderId, itemId, serviceId, { price: null as unknown as number })
      await load()
      onRefresh()
    } catch (e: unknown) { const msg = (e as any)?.response?.data?.message || 'Ошибка'; showToast(msg, 'error') }
  }

  if (loading) return <div className="loading">Загрузка услуг...</div>

  // Дубли запрещены, но отменённая услуга освобождает слот — её можно добавить заново.
  const activeSkuIds = new Set(
    services.filter(s => s.status !== 'CANCELLED').map(s => s.sku_id)
  )

  // Фильтрация по ролям: показываем только тех, чья роль включает тип позиции,
  // ИЛИ кто без роли (универсалы). Если ролей нет вообще — показываем всех.
  // Это reflects бизнес-правило «Вася работает только с коврами».
  const itemTypeIdNum = item.item_type_id
  const suitableByRole = (e: Employee): boolean => {
    if (e.role_id == null) return true
    const role = roles.find(r => r.id === e.role_id)
    if (!role) return true
    return role.item_type_ids.includes(itemTypeIdNum)
  }
  const filteredEmployees = employees
    .filter(suitableByRole)
    .filter(e => e.name.toLowerCase().includes(employeeSearch.toLowerCase()))

  // Определяем, заблокирована ли услуга по размерам (pricing_type vs item dimensions).
  // V10: pricing_type приходит на самой услуге (OrderItemService.pricing_type).
  const isServiceBlocked = (s: OrderItemService): boolean => {
    const check = checkDimensionsForPricing(s.pricing_type, item)
    return !check.ok
  }

  return (
    <div style={subCard}>
      <div style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        minHeight: 34, marginBottom: 8, gap: 12, flexWrap: 'wrap',
      }}>
        <h4 style={{ margin: 0 }}>Услуги</h4>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
          {/* V19 (#1): тумблер видимости отменённых услуг. По дефолту скрыты. */}
          {services.some(s => s.status === 'CANCELLED') && (
            <label className="toggle-box">
              <input
                type="checkbox"
                checked={!hideCancelledServices}
                onChange={e => setHideCancelledServices(!e.target.checked)}
              />
              Показать отменённые
            </label>
          )}
          {isEditable && (
            <button
              type="button"
              onClick={() => setSkuPickerOpen(true)}
              className="btn-primary"
              style={sectionActionBtn}
            >+ Добавить услугу</button>
          )}
        </div>
      </div>

      {dimWarning && <div className="error-msg" style={{ marginBottom: 8 }}>{dimWarning}</div>}

      {services.length === 0 ? (
        <div className="empty">Нет услуг</div>
      ) : (
        <table className="services-table">
          <thead>
            {/* Колонок было пять, и две из них назывались «Статус»: бейдж и селект
                смены. Бейдж убран — селект и так показывает текущий статус,
                а причина отмены переехала под название услуги. */}
            <tr>
              <th>Услуга</th>
              {/* «Стоимость» — у всех позиций, включая приём/доставку (ПР-012: цену
                  доставки оператор задаёт вручную, в т.ч. 0 ₽). Шире обычного:
                  внутри бывает «(ручная) А» и разбивка формулы. */}
              <th style={{ width: 170, textAlign: 'right' }}>Стоимость</th>
              <th style={{ width: 150, textAlign: 'center' }}>Исполнители</th>
              <th style={{ width: 160, textAlign: 'right' }}>Статус</th>
            </tr>
          </thead>
          <tbody>
            {(hideCancelledServices ? services.filter(s => s.status !== 'CANCELLED') : services).map(s => {
              const blocked = isServiceBlocked(s)
              const noAssignees = !s.assignees || s.assignees.length === 0
              // Подсказку «Назначьте исполнителя» помещаем в колонку «Исполнители» —
              // чтобы колонка «Действия» во всех строках имела одинаковый layout (select + кнопка).
              // V37: самовывозу исполнитель не нужен — вещи везёт клиент.
              // Ни подсказки, ни блокировки статусов для него быть не должно.
              const selfService = (s.sku_name || '').toLowerCase().includes('самовывоз')
              const showAssignHint = !selfService && noAssignees && s.status === 'CREATED' && !blocked
              // V18/V20/V21: свап «платная услуга» ↔ «Самовывоз».
              // По умолчанию (V20) у заказа 3 услуги: Приём, Доставка, Оформление.
              // Свапаются Приём и Доставка — обе с одноимённым Самовывозом.
              // Legacy SKU «Доставка (забор)»/«Доставка (отвоз)» (исторические заказы)
              // тоже работают через подстроку имени.
              const name = (s.sku_name || '').toLowerCase()
              const isDelivery = name.includes('доставка')
              const isIntake = name === 'приём' || name === 'прием' || name.startsWith('приём ') || name.startsWith('прием ')
              const isSelfPickup = name.includes('самовывоз')
              let swapTargetName: string | null = null
              if (isDelivery) {
                if (name.includes('забор')) swapTargetName = 'Самовывоз (привоз клиентом)'
                else if (name.includes('отвоз')) swapTargetName = 'Самовывоз (отвоз клиентом)'
                else swapTargetName = 'Самовывоз (отвоз клиентом)' // новая «Доставка» → отвозит клиент
              } else if (isIntake) {
                swapTargetName = 'Самовывоз (привоз клиентом)' // клиент сам привозит вещи в офис
              } else if (isSelfPickup) {
                if (name.includes('привоз')) swapTargetName = 'Приём'
                else swapTargetName = 'Доставка'
              }
              return (
                <tr key={s.id} style={blocked ? { background: '#fff3cd' } : undefined}>
                  <td>
                    {s.sku_name ?? `Услуга #${s.sku_id}`}
                    {s.status === 'CANCELLED' && s.cancellation_reason && (
                      <div
                        style={{
                          fontSize: 'var(--font-sm)', color: '#888', marginTop: 2,
                          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                        }}
                        title={s.cancellation_reason}
                      >
                        {s.cancellation_reason}
                      </div>
                    )}
                    {blocked && (
                      <div style={{ fontSize: 'var(--font-sm)', color: '#e67e22', fontWeight: 600 }}>
                        Не заполнены размеры
                      </div>
                    )}
                    {/* V18: свап Доставка ↔ Самовывоз. Видна только для active-услуг. */}
                    {isEditable && swapTargetName && s.status !== 'CANCELLED' && (
                      <button
                        className="btn-secondary btn-sm"
                        style={{ display: 'block', marginTop: 6, width: 130, textAlign: 'center' }}
                        title={`Заменить на «${swapTargetName}»`}
                        onClick={async () => {
                          try {
                            // Найдём SKU по имени — берём из глобального справочника
                            const all = await import('../api/sku').then(m => m.getSkus())
                            const target = all.find(sku => sku.name === swapTargetName)
                            if (!target) { showToast(`SKU «${swapTargetName}» не найден`, 'error'); return }
                            await (await import('../api/orders')).swapItemService(orderId, itemId, s.id, target.id)
                            await load(); onRefresh()
                            showToast(`Услуга заменена на «${swapTargetName}»`, 'success')
                          } catch (e: unknown) {
                            showToast((e as any)?.response?.data?.message || 'Ошибка свапа', 'error')
                          }
                        }}
                      >↔ {isSelfPickup ? 'Платная' : 'Самовывоз'}</button>
                    )}
                  </td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    {isEditable && editingPrice === s.id ? (
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
                        <div style={{ display: 'flex', gap: 4 }}>
                          <input
                            value={priceValue}
                            onChange={e => setPriceValue(e.target.value)}
                            style={{ width: 80 }}
                            placeholder={`авто (${Number(s.price).toFixed(0)} ₽)`}
                            autoFocus
                          />
                          <button className="btn-success btn-sm" onClick={savePriceEdit} title="Сохранить">&#10003;</button>
                          <button className="btn-secondary btn-sm" onClick={() => { setEditingPrice(null); setPriceValue('') }} title="Отмена">&#10005;</button>
                        </div>
                        <span style={{ fontSize: 'var(--font-sm)', color: '#888' }}>пусто = авто-расчёт</span>
                      </div>
                    ) : (() => {
                      // У приёма/доставки без ручной цены итог задаёт порог бесплатности
                      // на уровне позиции (цена услуги остаётся ценой SKU) — показываем
                      // то, что реально попадёт в заказ.
                      const shownPrice = isDefaultType && !s.is_manual_price ? item.price : s.price
                      const breakdown = isDefaultType ? null : formatPriceBreakdown(s, item)
                      return (
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
                          <span
                            className={isEditable ? 'inline-edit' : undefined}
                            title={isEditable ? 'Нажмите, чтобы задать цену вручную' : undefined}
                            onClick={() => isEditable && openPriceEdit(s.id)}
                          >
                            {Number(shownPrice).toFixed(2)} &#8381;
                          </span>
                          {/* (ручная) + кнопка «А» — отдельной строкой ниже, чтобы не вылезали
                              в соседнюю колонку «Статус» (была проблема наложения текста). */}
                          {s.is_manual_price && (
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 'var(--font-sm)', color: '#666' }}>
                              (ручная)
                              {isEditable && (
                                <button
                                  className="btn-secondary btn-sm"
                                  onClick={() => void resetServicePriceToAuto(s.id)}
                                  title="Авто-расчёт цены (SKU × параметр позиции)"
                                  style={{ padding: '1px 6px', fontSize: 'var(--font-sm)', lineHeight: 1 }}
                                >А</button>
                              )}
                            </span>
                          )}
                          {breakdown && (
                            <span style={{ fontSize: 'var(--font-sm)', color: '#888' }}>{breakdown}</span>
                          )}
                        </div>
                      )
                    })()}
                  </td>
                  <td style={{ textAlign: 'center' }}>
                    {/* Кнопка ровно та же, что в строке позиции: тот же класс,
                        та же ширина и тот же оранжевый контур, когда исполнителя
                        нет. Раньше здесь был голый оранжевый текст — одно и то
                        же действие выглядело в двух местах по-разному. */}
                    {selfService ? (
                      <span style={{ color: 'var(--c-text-muted)', fontSize: 'var(--font-sm)' }}
                            title="Клиент везёт сам — сотрудник не нужен">не требуется</span>
                    ) : !isEditable ? (
                      !noAssignees ? s.assignees!.map(e => e.name).join(', ') : <span style={{ color: '#aaa' }}>—</span>
                    ) : (
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        disabled={s.status === 'CANCELLED'}
                        onClick={() => openAssign(s.id, s.assignees ?? [])}
                        title={s.status === 'CANCELLED'
                          ? 'Услуга отменена — исполнителя не назначают'
                          : noAssignees
                            ? 'Исполнитель не назначен — нажмите, чтобы назначить'
                            : `Исполнители: ${s.assignees!.map(e => e.name).join(', ')}`}
                        style={{
                          width: 130, textAlign: 'center',
                          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                          ...(noAssignees && s.status !== 'CANCELLED'
                            ? { borderColor: 'var(--c-warning-strong)', color: 'var(--c-warning-strong)' }
                            : {}),
                        }}
                      >
                        {!noAssignees ? s.assignees!.map(e => e.name).join(', ') : 'Исполнители'}
                      </button>
                    )}
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    {!isEditable ? (
                      <Badge status={s.status} labels={SERVICE_STATUS_LABELS} />
                    ) : (
                      <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center', justifyContent: 'flex-end' }}>
                        {/* Селект показываем всегда. Если размеры не заполнены — попытка перевести
                            в IN_PROGRESS/DONE откроет модалку «Заполните размеры», а не молча
                            заблокирует. Селект подсвечен оранжевым, чтобы оператор понимал почему. */}
                        {/* StyledSelect вместо нативного: раскрытый список у <select>
                            рисует ОС, на macOS он тёмно-серый и выбивается из стиля. */}
                        <StyledSelect<string>
                          value={s.status}
                          width={130}
                          ariaLabel="Статус услуги"
                          portal
                          options={[
                            { value: 'CREATED', label: 'Создана' },
                            ...(showAssignHint ? [] : [
                              { value: 'IN_PROGRESS', label: 'В работе' },
                              { value: 'DONE', label: 'Готова' },
                            ]),
                            { value: 'CANCELLED', label: 'Отменена' },
                          ]}
                          onChange={v => changeStatus(s.id, v as ServiceStatus)}
                        />
                      </div>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}

      {/* Модалка-блокер при попытке перевести услугу в работу/готова без размеров.
          Раньше была только подсказка в tooltip. Теперь — явная модалка
          с прямой кнопкой «Заполнить размеры», которая открывает форму редактирования. */}
      {statusBlockModal && (
        <div className="modal-overlay" onClick={() => setStatusBlockModal(null)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <h2>Заполните размеры позиции</h2>
            <p>
              Чтобы перевести услугу в работу, нужно указать <strong>{statusBlockModal.missing}</strong>.
            </p>
            <div className="modal-actions">
              <button className="btn-secondary" onClick={() => setStatusBlockModal(null)}>Закрыть</button>
              <button className="btn-primary" onClick={() => {
                setStatusBlockModal(null)
                onOpenDimensions()
              }}>Заполнить размеры</button>
            </div>
          </div>
        </div>
      )}

      {/* V10: модалка «заполните размеры перед добавлением» удалена —
          SkuPicker не требует размеров, добавлять услугу можно всегда.
          Если размеры нужны для расчёта (BY_AREA/BY_WEIGHT/…), бэк блокирует
          переход услуги в работу/готова — для этого случая есть statusBlockModal. */}

      {assignModal !== null && (() => {
        // Подсказка: какие роли подходят для этого типа позиции — оператор должен
        // понимать, почему список исполнителей в одной услуге отличается от другой.
        // Показываем имена ролей, у которых текущий item_type_id входит в их список.
        const matchingRoles = roles.filter(r => r.item_type_ids.includes(item.item_type_id))
        const itemTypeName = item.item_type_name || `тип #${item.item_type_id}`
        return (
          <div className="modal-overlay" onClick={() => setAssignModal(null)}>
            <div className="modal" onClick={e => e.stopPropagation()}>
              <h2>Назначить исполнителей</h2>
              <div className="notice notice-info" style={{ fontSize: 'var(--font-sm)' }}>
                <div><strong>Тип позиции:</strong> {itemTypeName}</div>
                <div style={{ marginTop: 4 }}>
                  <strong>Видны исполнители:</strong>{' '}
                  {matchingRoles.length > 0 ? (
                    <>с ролью {matchingRoles.map(r => `«${r.name}»`).join(', ')} или без роли (универсалы)</>
                  ) : (
                    <>только без роли (универсалы) — ни одна роль не включает этот тип</>
                  )}
                </div>
              </div>
              <div className="form-group">
                <input
                  value={employeeSearch}
                  onChange={e => setEmployeeSearch(e.target.value)}
                  placeholder="Поиск по имени..."
                />
              </div>
              <div style={{ maxHeight: 240, overflowY: 'auto' }}>
                {filteredEmployees.length === 0 && (
                  <div className="empty">Нет подходящих исполнителей</div>
                )}
                {filteredEmployees.map(emp => {
                  const role = emp.role_id != null ? roles.find(r => r.id === emp.role_id) : null
                  return (
                    <label key={emp.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 0' }}>
                      <input
                        type="checkbox"
                        style={{ width: 'auto' }}
                        checked={selectedEmployees.includes(emp.id)}
                        onChange={e => {
                          if (e.target.checked) setSelectedEmployees(prev => [...prev, emp.id])
                          else setSelectedEmployees(prev => prev.filter(id => id !== emp.id))
                        }}
                      />
                      <span>{emp.name}</span>
                      {/* Бейдж роли — оператор сразу видит, почему именно этот исполнитель подходит. */}
                      {role
                        ? <span style={{
                            fontSize: 'var(--font-sm)', padding: '1px 6px', borderRadius: 8,
                            background: '#ecf0f1', color: '#7f8c8d',
                          }}>{role.name}</span>
                        : <span style={{ fontSize: 'var(--font-sm)', color: '#aaa', fontStyle: 'italic' }}>универсал</span>
                      }
                    </label>
                  )
                })}
              </div>
              <div className="modal-actions">
                <button className="btn-secondary" onClick={() => setAssignModal(null)}>Отмена</button>
                <button className="btn-primary" onClick={saveAssign}>Сохранить</button>
              </div>
            </div>
          </div>
        )
      })()}

      {cancelServiceId !== null && (
        <CancelReasonModal
          title="Отмена услуги"
          subject={(() => {
            const s = services.find(s => s.id === cancelServiceId)
            return s ? `Услуга «${s.sku_name}» будет отменена.` : undefined
          })()}
          onCancel={() => setCancelServiceId(null)}
          onConfirm={confirmCancelService}
        />
      )}

      {skuPickerOpen && (
        <SkuPicker
          item={item}
          excludeSkuIds={activeSkuIds}
          onSelect={skuId => void doAddService(skuId)}
          onClose={() => setSkuPickerOpen(false)}
        />
      )}
    </div>
  )
}

// ---- Item Row ----
function ItemRow({
  item, index, orderId, employees, roles, onRefresh, isEditable, initialPhotos, isDefaultType,
  freshlyAdded, onCancelItem, services, onQuickAssign, onQuickStatus, onPhotosChanged,
}: {
  item: OrderItem
  index: number
  orderId: number
  employees: Employee[]
  roles: EmployeeRole[]
  onRefresh: () => void
  isEditable: boolean
  initialPhotos?: ItemPhoto[]
  /** ПР-021: сообщить родителю новые фото позиции — он их больше не перекачивает. */
  onPhotosChanged?: (itemId: number, photos: ItemPhoto[]) => void
  isDefaultType: boolean
  freshlyAdded?: boolean
  /** V19: открыть модалку отмены позиции в родителе (используется единая CancelReasonModal). */
  onCancelItem: (item: OrderItem) => void
  /** Правка №5: услуги позиции — чтобы показать быстрые действия в строке. */
  services: OrderItemService[]
  onQuickAssign: (item: OrderItem) => void
  onQuickStatus: (item: OrderItem) => void
}) {
  const { showToast } = useToast()
  // Правка №5: сводка по услугам позиции для кнопок быстрых действий.
  const activeServices = services.filter(s => s.status !== 'CANCELLED')
  const needsAssignee = activeServices.some(s => (s.assignees?.length ?? 0) === 0)
  const assigneeSummary = [...new Set(
    activeServices.flatMap(s => (s.assignees ?? []).map(a => a.name))
  )].join(', ') || 'не назначены'
  // Подпись следующего шага показываем только когда услуга одна — иначе
  // «следующий статус» у разных услуг может отличаться.
  const nextStatusLabel = activeServices.length === 1
    ? (activeServices[0].status === 'CREATED' ? 'В работу'
      : activeServices[0].status === 'IN_PROGRESS' ? 'Готово' : null)
    : null
  const [expanded, setExpanded] = useState(!!freshlyAdded)
  const [editDimensions, setEditDimensions] = useState(!!freshlyAdded && isEditable)
  const [editDesc, setEditDesc] = useState(!!freshlyAdded && isEditable)
  const [photos, setPhotos] = useState<{id: number, filename: string, content_type: string, data: string}[]>(
    initialPhotos ? initialPhotos.map(p => ({ id: p.id, filename: p.filename, content_type: p.content_type, data: p.data })) : []
  )
  const [photoPreview, setPhotoPreview] = useState<string | null>(null)
  const [uploadingPhoto, setUploadingPhoto] = useState(false)
  const [photosEditMode, setPhotosEditMode] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [descValue, setDescValue] = useState(item.description || '')
  const [defectsValue, setDefectsValue] = useState(item.defects || '')
  const [dimensions, setDimensions] = useState({
    length: item.length?.toString() || '',
    width: item.width?.toString() || '',
    weight: item.weight?.toString() || '',
    area: item.area?.toString() || '',
    running_meters: item.running_meters?.toString() || '',
  })

  // Загружаем фото при монтировании только если родитель не передал initialPhotos —
  // обычно фото приходят батчем из OrderDetailPage. Fallback нужен для standalone-использования.
  useEffect(() => {
    if (initialPhotos) {
      setPhotos(initialPhotos.map(p => ({ id: p.id, filename: p.filename, content_type: p.content_type, data: p.data })))
      return
    }
    getItemPhotos(orderId, item.id).then(setPhotos).catch(() => {})
  }, [orderId, item.id, initialPhotos])

  /**
   * ПР-024: несколько фото за раз, каждое сжимается перед отправкой. Ошибка
   * одного файла не теряет остальные — в конце показываем, что не загрузилось.
   */
  const handlePhotoUpload = async (files: File[]) => {
    setUploadingPhoto(true)
    const failed: string[] = []
    try {
      for (const file of files) {
        try { await uploadItemPhoto(orderId, item.id, file) }
        catch { failed.push(file.name) }
      }
      const fresh = await getItemPhotos(orderId, item.id)
      setPhotos(fresh)
      onPhotosChanged?.(item.id, fresh)
      if (failed.length > 0) showToast(`Не загрузились: ${failed.join(', ')}`, 'error')
      else if (files.length > 1) showToast(`Загружено фото: ${files.length}`, 'success')
    } catch { showToast('Ошибка загрузки фото', 'error') }
    finally { setUploadingPhoto(false) }
  }

  const handlePhotoDelete = async (photoId: number) => {
    try {
      await deleteItemPhoto(orderId, item.id, photoId)
      setPhotos(prev => prev.filter(p => p.id !== photoId))
      onPhotosChanged?.(item.id, (initialPhotos ?? []).filter(p => p.id !== photoId))
    } catch { showToast('Ошибка удаления фото', 'error') }
  }

  const saveDesc = async () => {
    try {
      await updateOrderItemDescription(orderId, item.id, {
        description: descValue || null,
        defects: defectsValue || null,
      })
      setEditDesc(false)
      onRefresh()
    } catch (e: unknown) { const msg = (e as any)?.response?.data?.message || 'Ошибка сохранения описания'; showToast(msg, 'error') }
  }

  // Ручное редактирование цены позиции удалено: цена = сумма цен услуг, оператор
  // меняет цену только на уровне услуги (там есть ✏️, ✓, кнопка «А» для сброса).

  const saveDimensions = async (opts?: { keepEditing?: boolean, silent?: boolean }) => {
    const fields: { key: keyof typeof dimensions; label: string; max: number }[] = [
      { key: 'length',         label: 'Длина',     max: 50 },
      { key: 'width',          label: 'Ширина',    max: 50 },
      { key: 'weight',         label: 'Вес',       max: 500 },
      { key: 'area',           label: 'Площадь',   max: 2500 },
      { key: 'running_meters', label: 'Пог.метры', max: 1000 },
    ]
    for (const f of fields) {
      const raw = dimensions[f.key]
      if (!raw) continue
      const n = Number(String(raw).replace(',', '.'))
      if (!Number.isFinite(n) || n <= 0) {
        if (!opts?.silent) showToast(`${f.label}: укажите положительное число`, 'error')
        return false
      }
      if (n > f.max) {
        if (!opts?.silent) showToast(`${f.label}: значение слишком большое (максимум ${f.max})`, 'error')
        return false
      }
    }
    try {
      const parseNum = (s: string): number | null => {
        if (!s.trim()) return null
        const n = Number(s.replace(',', '.'))
        return Number.isFinite(n) ? n : null
      }
      const lenN  = parseNum(dimensions.length)
      const widN  = parseNum(dimensions.width)
      let   areaN = parseNum(dimensions.area)
      if (areaN == null && lenN != null && widN != null) {
        areaN = Math.round(lenN * widN * 100) / 100
      }
      await updateOrderItemDimensions(orderId, item.id, {
        length: lenN ?? undefined,
        width:  widN ?? undefined,
        weight: parseNum(dimensions.weight) ?? undefined,
        area:   areaN ?? undefined,
        running_meters: parseNum(dimensions.running_meters) ?? undefined,
      })
      if (!opts?.keepEditing) setEditDimensions(false)
      onRefresh()
      return true
    } catch (e: unknown) {
      if (!opts?.silent) {
        const msg = (e as any)?.response?.data?.message || 'Ошибка сохранения размеров'
        showToast(msg, 'error')
      }
      return false
    }
  }

  // V19 (#4): автосохранение размеров при потере фокуса.
  // Если оператор переключился на что-то другое (например, нажал «+ Добавить услугу»),
  // последние введённые значения уже в БД — бэк не скажет «размеры не заполнены».
  // silent=true чтобы не спамить тостами, keepEditing=true чтобы поле осталось активным.
  const handleDimensionBlur = () => { void saveDimensions({ keepEditing: true, silent: true }) }

  return (
    <>
      <tr>
        <td>
          <button
            className="btn-secondary btn-sm"
            onClick={() => setExpanded(e => !e)}
            style={{ marginRight: 8 }}
          >
            {expanded ? '▲' : '▼'}
          </button>
          #{index}
        </td>
        <td>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {photos.length > 0 && (
              <img
                src={`data:${photos[0].content_type};base64,${photos[0].data}`}
                alt=""
                onClick={e => { e.stopPropagation(); setPhotoPreview(`data:${photos[0].content_type};base64,${photos[0].data}`) }}
                style={{
                  width: 40, height: 40, objectFit: 'cover', borderRadius: 4,
                  border: '1px solid #ddd', cursor: 'pointer', flexShrink: 0,
                }}
                title={photos.length > 1 ? `+${photos.length - 1} фото` : ''}
              />
            )}
            <span>{item.item_type_name ?? `Тип #${item.item_type_id}`}</span>
          </div>
        </td>
        <td>
          {isEditable && editDesc ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <input
                value={descValue}
                onChange={e => setDescValue(e.target.value)}
                placeholder="Описание"
                style={{ width: '100%' }}
                // autoFocus только когда позиция «свежеподнятая» — иначе при
                // случайном клике на ✏️ пользователь не теряет фокус из других мест.
                autoFocus={freshlyAdded}
              />
              <input
                value={defectsValue}
                onChange={e => setDefectsValue(e.target.value)}
                placeholder="Дефекты"
                style={{ width: '100%' }}
              />
              {/* tabIndex=-1 на ✓/✕ — Tab проходит мимо них к следующей позиции
                  (или к полям размеров), фидбэк 11 мая по tab-порядку. Кнопки
                  остаются кликабельными. */}
              <div style={{ display: 'flex', gap: 4 }}>
                <button className="btn-success btn-sm" tabIndex={-1} onClick={saveDesc}>&#10003;</button>
                <button className="btn-secondary btn-sm" tabIndex={-1} onClick={() => { setEditDesc(false); setDescValue(item.description || ''); setDefectsValue(item.defects || '') }}>&#10005;</button>
              </div>
            </div>
          ) : (
            <div
              className={isEditable ? 'inline-edit' : undefined}
              title={isEditable ? 'Нажмите, чтобы изменить описание и дефекты' : undefined}
              onClick={() => isEditable && setEditDesc(true)}
            >
              <div>{item.description || '—'}</div>
              {item.defects && (
                <div style={{ fontSize: 'var(--font-sm)', color: '#e67e22', marginTop: 2 }}>
                  Дефекты: {item.defects}
                </div>
              )}
            </div>
          )}
        </td>
        <td>
          {isEditable && editDimensions ? (
            <div style={{ display: 'flex', gap: 4, flexDirection: 'column' }}>
              <div style={{ display: 'flex', gap: 4 }}>
                <input
                  type="text" inputMode="decimal" pattern="[0-9.,]*" onBlur={handleDimensionBlur}
                  placeholder="Длина"
                  value={dimensions.length}
                  onChange={e => setDimensions(d => {
                    // Авто-площадь = L × W (если оператор не задал руками)
                    const lenVal = e.target.value
                    const widNum = d.width ? Number(d.width) : null
                    const lenNum = lenVal ? Number(lenVal) : null
                    const autoArea = (lenNum != null && widNum != null)
                      ? String(Math.round(lenNum * widNum * 100) / 100)
                      : d.area
                    return {...d, length: lenVal, area: autoArea}
                  })}
                  style={{ width: 60 }}
                />
                <input
                  type="text" inputMode="decimal" pattern="[0-9.,]*" onBlur={handleDimensionBlur}
                  placeholder="Ширина"
                  value={dimensions.width}
                  onChange={e => setDimensions(d => {
                    const widVal = e.target.value
                    const lenNum = d.length ? Number(d.length) : null
                    const widNum = widVal ? Number(widVal) : null
                    const autoArea = (lenNum != null && widNum != null)
                      ? String(Math.round(lenNum * widNum * 100) / 100)
                      : d.area
                    return {...d, width: widVal, area: autoArea}
                  })}
                  style={{ width: 60 }}
                />
                <input
                  type="text" inputMode="decimal" pattern="[0-9.,]*" onBlur={handleDimensionBlur}
                  placeholder="Вес"
                  value={dimensions.weight}
                  onChange={e => setDimensions(d => ({...d, weight: e.target.value}))}
                  style={{ width: 60 }}
                />
              </div>
              <div style={{ display: 'flex', gap: 4 }}>
                <input
                  type="text" inputMode="decimal" pattern="[0-9.,]*" onBlur={handleDimensionBlur}
                  placeholder="Площадь"
                  value={dimensions.area}
                  onChange={e => setDimensions(d => ({...d, area: e.target.value}))}
                  style={{ width: 60 }}
                />
                <input
                  type="text" inputMode="decimal" pattern="[0-9.,]*" onBlur={handleDimensionBlur}
                  placeholder="Пог.м"
                  value={dimensions.running_meters}
                  onChange={e => setDimensions(d => ({...d, running_meters: e.target.value}))}
                  style={{ width: 60 }}
                />
              </div>
              <div style={{ display: 'flex', gap: 4 }}>
                <button className="btn-success btn-sm" tabIndex={-1} onClick={() => void saveDimensions()}>&#10003;</button>
                <button className="btn-secondary btn-sm" tabIndex={-1} onClick={() => setEditDimensions(false)}>&#10005;</button>
              </div>
            </div>
          ) : (
            <span
              className={isEditable ? 'inline-edit' : undefined}
              title={isEditable ? 'Нажмите, чтобы изменить размеры' : undefined}
              onClick={() => isEditable && setEditDimensions(true)}
            >
              {item.length ? `${item.length}×${item.width || 0}` : '—'}
              {item.weight ? ` (${item.weight}кг)` : ''}
              {item.area ? ` S=${item.area}` : ''}
              {item.running_meters ? ` ${item.running_meters}п.м.` : ''}
            </span>
          )}
          {/* ПР-002: однотипные изделия одной позицией — размеры на штуку, цена за все. */}
          {(item.quantity ?? 1) > 1 && (
            <div style={{ fontWeight: 600 }}>
              × {item.quantity} шт.
              {item.area ? <span style={{ fontWeight: 400, color: 'var(--c-text-secondary)' }}> · всего {(Number(item.area) * (item.quantity ?? 1)).toFixed(2)} м²</span> : null}
            </div>
          )}
          {isEditable && !isDefaultType && item.status !== 'CANCELLED' && (
            <div style={{ display: 'flex', gap: 6, fontSize: 'var(--font-sm)' }}>
              <span
                className="inline-edit"
                title="Сколько одинаковых изделий в позиции"
                onClick={async () => {
                  const raw = prompt('Количество одинаковых изделий в позиции, шт.:', String(item.quantity ?? 1))
                  const q = raw == null ? NaN : parseInt(raw, 10)
                  if (!q || q < 1 || q === (item.quantity ?? 1)) return
                  try { await setItemQuantity(orderId, item.id, q); onRefresh() }
                  catch (e: unknown) { showToast((e as any)?.response?.data?.message || 'Не удалось изменить количество', 'error') }
                }}
              >кол-во</span>
              {(item.quantity ?? 1) > 1 && (
                <span
                  className="inline-edit"
                  title="Вынести одну штуку отдельной позицией — если с конкретным изделием надо работать отдельно"
                  onClick={async () => {
                    try { await splitOneItem(orderId, item.id); onRefresh() }
                    catch (e: unknown) { showToast((e as any)?.response?.data?.message || 'Не удалось отделить', 'error') }
                  }}
                >отделить 1 шт.</span>
              )}
            </div>
          )}
        </td>
        <td><Badge status={item.status} labels={ITEM_STATUS_LABELS} /></td>
        {/* Цена позиции — только чтение. Сумма цен услуг этой позиции. Если оператору
            нужно подкрутить — пусть правит цену конкретной услуги (там есть ✏️ и «А»). */}
        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
          {Number(item.price).toFixed(2)} &#8381;
          {/* ПР-017: в гарантийном заказе — сколько позиция стоила изначально. */}
          {item.warranty_original_price != null && Number(item.warranty_original_price) > 0 && (
            <div style={{ fontSize: 'var(--font-sm)', color: 'var(--c-text-secondary)' }}>
              было {Number(item.warranty_original_price).toFixed(0)} ₽
            </div>
          )}
        </td>
        {isEditable && (
          <td style={{ textAlign: 'right' }}>
            {/* Правка №5: быстрые действия прямо из списка позиций — оператору
                больше не нужно раскрывать каждую позицию, чтобы назначить
                исполнителя или сдвинуть статус. «Дубль»/«Отменить» ужаты до
                иконок, чтобы освободить место. */}
            {/* Подпись кнопки одна и та же в обоих состояниях — «Исполнители».
                Раньше она называлась то «Назначить», то «Исполнители» в
                зависимости от того, назначен кто-то или нет, и глаз каждый раз
                искал её заново. Разницу показывает оранжевый контур и подсказка. */}
            <div style={{ display: 'inline-flex', gap: 4, justifyContent: 'flex-end', alignItems: 'center', whiteSpace: 'nowrap' }}>
              {item.status !== 'CANCELLED' && activeServices.length > 0 && (
                <>
                  <button
                    className="btn-secondary btn-sm"
                    title={needsAssignee ? 'Исполнитель не назначен — нажмите, чтобы назначить' : `Исполнители: ${assigneeSummary}`}
                    // Пока исполнителя нет — подсвечиваем оранжевым контуром: это
                    // блокирует смену статуса, оператор должен начать отсюда.
                    style={{
                      width: 130, textAlign: 'center',
                      ...(needsAssignee
                        ? { borderColor: 'var(--c-warning-strong)', color: 'var(--c-warning-strong)' }
                        : {}),
                    }}
                    onClick={() => onQuickAssign(item)}
                  >Исполнители</button>
                  {/* Статус недоступен без исполнителя — бэк всё равно откажет
                      («Невозможно сменить статус: не назначен исполнитель»),
                      поэтому кнопку гасим, а не даём напороться на ошибку. */}
                  <button
                    className="btn-secondary btn-sm"
                    disabled={needsAssignee}
                    style={{ width: 74, textAlign: 'center' }}
                    title={needsAssignee
                      ? 'Сначала назначьте исполнителя'
                      : (nextStatusLabel ? `Перевести услугу: ${nextStatusLabel}` : 'Сменить статус услуги')}
                    onClick={() => onQuickStatus(item)}
                  >Статус ▾</button>
                </>
              )}
              <button
                className="btn-secondary btn-sm"
                style={{ width: 34, textAlign: 'center' }}
                onClick={async () => {
                  try {
                    await duplicateItem(orderId, item.id)
                    onRefresh()
                  } catch (e: unknown) { const msg = (e as any)?.response?.data?.message || 'Ошибка дублирования позиции'; showToast(msg, 'error') }
                }}
                title="Дублировать позицию"
              >⧉</button>
              {/* V19 (#11): кнопка отмены позиции — работает даже если на позиции нет услуг.
                  Раньше оператор не мог отменить «пустую» позицию (некого было отменять). */}
              {item.status !== 'CANCELLED' ? (
                <button
                  className="btn-danger btn-sm"
                  style={{ width: 34, textAlign: 'center' }}
                  title="Отменить позицию"
                  onClick={() => onCancelItem(item)}
                >×</button>
              ) : (
                // Заглушка вместо отсутствующей кнопки — иначе у отменённой
                // позиции остальные кнопки съезжают вправо.
                <span style={{ width: 34, display: 'inline-block' }} />
              )}
            </div>
          </td>
        )}
      </tr>
      {expanded && (
        <tr>
          <td colSpan={isEditable ? 7 : 6} style={{ background: '#f8f9fa', padding: '12px 0 12px 20px' }}>
            {/* Раскладка развёрнутой позиции: слева услуги — с ними работают,
                справа фото — на них смотрят. Раньше блоки шли друг под другом,
                и таблица услуг занимала половину ширины, а вторая половина
                пустовала. */}
            <div className="item-expanded">
            <ServicesPanel orderId={orderId} item={item} itemTypeId={item.item_type_id} employees={employees} roles={roles} onRefresh={onRefresh} isEditable={isEditable} onOpenDimensions={() => setEditDimensions(true)} isDefaultType={isDefaultType} />
            <div style={{ ...subCard, marginBottom: 0 }}>
              {/* В узкой правой колонке заголовок и кнопки не помещаются в строку,
                  поэтому кнопки идут под ним и во всю ширину колонки: так они
                  одинаковой ширины между собой и упираются в тот же правый край,
                  что «+ Добавить позицию» в шапке блока. */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', minHeight: 34, gap: 8 }}>
                  <h4 style={{ margin: 0 }}>Фото</h4>
                  {/* Без этой подписи между заголовком и кнопкой зияла пустая
                      полоса, и было непонятно — фото нет или они не загрузились. */}
                  {photos.length === 0 && (
                    <span style={{ fontSize: 'var(--font-sm)', color: 'var(--c-text-muted)' }}>
                      не загружены
                    </span>
                  )}
                </div>
                {isEditable && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {photos.length > 0 && (
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => setPhotosEditMode(m => !m)}
                        style={photosEditMode ? { background: '#e67e22', color: '#fff', borderColor: '#e67e22' } : undefined}
                      >
                        {photosEditMode ? 'Готово' : 'Редактировать фото'}
                      </button>
                    )}
                    <button
                      className="btn-secondary"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={uploadingPhoto}
                    >
                      {uploadingPhoto ? 'Загрузка...' : 'Добавить фото'}
                    </button>
                    <input
                      ref={el => { fileInputRef.current = el }}
                      type="file"
                      accept="image/*"
                      multiple
                      style={{ display: 'none' }}
                      onChange={e => {
                        const files = Array.from(e.target.files ?? [])
                        if (files.length > 0) { void handlePhotoUpload(files) }
                        e.target.value = ''
                      }}
                    />
                  </div>
                )}
              </div>
              {photos.length > 0 && (
                <>
                  {isEditable && photosEditMode && (
                    <div style={{ marginBottom: 6, color: '#e67e22', fontSize: 'var(--font-sm)' }}>
                      Нажмите ✕ на фото — удалит. Нажмите «Готово» когда закончили.
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: 8, overflowX: 'auto', paddingBottom: 4 }}>
                    {photos.map(p => (
                      <div key={p.id} style={{ position: 'relative', flexShrink: 0 }}>
                        <img
                          src={`data:${p.content_type};base64,${p.data}`}
                          alt={p.filename}
                          style={{
                            width: 80, height: 80, objectFit: 'cover', borderRadius: 4,
                            cursor: 'pointer',
                            border: photosEditMode ? '2px solid #e67e22' : '1px solid #ddd',
                          }}
                          onClick={() => setPhotoPreview(`data:${p.content_type};base64,${p.data}`)}
                        />
                        {isEditable && photosEditMode && (
                          <button
                            onClick={() => void handlePhotoDelete(p.id)}
                            title="Удалить фото"
                            style={{
                              position: 'absolute', top: -6, right: -6,
                              width: 22, height: 22, borderRadius: '50%',
                              background: '#e74c3c', color: '#fff', border: '2px solid #fff',
                              cursor: 'pointer', fontSize: 'var(--font-sm)', lineHeight: '18px',
                              padding: 0, textAlign: 'center',
                              boxShadow: '0 1px 3px rgba(0,0,0,0.3)',
                            }}
                          >&times;</button>
                        )}
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
            {photoPreview && (
              <div
                className="modal-overlay"
                onClick={() => setPhotoPreview(null)}
                style={{ zIndex: 1000 }}
              >
                <div onClick={e => e.stopPropagation()} style={{ maxWidth: '90vw', maxHeight: '90vh' }}>
                  <img
                    src={photoPreview}
                    alt="preview"
                    style={{ maxWidth: '90vw', maxHeight: '85vh', borderRadius: 8 }}
                  />
                  <div style={{ textAlign: 'center', marginTop: 8 }}>
                    <button className="btn-secondary" onClick={() => setPhotoPreview(null)}>Закрыть</button>
                  </div>
                </div>
              </div>
            )}
            </div>
          </td>
        </tr>
      )}
    </>
  )
}

/**
 * Правка №5: попап быстрых действий по позиции — назначить исполнителя и
 * сменить статус, не раскрывая строку позиции и не заходя в карточку.
 *
 * Открывается, когда у позиции несколько услуг (нужно выбрать, к какой относится
 * действие) либо когда оператор жмёт «Назначить». Для позиции с одной услугой
 * смена статуса выполняется сразу, без этого окна.
 */
function QuickItemActionsModal({
  orderId, item, mode, services, employees, roles, onClose, onDone,
}: {
  orderId: number
  item: OrderItem
  /** С чего открылось окно: 'assign' — назначение, 'status' — смена статуса. */
  mode: 'assign' | 'status'
  services: OrderItemService[]
  employees: Employee[]
  roles: EmployeeRole[]
  onClose: () => void
  onDone: () => void | Promise<void>
}) {
  const { showToast } = useToast()
  // Если услуга одна, промежуточный выбор услуги не нужен: сразу раскрываем
  // список исполнителей. Оператор жал «Назначить» — он и должен его увидеть.
  const [assignFor, setAssignFor] = useState<number | null>(
    mode === 'assign' && services.length === 1 ? services[0].id : null
  )
  const [picked, setPicked] = useState<number[]>(
    mode === 'assign' && services.length === 1
      ? (services[0].assignees ?? []).map(a => a.id)
      : []
  )
  const [busy, setBusy] = useState(false)
  useEscapeClose(true, onClose)

  // Те же правила подбора исполнителей, что в развёрнутой панели услуг:
  // сотрудник без роли — универсал, иначе роль должна включать тип позиции.
  const suitable = employees.filter(e => {
    if (e.role_id == null) return true
    const role = roles.find(r => r.id === e.role_id)
    return !role || role.item_type_ids.includes(item.item_type_id)
  })

  const changeStatus = async (svc: OrderItemService, next: ServiceStatus) => {
    setBusy(true)
    try {
      await updateServiceStatus(orderId, item.id, svc.id, { status: next })
      await onDone()
      onClose()
    } catch (e: unknown) {
      showToast((e as any)?.response?.data?.message || 'Ошибка смены статуса', 'error')
    } finally { setBusy(false) }
  }

  const saveAssignees = async (svcId: number) => {
    setBusy(true)
    try {
      await assignServiceEmployees(orderId, item.id, svcId, { employee_ids: picked })
      await onDone()
      setAssignFor(null)
    } catch (e: unknown) {
      showToast((e as any)?.response?.data?.message || 'Ошибка назначения', 'error')
    } finally { setBusy(false) }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 620 }}>
        <h2 style={{ marginTop: 0 }}>
          {item.item_type_name || `Позиция #${item.id}`}
        </h2>
        <div style={{ color: '#7f8c8d', fontSize: 'var(--font-sm)', marginTop: -8, marginBottom: 14 }}>
          {item.description || 'без описания'}
        </div>

        {services.length === 0 ? (
          <div style={{ color: '#999', padding: '12px 0' }}>У позиции нет активных услуг.</div>
        ) : services.map(svc => {
          const assignees = svc.assignees ?? []
          const noAssignee = assignees.length === 0
          // Куда можно перевести услугу. CREATED ↔ IN_PROGRESS ↔ DONE в обе
          // стороны: оператор должен уметь и откатить ошибочный переход.
          const targets: ServiceStatus[] =
            (['CREATED', 'IN_PROGRESS', 'DONE'] as ServiceStatus[]).filter(s => s !== svc.status)
          return (
            <div key={svc.id} style={{
              border: '1px solid #e6e9ea', borderRadius: 6, padding: 10, marginBottom: 10,
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ minWidth: 0 }}>
                  <strong>{svc.sku_name || `Услуга #${svc.id}`}</strong>
                  <div style={{ fontSize: 'var(--font-sm)', color: '#7f8c8d', marginTop: 2 }}>
                    Исполнители: {assignees.length > 0 ? assignees.map(a => a.name).join(', ') : 'не назначены'}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                  <Badge status={svc.status} labels={SERVICE_STATUS_LABELS} />
                  {/* В режиме смены статуса кнопка «Исполнители» не нужна —
                      оператор пришёл сюда за статусом, лишний выбор мешает. */}
                  {mode === 'assign' && (
                    <button
                      className="btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() => {
                        setAssignFor(assignFor === svc.id ? null : svc.id)
                        setPicked(assignees.map(a => a.id))
                      }}
                    >Исполнители</button>
                  )}
                  {mode === 'status' && (
                    /* Выпадающий выбор целевого статуса вместо одной кнопки
                       «следующий шаг» — оператор видит все доступные переходы. */
                    <StyledSelect<string>
                      value=""
                      width={170}
                      disabled={busy || noAssignee}
                      ariaLabel="Перевести услугу в статус"
                      portal
                      placeholder={noAssignee ? 'Нужен исполнитель' : 'Перевести в…'}
                      options={targets.map(s => ({ value: s, label: SERVICE_STATUS_LABELS[s] ?? s }))}
                      onChange={v => void changeStatus(svc, v as ServiceStatus)}
                    />
                  )}
                </div>
              </div>

              {assignFor === svc.id && (
                <div style={{ marginTop: 10, borderTop: '1px solid #eee', paddingTop: 10 }}>
                  <div style={{ maxHeight: 190, overflowY: 'auto', marginBottom: 8 }}>
                    {suitable.length === 0 ? (
                      <div style={{ color: '#999', fontSize: 'var(--font-sm)' }}>Нет подходящих сотрудников</div>
                    ) : suitable.map(emp => (
                      <label key={emp.id} style={{
                        display: 'flex', alignItems: 'center', gap: 8, padding: '4px 2px', cursor: 'pointer',
                      }}>
                        <input
                          type="checkbox"
                          checked={picked.includes(emp.id)}
                          onChange={() => setPicked(p =>
                            p.includes(emp.id) ? p.filter(x => x !== emp.id) : [...p, emp.id])}
                          style={{ width: 'auto' }}
                        />
                        <span>{emp.name}</span>
                      </label>
                    ))}
                  </div>
                  {/* Только «Применить»: передумал — есть «Закрыть» у всего окна,
                      отдельная «Отмена» рядом только запутывает. */}
                  <button className="btn-primary btn-sm" disabled={busy} onClick={() => void saveAssignees(svc.id)}>
                    Применить
                  </button>
                </div>
              )}
            </div>
          )
        })}

        <div className="modal-actions">
          <button className="btn-secondary" onClick={onClose}>Закрыть</button>
        </div>
      </div>
    </div>
  )
}

// ---- Main Page ----
/** Типы служебных позиций, которые заказ добавляет сам (auto-add SKU). */
/** Стабильный пустой список: новый [] на каждой перерисовке сбрасывал фото позиции. */
const NO_PHOTOS: ItemPhoto[] = []

const SERVICE_ITEM_TYPE_NAMES = new Set(['Приём', 'Доставка', 'Оформление'])

export default function OrderDetailPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { showToast } = useToast()
  const { isReadonly } = useAuth()
  const orderId = Number(id)

  // Скрывать отменённые позиции (тумблер в карточке + автоматически в PDF).
  // V19 (#1): по дефолту отменённые СКРЫТЫ — оператор видит только активные.
  // Чтобы посмотреть отменённые — снимает галку.
  const [hideCanceledItems, setHideCanceledItems] = useState(true)
  // V19 (#3): отмена позиции — через единую CancelReasonModal, а не браузерный prompt().
  const [cancelItem, setCancelItem] = useState<OrderItem | null>(null)
  const [order, setOrder] = useState<Order | null>(null)
  const [items, setItems] = useState<OrderItem[]>([])
  // Все фото по заказу одним батчем — раздаём в ItemRow через initialPhotos.
  // До этого ItemRow сам fetch'ил фото на mount → N запросов на N позиций.
  const [photosByItemId, setPhotosByItemId] = useState<Map<number, ItemPhoto[]>>(new Map())
  // ID позиций, которые оператор только что добавил в этой сессии. ItemRow
  // по этому флагу автоматически раскрывается и фокусит поле описания
  // (Спринт A.4, замечание Миши: «не заставляй раскрывать каждую вручную»).
  // Сбрасывается при уходе со страницы — повторно не сработает.
  const [freshlyAddedIds, setFreshlyAddedIds] = useState<Set<number>>(new Set())
  const [history, setHistory] = useState<OrderStatusHistory[]>([])
  const [itemTypes, setItemTypes] = useState<ItemType[]>([])
  const [employees, setEmployees] = useState<Employee[]>([])
  // Роли — для фильтрации списка исполнителей при назначении услуги (по типу позиции).
  const [roles, setRoles] = useState<EmployeeRole[]>([])
  const [loading, setLoading] = useState(true)
  const [showAddItem, setShowAddItem] = useState(false)
  const [showPay, setShowPay] = useState(false)
  const [showDeliverAndPay, setShowDeliverAndPay] = useState(false)
  const [showWarranty, setShowWarranty] = useState(false)
  // ПР-017: перевод этого заказа в гарантийный и гарантии, созданные по нему.
  const [convertCandidates, setConvertCandidates] = useState<Order[] | null>(null)
  const [warrantyChildren, setWarrantyChildren] = useState<Order[]>([])
  // ПР-006: зоны доставки по координатам адресов — перечитываем при смене адреса.
  const [zones, setZones] = useState<Awaited<ReturnType<typeof getDeliveryZones>> | null>(null)
  const hasOrder = !!order
  useEffect(() => {
    if (!hasOrder) return
    getDeliveryZones(orderId).then(setZones).catch(() => setZones(null))
  }, [orderId, hasOrder, order?.pickup_lat, order?.pickup_lon, order?.delivery_lat, order?.delivery_lon])
  useEffect(() => {
    getWarrantyOrders(orderId).then(setWarrantyChildren).catch(() => setWarrantyChildren([]))
  }, [orderId])
  const [error, setError] = useState('')
  const [orderModifiers, setOrderModifiers] = useState<OrderModifier[]>([])
  const [allModifiers, setAllModifiers] = useState<PriceModifier[]>([])
  // V19: модификаторы которые уже на клиенте — чтобы скрывать кнопку «→ клиенту» для них.
  const [clientModifierIds, setClientModifierIds] = useState<Set<number>>(new Set())
  // Флаг is_problem подгружается сразу с загрузкой заказа — чтобы был красный
  // алерт «Проблемный клиент» прямо на странице заказа, а не только в модалке
  // карточки клиента.
  const [clientIsProblem, setClientIsProblem] = useState<boolean>(false)
  /** Правка №5: услуги по позициям — для быстрых действий из списка позиций. */
  const [servicesByItem, setServicesByItem] = useState<Map<number, OrderItemService[]>>(new Map())
  /**
   * Правка №5: попап быстрых действий по позиции.
   * mode задаёт, с чего он открывается — с назначения исполнителей или со смены
   * статуса. Если услуга у позиции одна, промежуточный выбор услуги пропускается.
   */
  const [quickItem, setQuickItem] = useState<{ item: OrderItem; mode: 'assign' | 'status' } | null>(null)

  const handleQuickAssign = (item: OrderItem) => setQuickItem({ item, mode: 'assign' })
  const handleQuickStatus = (item: OrderItem) => setQuickItem({ item, mode: 'status' })
  const [showClientCard, setShowClientCard] = useState<Client | null>(null)
  const [clientCardMods, setClientCardMods] = useState<PriceModifier[]>([])
  const [clientEvents, setClientEvents] = useState<{id: number, client_id: number, event_type: string, description: string, created_at: string}[]>([])
  const [newEventNote, setNewEventNote] = useState('')
  const [commentValue, setCommentValue] = useState('')
  const [commentSaved, setCommentSaved] = useState(false)
  /** Есть ли несохранённая правка в комментарии — чтобы перезагрузка её не стёрла. */
  const commentDirtyRef = useRef(false)

  /** Компактная метка слева от строки «Логистики и деталей». */
  const detailsRowLabel: React.CSSProperties = {
    flex: '0 0 74px', fontWeight: 600, fontSize: 'var(--font-sm)', color: 'var(--c-text)',
  }
  const [detailsSaved, setDetailsSaved] = useState(false)
  const [mapVisible, setMapVisible] = useState(false)

  // Карта сворачивается по Esc — как модалки. Подписка активна только пока
  // карта развёрнута, поэтому Esc в других местах страницы ничего не задевает.
  useEscapeClose(mapVisible, () => setMapVisible(false))

  const [confirmAction, setConfirmAction] = useState<{title: string, message: string, action: () => void} | null>(null)
  /** V44: корректировки ковров производством — блок «что поправили в цеху». */
  const [adjustments, setAdjustments] = useState<OrderItemAdjustment[]>([])
  /** V45: возвраты и компенсации по претензиям (правка №3 от 19.09). */
  const [refunds, setRefunds] = useState<OrderRefund[]>([])
  /** V54 (ТЗ v2, блок 6): договоры этого юрлица — по ним считается цена за м². */
  const [clientContracts, setClientContracts] = useState<Contract[]>([])
  const [showRefund, setShowRefund] = useState(false)
  const [details, setDetails] = useState({
    pickup_address: '',
    delivery_address: '',
    // V18: квартира — отдельно от адреса.
    pickup_apartment: '',
    delivery_apartment: '',
    legacy_id: '' as string,
    pickup_date: '',
    pickup_time_slot: '',
    delivery_date: '',
    delivery_time_slot: '',
    pickup_district: '',
    delivery_district: '',
    pickup_lat: null as number | null,
    pickup_lon: null as number | null,
    delivery_lat: null as number | null,
    delivery_lon: null as number | null,
  })

  /**
   * ПР-021: фото заказа — отдельным запросом в фоне, один раз при открытии.
   * Обычные обновления заказа (смена статуса, правка позиции) их не перекачивают:
   * позиция сама обновляет свои фото после загрузки и удаления.
   */
  const loadPhotos = async () => {
    try {
      const allPhotos = await getAllOrderPhotos(orderId)
      const grouped = new Map<number, ItemPhoto[]>()
      allPhotos.forEach(p => {
        const arr = grouped.get(p.order_item_id) || []
        arr.push(p)
        grouped.set(p.order_item_id, arr)
      })
      setPhotosByItemId(grouped)
    } catch { /* фото не критичны для работы с заказом */ }
  }
  useEffect(() => { void loadPhotos() }, [orderId])

  const loadOrder = async () => {
    try {
      // ПР-021: фото не ждём — их грузит loadPhotos отдельно, карточка
      // открывается сразу. Раньше заказ с 4+ фото открывался 20–30 секунд.
      const [o, its, hist, allSvc] = await Promise.all([
        getOrder(orderId),
        getOrderItems(orderId),
        getOrderHistory(orderId),
        // Правка №5: услуги всех позиций одним запросом — нужны для быстрых
        // действий прямо в строке позиции (сколько услуг, назначен ли исполнитель).
        getAllOrderServices(orderId).catch(() => []),
      ])
      setOrder(o)
      setItems(its)
      setHistory(hist)
      const svcMap = new Map<number, OrderItemService[]>()
      allSvc.forEach(s => {
        const arr = svcMap.get(s.order_item_id) || []
        arr.push(s as unknown as OrderItemService)
        svcMap.set(s.order_item_id, arr)
      })
      setServicesByItem(svcMap)
      getOrderModifiers(orderId).then(setOrderModifiers).catch(() => {})
      // V44: что поправило производство — список короткий, тянем вместе с заказом,
      // чтобы блок обновлялся и после правок с телефона (страница живёт открытой).
      getOrderAdjustments(orderId).then(setAdjustments).catch(() => {})
      getOrderRefunds(orderId).then(setRefunds).catch(() => {})
      // V19: подгружаем модификаторы клиента, чтобы знать какие уже у него есть.
      if (o.client_id) {
        getClientModifiers(o.client_id).then(mods => {
          setClientModifierIds(new Set(mods.map(m => m.id)))
        }).catch(() => setClientModifierIds(new Set()))
        // Флаг «Проблемный клиент» — для алерта на странице заказа.
        getClient(o.client_id).then(c => setClientIsProblem(!!c.is_problem)).catch(() => setClientIsProblem(false))
        // Договоры юрлица: у частника список пустой и блок контракта не показывается.
        contractsApi.list({ clientId: o.client_id, activeOnly: true })
          .then(setClientContracts).catch(() => setClientContracts([]))
      } else {
        setClientModifierIds(new Set())
        setClientIsProblem(false)
        setClientContracts([])
      }
      // Не затираем недописанную заметку: loadOrder дёргается после любой мутации
      // на странице (добавили позицию, сменили статус), а поле теперь открыто всегда.
      if (!commentDirtyRef.current) setCommentValue(o.comment ?? '')
      const fresh = {
        pickup_address: o.pickup_address ?? '',
        delivery_address: o.delivery_address ?? '',
        pickup_apartment: o.pickup_apartment ?? '',
        delivery_apartment: o.delivery_apartment ?? '',
        legacy_id: o.legacy_id?.toString() ?? '',
        pickup_date: o.pickup_date ?? '',
        pickup_time_slot: o.pickup_time_slot ?? '',
        delivery_date: o.delivery_date ?? '',
        delivery_time_slot: o.delivery_time_slot ?? '',
        pickup_district: o.pickup_district ?? '',
        delivery_district: o.delivery_district ?? '',
        pickup_lat: o.pickup_lat,
        pickup_lon: o.pickup_lon,
        delivery_lat: o.delivery_lat,
        delivery_lon: o.delivery_lon,
      }
      // Снимок для сравнения на blur — обновляем вместе с самими полями,
      // иначе первый же уход фокуса после перезагрузки слал бы данные заново.
      savedDetailsRef.current = JSON.stringify(fresh)
      setDetails(fresh)
      // Возвращаем свежий заказ: вызывающему иногда нужна новая сумма сразу
      // после мутации, а setOrder к этому моменту ещё не применился.
      return o
    } catch {
      setError('Ошибка загрузки заказа')
      return undefined
    }
  }

  useEffect(() => {
    setLoading(true)
    Promise.all([
      loadOrder(),
      getItemTypes().then(setItemTypes),
      getEmployees().then(setEmployees),
      getEmployeeRoles().then(setRoles).catch(() => {}),
      getPriceModifiers().then(setAllModifiers).catch(() => {}),
    ]).finally(() => setLoading(false))
  }, [orderId])

  /**
   * Правка №3: подтягиваем статусы, пока страница открыта.
   *
   * Типичная жалоба «услуга Готова, а позиция Создана» возникала не из-за бэка
   * (там пересчёт корректный), а из-за того, что оператор держал заказ открытым
   * на компьютере, пока стирщик менял статус с телефона. Страница показывала
   * снимок на момент загрузки.
   *
   * Обновляем только order/items/history — НЕ трогаем состояние форм
   * (details, commentValue), иначе фоновое обновление затрёт то, что оператор
   * прямо сейчас печатает в полях адреса или комментария.
   */
  useEffect(() => {
    if (!orderId) return
    let cancelled = false
    const refreshStatuses = async () => {
      if (document.hidden) return
      try {
        const [o, its] = await Promise.all([getOrder(orderId), getOrderItems(orderId)])
        if (cancelled) return
        setOrder(o)
        setItems(its)
      } catch { /* сеть моргнула — попробуем на следующем тике */ }
    }
    const timer = setInterval(refreshStatuses, 20000)
    // Возврат на вкладку — самый частый момент, когда данные уже устарели.
    document.addEventListener('visibilitychange', refreshStatuses)
    window.addEventListener('focus', refreshStatuses)
    return () => {
      cancelled = true
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refreshStatuses)
      window.removeEventListener('focus', refreshStatuses)
    }
  }, [orderId])

  // V17 presence: пока страница открыта — пингуем бэк раз в 15 сек. Бэк не шлёт нам
  // уведомления по этому заказу, пока мы тут (мы и так всё видим). Heartbeat TTL=30с,
  // так что если вкладка свернётся/упадёт — за 30с автоматически «уйдём».
  useEffect(() => {
    if (!orderId) return
    const ping = () => {
      fetch(`/api/presence/order/${orderId}`, {
        method: 'POST', credentials: 'include',
      }).catch(() => {})
    }
    ping()
    const id = setInterval(ping, 15000)
    return () => {
      clearInterval(id)
      fetch(`/api/presence/order/${orderId}`, {
        method: 'DELETE', credentials: 'include',
      }).catch(() => {})
    }
  }, [orderId])

  const [showCancelOrderModal, setShowCancelOrderModal] = useState(false)
  const [showRollbackModal, setShowRollbackModal] = useState(false)

  const changeOrderStatus = async (status: OrderStatus) => {
    if (status === 'CANCELLED') {
      setShowCancelOrderModal(true)
      return
    }
    try {
      const updated = await updateOrderStatus(orderId, { status })
      setOrder(updated)
      const hist = await getOrderHistory(orderId)
      setHistory(hist)
    } catch (e: unknown) { const msg = (e as any)?.response?.data?.message || 'Ошибка смены статуса'; showToast(msg, 'error') }
  }

  /** Правка №3 (13.09): code — причина из справочника, reason — уточнение к ней. */
  const confirmCancelOrder = async (reason: string, code?: string) => {
    try {
      const updated = await updateOrderStatus(orderId, {
        status: 'CANCELLED',
        cancellation_reason: reason,
        cancel_reason_code: code,
      })
      setOrder(updated)
      const hist = await getOrderHistory(orderId)
      setHistory(hist)
      setShowCancelOrderModal(false)
    } catch (e: unknown) {
      const msg = (e as any)?.response?.data?.message || 'Ошибка отмены заказа'
      showToast(msg, 'error')
    }
  }

  /** Откат статуса на шаг назад — исправление ошибочного перевода. Причина обязательна. */
  const confirmRollbackStatus = async (reason: string) => {
    try {
      const updated = await rollbackOrderStatus(orderId, reason)
      setOrder(updated)
      const hist = await getOrderHistory(orderId)
      setHistory(hist)
      setShowRollbackModal(false)
      // Перегружаем позиции: после отката меняется isEditable и доступные действия.
      await loadOrder()
      showToast(`Статус откачен в «${ORDER_STATUS_LABELS[updated.status]}»`, 'success')
    } catch (e: unknown) {
      const msg = (e as any)?.response?.data?.message || 'Ошибка отката статуса'
      showToast(msg, 'error')
    }
  }

  const handleDeliverAndPay = async (data: { date: string; slot: string; paymentType: PaymentType }) => {
    try {
      // 1. Назначаем фактическую дату/слот доставки.
      await updateActualDates(orderId, {
        actual_delivery_date: data.date,
        actual_delivery_time_slot: data.slot || null,
      })
      // 2. Переводим в DELIVERED. Бэк проверит, что actual_delivery_date указана — теперь да.
      await updateOrderStatus(orderId, { status: 'DELIVERED' })
      // 3. Оплачиваем — бэк сам переведёт в COMPLETED.
      const updated = await payOrder(orderId, { payment_type: data.paymentType })
      setOrder(updated)
      setShowDeliverAndPay(false)
      const hist = await getOrderHistory(orderId)
      setHistory(hist)
    } catch (e: unknown) {
      const msg = (e as any)?.response?.data?.message || 'Не удалось принять оплату'
      showToast(msg, 'error')
    }
  }

  const handlePay = async (paymentType: PaymentType) => {
    try {
      const updated = await payOrder(orderId, { payment_type: paymentType })
      setOrder(updated)
      setShowPay(false)
    } catch (e: unknown) {
      const msg = (e as { response?: { data?: { message?: string } } })?.response?.data?.message
      setError(msg ?? 'Ошибка оплаты')
    }
  }

  /**
   * V42: перевод заказа на сегодняшний прайс.
   *
   * Обычно заказ живёт на прайсе дня оформления: правка каталога не должна
   * менять сумму, которую уже назвали клиенту. Здесь оператор пересчитывает
   * осознанно; услуги с ручной ценой не трогаются.
   */
  const handleReprice = async () => {
    const before = Number(order?.total_amount ?? 0)
    try {
      const updated = await repriceOrder(orderId)
      setOrder(updated)
      await loadOrder()
      const after = Number(updated.total_amount)
      showToast(after === before
        ? 'Цены не изменились'
        : `Пересчитано: ${before.toFixed(0)} ₽ → ${after.toFixed(0)} ₽`, 'success')
    } catch (e: unknown) {
      const msg = (e as { response?: { data?: { message?: string } } })?.response?.data?.message
      showToast(msg ?? 'Ошибка пересчёта по текущему прайсу', 'error')
    }
  }

  /**
   * V54 (ТЗ v2, блок 6): привязка заказа к контракту юрлица.
   *
   * Услуги за м² сразу пересчитываются по договорной цене, поэтому сумма
   * заказа меняется на глазах у оператора — показываем это в тосте.
   */
  const handleContractChange = async (contractId: number | null) => {
    if (!order) return
    const before = Number(order.total_amount ?? 0)
    try {
      if (contractId == null) await contractsApi.unlinkOrder(orderId)
      else {
        const res = await contractsApi.linkOrder(contractId, orderId)
        if (res.warning) showToast(res.warning, 'warning')
      }
      const updated = await loadOrder()
      const after = Number(updated?.total_amount ?? before)
      showToast(after === before
        ? (contractId == null ? 'Контракт отвязан' : 'Контракт привязан')
        : `${contractId == null ? 'Контракт отвязан' : 'Контракт привязан'}: `
          + `${before.toFixed(0)} ₽ → ${after.toFixed(0)} ₽`, 'success')
    } catch (e: unknown) {
      const msg = (e as { response?: { data?: { message?: string } } })?.response?.data?.message
      showToast(msg ?? 'Не удалось изменить контракт заказа', 'error')
    }
  }

  /** Отметка сдачи по контракту: до неё метры заказа в план-факт не идут. */
  const handleContractDelivery = async (delivered: boolean) => {
    if (!order?.contract_id) return
    const reason = delivered ? undefined : (prompt('Причина отмены сдачи:') || undefined)
    if (!delivered && !reason) return
    try {
      await contractsApi.deliverOrder(order.contract_id, orderId, delivered, reason)
      await loadOrder()
      showToast(delivered ? 'Сдача по контракту отмечена' : 'Отметка сдачи снята', 'success')
    } catch (e: unknown) {
      const msg = (e as { response?: { data?: { message?: string } } })?.response?.data?.message
      showToast(msg ?? 'Не удалось изменить отметку сдачи', 'error')
    }
  }

  /**
   * Правка №1 (17.09) / ПР-010: отметка обзвона по этапу. Флажок операционный —
   * на статус заказа не влияет. Бэкенд снимает его сам только при переносе дня
   * своего этапа; время последнего звонка остаётся в журнале.
   */
  const handleToggleClientConfirmed = async (leg: CallLeg) => {
    if (!order) return
    try {
      const updated = await setClientConfirmed(orderId, !legConfirmed(order, leg), leg)
      setOrder(updated)
    } catch (e: unknown) {
      const msg = (e as { response?: { data?: { message?: string } } })?.response?.data?.message
      showToast(msg ?? 'Не удалось изменить отметку подтверждения', 'error')
    }
  }

  /**
   * Правка №3 (19.09): фиксация возврата или компенсации.
   *
   * Сумма не трогает стоимость заказа — это отдельная потеря компании по
   * претензии, и в аналитике она считается именно так.
   */
  const handleAddRefund = async (data: {
    kind: RefundKind; amount: number; reason: string; comment: string; occurred_on: string
  }) => {
    try {
      await addOrderRefund(orderId, data)
      setShowRefund(false)
      const fresh = await getOrderRefunds(orderId)
      setRefunds(fresh)
      showToast('Запись добавлена', 'success')
    } catch (e: unknown) {
      const msg = (e as { response?: { data?: { message?: string } } })?.response?.data?.message
      showToast(msg ?? 'Не удалось сохранить запись', 'error')
    }
  }

  const handleDeleteRefund = async (refundId: number) => {
    try {
      await deleteOrderRefund(orderId, refundId)
      setRefunds(prev => prev.filter(r => r.id !== refundId))
    } catch (e: unknown) {
      const msg = (e as { response?: { data?: { message?: string } } })?.response?.data?.message
      showToast(msg ?? 'Не удалось удалить запись', 'error')
    }
  }

  const openConvertWarranty = async () => {
    if (!order?.client_id) { setConvertCandidates([]); return }
    try {
      const all = await getClientOrders(order.client_id)
      setConvertCandidates(all
        .filter(o => o.id !== orderId && o.status !== 'CANCELLED' && !o.is_warranty)
        .sort((a, b) => b.id - a.id))
    } catch { setConvertCandidates([]) }
  }

  const handleConvertWarranty = async (parentOrderId: number, comment: string) => {
    try {
      const updated = await convertToWarranty(orderId, parentOrderId, comment)
      setOrder(updated)
      setConvertCandidates(null)
      await loadOrder()
      showToast(`Заказ переведён в гарантийный по заказу ${String(parentOrderId).padStart(5, '0')}`, 'success')
    } catch (e: unknown) {
      showToast((e as any)?.response?.data?.message || 'Не удалось перевести заказ в гарантийный', 'error')
    }
  }

  const handleWarranty = async (itemIds: number[], warrantyComment: string) => {
    try {
      const warranty = await createWarrantyOrder(orderId, { item_ids: itemIds, warranty_comment: warrantyComment })
      setShowWarranty(false)
      navigate(`/orders/${warranty.id}`)
    } catch (e: unknown) {
      const msg = (e as { response?: { data?: { message?: string } } })?.response?.data?.message
      setError(msg ?? 'Ошибка создания гарантийного заказа')
    }
  }

  /**
   * Автосохранение блока «Логистика и детали».
   *
   * Поля активны всегда, кнопки «Редактировать»/«Сохранить» нет: пишем на
   * сервер, когда фокус уходит с поля и данные реально изменились. Снимок для
   * сравнения обновляется при каждой загрузке заказа — иначе после фонового
   * обновления первый же blur слал бы на бэк неизменённые данные.
   */
  const savedDetailsRef = useRef<string>('')

  const autoSaveDetails = () => {
    if (!isEditable) return
    const now = JSON.stringify(details)
    if (now === savedDetailsRef.current) return   // ничего не меняли — не дёргаем бэк
    savedDetailsRef.current = now
    void saveDetails()
  }

  const saveDetails = async () => {
    // Валидация дат: забор не в прошлом, доставка >= забора.
    const today = todayIso()
    if (details.pickup_date && details.pickup_date < today) {
      showToast('Дата забора не может быть в прошлом', 'error')
      return
    }
    if (details.pickup_date && details.delivery_date && details.delivery_date < details.pickup_date) {
      showToast('Дата доставки не может быть раньше даты забора', 'error')
      return
    }
    try {
      const updated = await updateOrderDetails(orderId, {
        pickup_address: details.pickup_address || null,
        delivery_address: details.delivery_address || null,
        pickup_apartment: details.pickup_apartment || null,
        delivery_apartment: details.delivery_apartment || null,
        legacy_id: details.legacy_id ? Number(details.legacy_id) : null,
        pickup_date: details.pickup_date || null,
        pickup_time_slot: details.pickup_time_slot || null,
        delivery_date: details.delivery_date || null,
        delivery_time_slot: details.delivery_time_slot || null,
        pickup_district: details.pickup_district || null,
        delivery_district: details.delivery_district || null,
        pickup_lat: details.pickup_lat,
        pickup_lon: details.pickup_lon,
        delivery_lat: details.delivery_lat,
        delivery_lon: details.delivery_lon,
      })
      setOrder(updated)
      setDetailsSaved(true)
    } catch {
      setError('Ошибка сохранения деталей')
    }
  }

  /**
   * Автосохранение комментария по уходу фокуса.
   *
   * Сравниваем с тем, что лежит в заказе: фоновое обновление статусов тянет
   * заказ каждые несколько секунд, и без этой проверки любой клик по странице
   * дёргал бы бэк без изменений. «Сохранено» показываем ненавязчиво и гасим,
   * как только оператор снова начал печатать.
   */
  const autoSaveComment = async () => {
    if (commentValue === (order?.comment ?? '')) { commentDirtyRef.current = false; return }
    try {
      const updated = await updateOrderComment(orderId, commentValue)
      setOrder(updated)
      commentDirtyRef.current = false
      setCommentSaved(true)
    } catch {
      setError('Ошибка сохранения комментария')
    }
  }

  const handleAddModifier = async (modifierId: number) => {
    try {
      await addOrderModifier(orderId, modifierId)
      await afterModifiersChanged()
    } catch (e: unknown) { const msg = (e as any)?.response?.data?.message || 'Ошибка добавления модификатора'; showToast(msg, 'error') }
  }

  /** После скидки: заказ, его скидки и скидки клиента (автозакрепление, ПР-004). */
  const afterModifiersChanged = async () => {
    await loadOrder()
    setOrderModifiers(await getOrderModifiers(orderId))
    if (order?.client_id) {
      getClientModifiers(order.client_id).then(mods => setClientModifierIds(new Set(mods.map(m => m.id)))).catch(() => {})
    }
  }

  /** ПР-018: промокод, введённый оператором. */
  const [promoInput, setPromoInput] = useState('')
  const handleApplyPromo = async (code: string) => {
    if (!code.trim()) return
    try {
      await applyPromoCode(orderId, code.trim())
      setPromoInput('')
      await afterModifiersChanged()
      showToast(`Промокод ${code.trim().toUpperCase()} применён`, 'success')
    } catch (e: unknown) { showToast((e as any)?.response?.data?.message || 'Не удалось применить промокод', 'error') }
  }

  const handleRemoveModifier = async (modifierId: number) => {
    try {
      await removeOrderModifier(orderId, modifierId)
      await loadOrder()
      const mods = await getOrderModifiers(orderId)
      setOrderModifiers(mods)
    } catch (e: unknown) { const msg = (e as any)?.response?.data?.message || 'Ошибка удаления модификатора'; showToast(msg, 'error') }
  }

  const handlePushToClient = async () => {
    try {
      await pushModifiersToClient(orderId)
      setError('')
      showToast('Модификаторы сохранены в клиента', 'success')
    } catch (e: unknown) { const msg = (e as any)?.response?.data?.message || 'Ошибка сохранения модификаторов в клиента'; showToast(msg, 'error') }
  }

  const openClientCard = async () => {
    if (!order?.client_id) return
    try {
      const c = await getClient(order.client_id)
      setShowClientCard(c)
      const mods = await getClientModifiers(order.client_id)
      setClientCardMods(mods)
      getClientEvents(order.client_id).then(evts => setClientEvents(evts.slice(0, 10))).catch(() => {})
    } catch (e: unknown) { const msg = (e as any)?.response?.data?.message || 'Ошибка загрузки клиента'; showToast(msg, 'error') }
  }

  /**
   * Печать накладной: 'pickup' — на приём ковров у клиента, 'delivery' — на выдачу
   * готовых. Формы, шапка и реквизиты — в print/printDocs.ts (правки №3–7 от 09.09):
   * каждый экземпляр на своём листе, итоги под таблицей, в экземпляре организации
   * накладной на выдачу — отметка о сдаче денег.
   */
  const handlePrintPdf = async (mode: 'delivery' | 'pickup' = 'delivery') => {
    if (!order) return
    try {
      const [company, services] = await Promise.all([
        getCompanySettings(),
        // Без услуг накладная всё равно печатается — просто без списка работ.
        getAllOrderServices(orderId).catch(() => []),
      ])
      const data = buildInvoiceData(order, items, services, orderModifiers, mode)
      if (mode === 'pickup') printAcceptance(company, data)
      else printIssue(company, data)
    } catch {
      showToast('Не удалось загрузить реквизиты для печати — попробуйте ещё раз', 'error')
    }
  }

  if (loading) return <div className="loading">Загрузка...</div>
  if (!order) return <div className="error-msg">{error || 'Заказ не найден'}</div>

  // Редактирование закрыто только у оплаченного заказа (COMPLETED): там сошлись
  // деньги, менять состав нельзя — только гарантийный возврат.
  // DELIVERED и CANCELLED раньше тоже блокировались, но тогда ошибочный перевод
  // статуса намертво замораживал заказ. Теперь оператор либо правит на месте,
  // либо жмёт «↶ Откатить» и возвращает предыдущий статус.
  // В режиме просмотра (моноблок) — всегда readonly.
  const isEditable = !isReadonly && order.status !== 'COMPLETED'

  return (
    <div>
      <div className="page-header">
        <div>
          {/* Полная высота, как у остальных кнопок системы: btn-sm давал 28px
              и кнопка выглядела мельче всего, что рядом. */}
          <button className="btn-secondary" onClick={() => navigate('/orders')} style={{ marginBottom: 8 }}>
            &#8592; Назад к заказам
          </button>
          <h1>Заказ {formatOrderNumber(order.id, order.created_at)} — {order.client_name}</h1>
        </div>
      </div>

      {error && <div className="error-msg" style={{ marginBottom: 12 }}>{error}</div>}

      {/* Order Info */}
      <div className="card" data-tour="order-info">
        {/* Шапка заказа — одной лентой в строку, а не столбиком из шести строк.
            Столбик занимал 180px и вместе с остальными блоками уводил таблицу
            позиций за нижний край экрана, хотя позиции — основное, с чем
            работает оператор. */}
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center', rowGap: 6 }}>
          {/* Статус — главное на карточке, поэтому крупнее остального и без
              подписи «Статус:»: бейдж и так читается однозначно. Памятка по
              статусам всплывает при наведении на сам бейдж. */}
          <StatusLegend>
            <span className={`badge badge-${order.status.toLowerCase()}`}
                  style={{ fontSize: 16, fontWeight: 700, padding: '5px 14px' }}>
              {ORDER_STATUS_LABELS[order.status] ?? order.status}
            </span>
          </StatusLegend>
          {order.status === 'CANCELLED' && order.cancellation_reason && (
            <span style={{ fontSize: 'var(--font-sm)', color: '#888' }}>
              <strong style={{ color: '#c0392b' }}>Причина отмены:</strong> {order.cancellation_reason}
            </span>
          )}
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
              <strong>Клиент:</strong>{' '}
              {/* Ширина и высота — как у «Оплаты (предв.)» ниже: два соседних
                  контрола шапки должны читаться одним столбцом, а не ступенькой
                  из кнопки 28px и селекта 34px. */}
              <button
                className="btn-secondary"
                onClick={openClientCard}
                style={{ width: 210, justifyContent: 'flex-start', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}
                title={`Карточка клиента: ${order.client_name}`}
              >
                {order.client_name}
              </button>
              {/* V19: быстрое переименование клиента прямо из заказа. Меняет имя у самого
                  клиента (и у всех его заказов — это уже бэк делает в ClientController.update). */}
              {!isReadonly && order.client_id && (
                <button
                  className="btn-secondary"
                  title="Переименовать клиента (обновится во всех его заказах)"
                  onClick={async () => {
                    const newName = prompt('Новое имя клиента:', order.client_name)?.trim()
                    if (!newName || newName === order.client_name) return
                    try {
                      const c = await getClient(order.client_id!)
                      // Для физлица — пытаемся разбить введённое на «фамилия имя»
                      const isIndividual = c.client_type === 'INDIVIDUAL'
                      const parts = newName.split(/\s+/)
                      const newLastName = isIndividual && parts.length >= 2 ? parts[0] : (c.last_name ?? undefined)
                      const newFirstName = isIndividual && parts.length >= 2 ? parts.slice(1).join(' ') : (c.first_name ?? undefined)
                      const { updateClient, clientToRequest } = await import('../api/clients')
                      await updateClient(c.id, {
                        ...clientToRequest(c),
                        name: newName,
                        first_name: newFirstName ?? undefined,
                        last_name: newLastName ?? undefined,
                      })
                      await loadOrder()
                      showToast('Имя клиента обновлено во всех его заказах', 'success')
                    } catch (e: unknown) {
                      showToast((e as any)?.response?.data?.message || 'Ошибка переименования', 'error')
                    }
                  }}
                >✎</button>
              )}
              {!isReadonly && order.client_id && (
                <button
                  className="btn-secondary"
                  title="Пометить клиента как проблемного / снять метку"
                  onClick={async () => {
                    try {
                      const c = await getClient(order.client_id!)
                      const nextProblem = !c.is_problem
                      const msg = nextProblem
                        ? `Пометить «${c.name}» как проблемного клиента? Все операторы будут видеть красный алерт при выборе клиента.`
                        : `Снять с «${c.name}» метку проблемного клиента?`
                      if (!window.confirm(msg)) return
                      const { updateClient, clientToRequest } = await import('../api/clients')
                      await updateClient(c.id, { ...clientToRequest(c), is_problem: nextProblem })
                      await loadOrder()
                      showToast(nextProblem ? 'Клиент помечен проблемным' : 'Метка снята', 'success')
                    } catch (e: unknown) {
                      showToast((e as any)?.response?.data?.message || 'Ошибка обновления клиента', 'error')
                    }
                  }}
                >⚠</button>
              )}
              {/* Телефон рядом с именем: без него оператор ради звонка уходил
                  в карточку клиента и возвращался обратно. */}
              {order.client_phone && (
                <a
                  href={`tel:${order.client_phone.replace(/[^\d+]/g, '')}`}
                  onClick={e => e.stopPropagation()}
                  style={{ marginLeft: 4, color: 'var(--c-primary-dark)', whiteSpace: 'nowrap' }}
                  title="Позвонить клиенту"
                >{order.client_phone}</a>
              )}
            </div>
          {clientIsProblem && (
            <span style={{
              padding: '2px 8px', background: '#fdecea',
              border: '1px solid #e74c3c', borderRadius: 4, color: '#922b21',
              fontWeight: 600, fontSize: 'var(--font-sm)',
            }}>
              ⚠ Проблемный клиент
            </span>
          )}
          {order.is_warranty && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <strong>Гарантийный</strong>
              {order.parent_order_id && (
                <button className="btn-secondary btn-sm" onClick={() => navigate(`/orders/${order.parent_order_id}`)}>
                  Родительский {String(order.parent_order_id).padStart(5, '0')}
                </button>
              )}
              {/* ПР-017: сколько эти ковры стоили бы в обычном заказе. */}
              {(() => {
                const original = items.reduce((sum, i) => sum + Number(i.warranty_original_price ?? 0), 0)
                return original > 0 ? (
                  <span style={{ color: 'var(--c-text-secondary)', fontSize: 'var(--font-sm)' }}>
                    первоначальная стоимость {original.toFixed(0)} ₽
                  </span>
                ) : null
              })()}
            </span>
          )}
          {/* ПР-017: в исходном заказе — ссылки на гарантии, оформленные по нему. */}
          {warrantyChildren.length > 0 && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <strong>Гарантии:</strong>
              {warrantyChildren.map(w => (
                <button key={w.id} className="btn-secondary btn-sm" onClick={() => navigate(`/orders/${w.id}`)}>
                  {String(w.id).padStart(5, '0')}
                </button>
              ))}
            </span>
          )}
          {/* Деньги — отдельной группой у правого края: слева «кто и в каком
              статусе», справа «сколько и как оплачено». */}
          <div style={{
            display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap',
            // marginLeft: auto прижимает группу вправо, пока она помещается в
            // строку; flex + justifyContent держат её у правого края и после
            // переноса на свою строку — иначе на узком экране деньги
            // оказывались слева.
            marginLeft: 'auto', flex: '1 1 auto', justifyContent: 'flex-end',
          }}>
          <span><strong>Сумма:</strong> {Number(order.total_amount).toFixed(2)} &#8381;</span>
          {order.discount_percent > 0 && (
            <span><strong>Скидка:</strong> {order.discount_percent}%</span>
          )}
            {/* Факт оплаты. Раньше это была просто строка «Оплачен: Нет», и
                оператор шёл искать кнопку приёма оплаты в самом низу карточки.
                Теперь действие стоит рядом со статусом, а когда оно недоступно —
                подсказка объясняет, чего не хватает: оплата закрывает заказ,
                поэтому доступна только после того, как ковры готовы. */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <strong>Оплачен:</strong>
              {order.paid ? (
                <span style={{ color: 'var(--c-success)', fontWeight: 600 }}>
                  Да{order.payment_type ? ` (${PAYMENT_LABELS[order.payment_type]})` : ''}
                </span>
              ) : (
                <>
                  {/* Пояснение, почему оплата недоступна, живёт в подсказке:
                      отдельной надписью оно занимало треть самой ценной строки
                      карточки, хотя нужно один раз и не всем. */}
                  <span
                    style={{ color: 'var(--c-text-secondary)', cursor: 'help' }}
                    title="Оплата закрывает заказ, поэтому принять её можно, когда заказ готов или доставлен"
                  >Нет</span>
                  {!isReadonly && (order.status === 'DONE' || order.status === 'DELIVERED') && (
                    <button
                      className="btn-success btn-sm"
                      onClick={() => order.status === 'DONE' ? setShowDeliverAndPay(true) : setShowPay(true)}
                      title={order.status === 'DONE'
                        ? 'Отметить доставку и принять оплату — заказ будет завершён'
                        : 'Принять оплату — заказ будет завершён'}
                    >Принять оплату</button>
                  )}
                </>
              )}
            </div>
            {/* V30: предварительный тип оплаты. Оператор ставит заранее — водитель
                видит его в маршрутном листе. Это намерение, не факт оплаты. */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <strong>Оплата (предв.):</strong>
              <StyledSelect<string>
                value={order.preliminary_payment_type ?? ''}
                width={210}
                disabled={order.status === 'CANCELLED'}
                ariaLabel="Предварительный тип оплаты"
                placeholder="— не указан —"
                options={[
                  { value: '', label: '— не указан —' },
                  ...ALL_PRELIMINARY_PAYMENTS.map(v => ({ value: v as string, label: PRELIMINARY_PAYMENT_LABELS[v] })),
                ]}
                onChange={async raw => {
                  const v = raw ? (raw as PreliminaryPaymentType) : null
                  try {
                    await setPreliminaryPayment(orderId, v)
                    await loadOrder()
                  } catch (err: unknown) {
                    showToast((err as any)?.response?.data?.message || 'Ошибка сохранения', 'error')
                  }
                }}
              />
            </div>
          </div>
        </div>

        {/* «Создан» и «Дата оплаты» — отдельной строкой под лентой. В самой
            ленте они спорили за свободное место с денежной группой, и та
            переставала прижиматься к правому краю. */}
        <div style={{
          marginTop: 4, textAlign: 'right',
          fontSize: 'var(--font-sm)', color: 'var(--c-text-secondary)',
        }}>
          Создан {new Date(order.created_at).toLocaleString('ru')}
          {order.payment_date && ` · оплачен ${new Date(order.payment_date).toLocaleString('ru')}`}
        </div>

        {/* Логистика и детали — поля активны всегда, без кнопки «Редактировать».
            Раньше блок жил в двух видах: компактный просмотр и высокая форма
            правки в четыре ряда подписанных полей. Оператор всё равно правил
            почти каждый заказ, а форма отодвигала «Позиции заказа» за экран.
            Теперь один вид: две строки (забор / доставка) плюс строка мелочей,
            подписи заменены метками слева и подсказками внутри полей.
            Сохранение — по уходу фокуса, как у комментария. */}
        <div style={{ marginTop: 10, padding: 8, background: '#f8f9fa', borderRadius: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
            <strong>Логистика и детали</strong>
            {detailsSaved && (
              <span style={{ fontSize: 'var(--font-sm)', color: 'var(--c-success)' }}>сохранено</span>
            )}
            {/* Legacy ID стоял отдельной третьей строкой в самом центре блока,
                хотя он опционален и нужен редко. Убран вправо, в заголовок. */}
            <span style={{
              marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 6,
              fontSize: 'var(--font-sm)', color: 'var(--c-text-secondary)',
            }}>
              Legacy ID
              <input
                type="number" style={{ width: 90 }}
                value={details.legacy_id}
                disabled={!isEditable}
                onChange={e => setDetails(d => ({...d, legacy_id: e.target.value}))}
                placeholder="—"
                title="ID из старой системы"
              />
            </span>
          </div>
          {/* Правка №1 (17.09) / ПР-010: обзвон клиента — отдельно про день забора
              и про день отвоза. Отметка этапа снимается только при переносе его
              дня; последний звонок виден всегда, чтобы не звонить повторно. */}
          {(['PICKUP', 'DELIVERY'] as CallLeg[]).map(leg => {
            const confirmed = legConfirmed(order, leg)
            const by = legConfirmedBy(order, leg)
            const call = lastCall(order, leg)
            return (
              <div key={leg} style={{
                display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
                marginBottom: 8, fontSize: 'var(--font-sm)',
              }}>
                <span style={{ color: 'var(--c-text-secondary)', minWidth: 210 }}>
                  {leg === 'PICKUP' ? 'Клиент подтвердил день забора:' : 'Клиент подтвердил день отвоза:'}
                </span>
                <button
                  type="button"
                  disabled={!isEditable}
                  onClick={() => void handleToggleClientConfirmed(leg)}
                  title={confirmed ? 'Клик — вернуть в «Уточнить»' : 'Клик — отметить, что клиент подтвердил день'}
                  style={{
                    border: 'none', borderRadius: 4, padding: '3px 10px',
                    cursor: isEditable ? 'pointer' : 'default', fontWeight: 600,
                    fontSize: 'var(--font-sm)', whiteSpace: 'nowrap',
                    background: confirmed ? '#eafaf1' : '#fdf2e9',
                    color:      confirmed ? '#196f3d' : '#a04000',
                  }}
                >
                  {confirmed ? '✓ Подтверждён' : '☎ Уточнить'}
                </button>
                {confirmed && by && <span style={{ color: 'var(--c-text-secondary)' }}>— {by}</span>}
                {call && (
                  <span style={{ color: 'var(--c-text-secondary)' }} title="Последний звонок по этому этапу">
                    последний звонок: {formatCall(call)}
                  </span>
                )}
              </div>
            )
          })}
          {/* Правка №3 (13.09): зачем клиент обратился. Поле заказа: сегодня
              залили ковёр, через полгода — плановая чистка. Сохраняем сразу
              по выбору, отдельной кнопки не надо. */}
          <div style={{
            display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
            marginBottom: 8, fontSize: 'var(--font-sm)',
          }}>
            <span style={{ color: 'var(--c-text-secondary)' }}>Повод обращения:</span>
            <select
              value={order.order_reason ?? ''}
              disabled={!isEditable}
              style={{ height: 'var(--control-h)', maxWidth: 260 }}
              onChange={async e => {
                const value = e.target.value || null
                try {
                  setOrder(await setOrderReason(orderId, value, order.order_reason_note))
                } catch {
                  showToast('Не удалось сохранить повод обращения', 'error')
                }
              }}
            >
              <option value="">— не указан —</option>
              {activeEntries('ORDER_REASON', order.order_reason).map(([code, label]) => (
                <option key={code} value={code}>{label}</option>
              ))}
            </select>
            {order.order_reason === 'OTHER' && (
              <input
                defaultValue={order.order_reason_note ?? ''}
                disabled={!isEditable}
                placeholder="Уточнение"
                style={{ height: 'var(--control-h)', maxWidth: 260 }}
                onBlur={async e => {
                  const note = e.target.value.trim()
                  if (note === (order.order_reason_note ?? '')) return
                  try {
                    setOrder(await setOrderReason(orderId, order.order_reason, note || null))
                  } catch {
                    showToast('Не удалось сохранить уточнение', 'error')
                  }
                }}
              />
            )}
          </div>
          {/* ПР-001/014: источник привлечения клиента прямо в заказе. Хранится у
              клиента (меняется во всех его заказах), поэтому правится и в
              завершённом заказе — это не изменение самого заказа. */}
          {order.client_id && (
            <div style={{
              display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
              marginBottom: 8, fontSize: 'var(--font-sm)',
            }}>
              <span style={{ color: 'var(--c-text-secondary)' }}>Источник клиента:</span>
              <select
                value={order.client_source ?? ''}
                disabled={isReadonly}
                style={{ height: 'var(--control-h)', maxWidth: 260 }}
                onChange={async e => {
                  const value = e.target.value || null
                  let note: string | null = null
                  if (value === 'OTHER') {
                    note = prompt('Какой именно источник?', order.client_source_note ?? '')?.trim() || null
                    if (!note) return
                  }
                  try {
                    await updateClientSource(order.client_id!, value, note)
                    await loadOrder()
                  } catch (err: unknown) {
                    showToast((err as any)?.response?.data?.message || 'Не удалось сохранить источник', 'error')
                  }
                }}
              >
                <option value="">— не указан —</option>
                {activeEntries('CLIENT_SOURCE', order.client_source).map(([code, label]) => (
                  <option key={code} value={code}>{label}</option>
                ))}
              </select>
              {order.client_source === 'OTHER' && order.client_source_note && (
                <span style={{ color: 'var(--c-text-secondary)' }}>{order.client_source_note}</span>
              )}
            </div>
          )}
          {/* Подсветка: для перевода в DELIVERED обязательна фактическая дата доставки.
              Если её ещё нет — даём подсказку с понятным следующим шагом. */}
          {order.status === 'DONE' && !order.actual_delivery_date && (
            <div style={{
              marginBottom: 10, padding: '8px 12px', borderRadius: 5,
              background: '#fef5e7', borderLeft: '4px solid #e67e22', fontSize: 'var(--font-sm)',
            }}>
              <strong style={{ color: '#d35400' }}>Дата доставки (факт) не указана.</strong>
              {' '}Чтобы перевести заказ в «Доставлен» — отметьте дату в Логистике (drag&nbsp;and&nbsp;drop)
              или нажмите «Принять оплату» — там можно сделать обе операции сразу.
            </div>
          )}
          {/* onBlur всплывает от вложенных полей — ловим уход фокуса с любого
              из них и сохраняем, если что-то реально поменялось. */}
          <div onBlur={autoSaveDetails} onFocus={() => setDetailsSaved(false)}>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4 }}>
              <span style={detailsRowLabel}>Забор</span>
              <div style={{ flex: '1 1 220px', minWidth: 160 }}>
                <AddressInput
                  value={details.pickup_address}
                  placeholder="Адрес забора"
                  disabled={!isEditable}
                  onChange={v => setDetails(d => ({...d, pickup_address: v, pickup_lat: null, pickup_lon: null}))}
                  onResolved={(r) => setDetails(d => ({
                    ...d,
                    pickup_address: r.address,
                    pickup_district: r.district || d.pickup_district,
                    pickup_lat: r.lat,
                    pickup_lon: r.lon,
                  }))}
                  externallyConfirmed={details.pickup_lat != null && details.pickup_lon != null}
                />
              </div>
              {/* V18: квартира отдельно — не идёт в геокодирование, но видна водителю. */}
              <input
                style={{ flex: '0 0 78px' }}
                value={details.pickup_apartment}
                disabled={!isEditable}
                onChange={e => setDetails(d => ({...d, pickup_apartment: e.target.value}))}
                placeholder="кв."
                title="Квартира или офис"
              />
              <div style={{ flex: '0 0 190px' }}>
                <DistrictSelect
                  value={details.pickup_district}
                  onChange={v => setDetails(d => ({...d, pickup_district: v}))}
                  disabled={!isEditable}
                  width="100%"
                />
              </div>
              <input
                type="date" style={{ flex: '0 0 145px' }}
                value={details.pickup_date}
                disabled={!isEditable}
                onChange={e => setDetails(d => ({...d, pickup_date: e.target.value}))}
                title="Дата забора (план)"
              />
              <div style={{ flex: '0 0 175px' }}>
                <TimeSlotSelect
                  value={details.pickup_time_slot}
                  onChange={v => setDetails(d => ({...d, pickup_time_slot: v}))}
                  date={details.pickup_date}
                  disabled={!isEditable}
                />
              </div>
            </div>
            {/* Фактическая дата — подстрокой под своей плановой. В самой строке
                она отъедала ширину у поля адреса, и строки забора и доставки
                получались разной длины. Только текст: её ставит логистика. */}
            {order.actual_pickup_date && order.actual_pickup_date !== order.pickup_date && (
              <div style={{ display: 'flex', gap: 6, marginBottom: 4 }}>
                <span style={{ ...detailsRowLabel, fontWeight: 400 }} />
                <span style={{ color: '#e67e22', fontSize: 'var(--font-sm)' }}
                      title="Фактическая дата — проставлена в Логистике">
                  факт: {order.actual_pickup_date}{order.actual_pickup_time_slot ? ` (${order.actual_pickup_time_slot})` : ''}
                </span>
              </div>
            )}

            <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4 }}>
              <span style={detailsRowLabel}>Доставка</span>
              <div style={{ flex: '1 1 220px', minWidth: 160 }}>
                <AddressInput
                  value={details.delivery_address}
                  placeholder="Адрес доставки"
                  disabled={!isEditable}
                  onChange={v => setDetails(d => ({...d, delivery_address: v, delivery_lat: null, delivery_lon: null}))}
                  onResolved={(r) => setDetails(d => ({
                    ...d,
                    delivery_address: r.address,
                    delivery_district: r.district || d.delivery_district,
                    delivery_lat: r.lat,
                    delivery_lon: r.lon,
                  }))}
                  externallyConfirmed={details.delivery_lat != null && details.delivery_lon != null}
                />
              </div>
              <input
                style={{ flex: '0 0 78px' }}
                value={details.delivery_apartment}
                disabled={!isEditable}
                onChange={e => setDetails(d => ({...d, delivery_apartment: e.target.value}))}
                placeholder="кв."
                title="Квартира или офис"
              />
              <div style={{ flex: '0 0 190px' }}>
                <DistrictSelect
                  value={details.delivery_district}
                  onChange={v => setDetails(d => ({...d, delivery_district: v}))}
                  disabled={!isEditable}
                  width="100%"
                />
              </div>
              <input
                type="date" style={{ flex: '0 0 145px' }}
                value={details.delivery_date}
                disabled={!isEditable}
                onChange={e => setDetails(d => ({...d, delivery_date: e.target.value}))}
                title="Дата доставки (план)"
              />
              <div style={{ flex: '0 0 175px' }}>
                <TimeSlotSelect
                  value={details.delivery_time_slot}
                  onChange={v => setDetails(d => ({...d, delivery_time_slot: v}))}
                  date={details.delivery_date}
                  disabled={!isEditable}
                />
              </div>
            </div>
            {/* Фактическая дата — подстрокой под своей плановой. В самой строке
                она отъедала ширину у поля адреса, и строки забора и доставки
                получались разной длины. Только текст: её ставит логистика. */}
            {order.actual_delivery_date && order.actual_delivery_date !== order.delivery_date && (
              <div style={{ display: 'flex', gap: 6, marginBottom: 4 }}>
                <span style={{ ...detailsRowLabel, fontWeight: 400 }} />
                <span style={{ color: '#e67e22', fontSize: 'var(--font-sm)' }}
                      title="Фактическая дата — проставлена в Логистике">
                  факт: {order.actual_delivery_date}{order.actual_delivery_time_slot ? ` (${order.actual_delivery_time_slot})` : ''}
                </span>
              </div>
            )}


          </div>
        </div>

        {/* Карта забора и доставки — по умолчанию свёрнута, разворачивается по клику. */}
        {(() => {
          const points: MapPoint[] = []
          if (order.pickup_lat != null && order.pickup_lon != null) {
            points.push({
              lat: Number(order.pickup_lat), lon: Number(order.pickup_lon),
              kind: 'pickup',
              title: 'Забор',
              description: order.pickup_address || undefined,
            })
          }
          if (order.delivery_lat != null && order.delivery_lon != null) {
            const samePoint = order.pickup_lat != null
              && Number(order.delivery_lat) === Number(order.pickup_lat)
              && Number(order.delivery_lon) === Number(order.pickup_lon)
            if (!samePoint) {
              points.push({
                lat: Number(order.delivery_lat), lon: Number(order.delivery_lon),
                kind: 'delivery',
                title: 'Доставка',
                description: order.delivery_address || undefined,
              })
            }
          }
          if (points.length === 0) return null
          return (
            // Свёрнутая карта — компактная ссылка без своей строки: развёрнутая
            // получает нормальный отступ, свёрнутая не отъедает высоту у позиций.
            <div style={{ marginTop: mapVisible ? 12 : 2 }}>
              {/* ПР-006: зона доставки по тарифам сайта — цену приёма/доставки
                  программа считает сама; ручная цена (ПР-012) её перекрывает. */}
              {zones && (zones.pickup || zones.delivery) && (
                <div style={{ fontSize: 'var(--font-sm)', color: 'var(--c-text-secondary)', marginBottom: 6, display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                  {([['Забор', zones.pickup], ['Отвоз', zones.delivery]] as const).map(([label, z]) => z && (
                    <span key={label}>
                      {label}: зона {z.zone} · {z.name} · поездка {z.exact_price ? '' : 'от '}{Number(z.one_way).toFixed(0)} ₽
                      {!z.exact_price && <strong style={{ color: '#d35400' }}> — дальняя зона, цену уточнить</strong>}
                    </span>
                  ))}
                  {!zones.applies && <span>заказ оформлен до перехода на зоны — доставка по прежнему тарифу</span>}
                </div>
              )}
              {/* Одна кнопка на одном месте вместо двух в разных углах: «Свернуть»
                  раньше жила над картой справа, и после разворота оператор искал
                  её заново. Карта сворачивается и по Esc. */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: mapVisible ? 6 : 0 }}>
                <button
                  className="btn-secondary"
                  onClick={() => setMapVisible(v => !v)}
                  title={mapVisible ? 'Свернуть карту (Esc)' : 'Показать адреса забора и доставки на карте'}
                >
                  {mapVisible ? 'Свернуть карту' : 'Показать карту'}
                </button>
                {mapVisible && (
                  <div style={{ color: '#666', fontSize: 'var(--font-sm)' }}>
                    <span style={{ display: 'inline-block', width: 10, height: 10, background: '#2980b9', borderRadius: 5, marginRight: 4 }} /> Забор
                    <span style={{ display: 'inline-block', width: 10, height: 10, background: '#27ae60', borderRadius: 5, marginLeft: 16, marginRight: 4 }} /> Доставка
                  </div>
                )}
              </div>
              {mapVisible && <MapMarkers points={points} height={280} />}
            </div>
          )
        })()}

        {/* Комментарий — всегда открытое поле с автосохранением.
            Раньше требовалось нажать «Изменить», напечатать и нажать «Сохранить»:
            два лишних клика вокруг каждой заметки. Теперь оператор просто пишет,
            а текст уходит на сервер, когда фокус покидает поле. */}
        <div style={{ marginTop: 10, marginBottom: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 2 }}>
            <strong>Комментарий:</strong>
            {commentSaved && (
              <span style={{ fontSize: 'var(--font-sm)', color: 'var(--c-success)' }}>сохранено</span>
            )}
          </div>
          {order.status === 'CANCELLED' ? (
            <div>{order.comment || '(нет)'}</div>
          ) : (
            <textarea
              rows={2}
              value={commentValue}
              onChange={e => { setCommentValue(e.target.value); commentDirtyRef.current = true; setCommentSaved(false) }}
              onBlur={autoSaveComment}
              placeholder="Заметка по заказу — сохранится сама"
            />
          )}
        </div>

        <div className="actions" style={{ marginTop: 16 }}>
          {!isReadonly && ALLOWED_TRANSITIONS[order.status]?.length > 0 && (() => {
            // Раньше — обычный select «Сменить статус». Заменено на плитки-кнопки:
            // оператор делает это многократно за день, дроп-даун — два клика вместо
            // одного (Миша, встреча 11 мая: «дропдауны на ≤5 значений бесят»).
            const transitions = ALLOWED_TRANSITIONS[order.status] || []
            return (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 'var(--font-sm)', color: '#7f8c8d' }}>Перевести в:</span>
                {transitions.map(s => (
                  <button
                    key={s}
                    type="button"
                    className="btn-primary"
                    onClick={() => changeOrderStatus(s as OrderStatus)}
                    title={`Перевести в «${ORDER_STATUS_LABELS[s]}»`}
                  >
                    {ORDER_STATUS_LABELS[s]}
                  </button>
                ))}
              </div>
            )
          })()}
          {/* Откат на шаг назад. Доступен во всех статусах, включая COMPLETED —
              там вместе со статусом снимается и оплата (бэкенд пишет это в журнал).
              Прячем при пустой истории: откатывать некуда. */}
          {!isReadonly && history.length > 0 && (
            <button
              className="btn-secondary"
              title="Вернуть заказ в предыдущий статус (нужно указать причину)"
              onClick={() => setShowRollbackModal(true)}
            >↶ Откатить статус</button>
          )}

          {/* Деньги — отдельная группа: перевод статуса и приём оплаты слишком
              разные действия, чтобы стоять вплотную. Разделитель рисуем только
              когда в группе действительно есть кнопки, иначе на экране
              оказывались две черты подряд. */}
          {!isReadonly && (
            (!order.paid && (order.status === 'DELIVERED' || order.status === 'DONE'))
            || order.status === 'DELIVERED' || order.status === 'COMPLETED'
          ) && <span className="actions-divider" />}
          {/* Оплата возможна только когда заказ доставлен. После оплаты заказ становится «Завершённым». */}
          {!isReadonly && !order.paid && order.status === 'DELIVERED' && (
            <button className="btn-success" onClick={() => setShowPay(true)}>Оплатить и завершить</button>
          )}
          {/* В статусе DONE — клиент пришёл забрать сам и хочет сразу заплатить.
              Кнопка делает три операции одной транзакцией клиента: отмечаем доставку,
              переводим в DELIVERED, открываем PayModal — после оплаты заказ становится COMPLETED. */}
          {!isReadonly && !order.paid && order.status === 'DONE' && (
            <button className="btn-success" onClick={() => setShowDeliverAndPay(true)}>
              Принять оплату
            </button>
          )}
          {!isReadonly && (order.status === 'DELIVERED' || order.status === 'COMPLETED' || order.status === 'PARTIALLY_DELIVERED') && (
            <button className="btn-warning" onClick={() => setShowWarranty(true)}>Гарантийный возврат</button>
          )}
          {/* ПР-017: перестирку, заведённую обычным заказом, переводим в гарантию
              на любом этапе — без удаления и пересоздания. */}
          {!isReadonly && !order.is_warranty && order.status !== 'CANCELLED' && (
            <button className="btn-secondary" onClick={() => void openConvertWarranty()}
                    title="Это перестирка по прошлому заказу: обнулить стоимость и привязать к исходному заказу">
              Сделать гарантийным
            </button>
          )}
          {/* Документы для печати — своя группа. */}
          <span className="actions-divider" />
          {/* Две накладные под разные этапы: забор ковров у клиента и выдача готовых.
              Два экземпляра — клиенту и организации, каждый на своём листе A4. */}
          <button
            className="btn-secondary"
            onClick={() => void handlePrintPdf('pickup')}
            title="Накладная на приём ковров у клиента (размеры и стоимость предварительные)"
          >🖨 Накладная: забор</button>
          <button
            className="btn-secondary"
            onClick={() => void handlePrintPdf('delivery')}
            title="Накладная на выдачу готовых ковров клиенту"
          >🖨 Накладная: отвоз</button>

          {/* Прочие действия над заказом. */}
          <span className="actions-divider" />
          <button className="btn-secondary" onClick={() => {
            setConfirmAction({
              title: 'Дублировать заказ',
              message: 'Создать копию этого заказа?',
              action: async () => {
                try {
                  const dup = await duplicateOrder(orderId)
                  navigate(`/orders/${dup.id}`)
                } catch (e: unknown) { const msg = (e as any)?.response?.data?.message || 'Ошибка дублирования заказа'; showToast(msg, 'error') }
              }
            })
          }}>Дублировать заказ</button>
          {/* V17: проблемный заказ. Поднятый флаг шлёт уведомление админам и виден в UI. */}
          {!isReadonly && (
            order.is_problem ? (
              <button
                className="btn-success"
                title={`Снять флаг проблемы. Причина: ${order.problem_reason || '—'}`}
                onClick={async () => {
                  try {
                    const updated = await setOrderProblem(orderId, false)
                    setOrder(updated)
                    showToast('Флаг проблемы снят', 'success')
                  } catch (e: unknown) {
                    showToast((e as any)?.response?.data?.message || 'Ошибка', 'error')
                  }
                }}
              >✓ Проблема решена</button>
            ) : (
              <button
                className="btn-warning"
                title="Пометить заказ проблемным — придёт уведомление администраторам"
                onClick={() => {
                  const reason = prompt('Опишите проблему (минимум 10 символов):')?.trim()
                  if (!reason) return
                  if (reason.length < 10) { showToast('Минимум 10 символов', 'error'); return }
                  setOrderProblem(orderId, true, reason).then(updated => {
                    setOrder(updated)
                    showToast('Заказ помечен проблемным, админы оповещены', 'success')
                  }).catch((e: unknown) => {
                    showToast((e as any)?.response?.data?.message || 'Ошибка', 'error')
                  })
                }}
              >⚠ Проблема</button>
            )
          )}
        </div>
        {/* Баннер о проблеме — на видном месте если флаг поднят. */}
        {order.is_problem && (
          <div style={{
            marginTop: 12, padding: '10px 14px',
            background: '#fdecea', border: '1px solid #f5b7b1',
            borderRadius: 6, color: '#922b21',
          }}>
            <strong>⚠ Проблемный заказ:</strong> {order.problem_reason || 'причина не указана'}
          </div>
        )}
      </div>

      {/* V44 (правка №2 от 17.09): что поправили по факту.
          Оператору нужна не только новая цена, но и прежняя — иначе клиенту
          не объяснить, почему сумма изменилась: перемерили ковёр или
          определили другой материал. Правки оператора тоже попадают сюда,
          но помечены отдельно. */}
      {adjustments.length > 0 && (
        <div className="card" style={{ borderLeft: '4px solid #e67e22' }}>
          <h2 style={{ marginTop: 0 }}>Данные ковров скорректированы</h2>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--font-sm)' }}>
              <thead>
                <tr>
                  <th>Ковёр</th>
                  <th style={{ width: 90 }}>Что</th>
                  <th>Было</th>
                  <th>Стало</th>
                  <th style={{ width: 170 }}>Стоимость позиции</th>
                  <th style={{ width: 180 }}>Кто и когда</th>
                </tr>
              </thead>
              <tbody>
                {adjustments.map(a => {
                  const before = Number(a.price_before ?? 0)
                  const after = Number(a.price_after ?? 0)
                  const diff = after - before
                  return (
                    <tr key={a.id}>
                      <td>{a.item_name || `позиция #${a.order_item_id}`}</td>
                      <td>{a.field === 'DIMENSIONS' ? 'Размеры' : 'Материал'}</td>
                      <td style={{ color: 'var(--c-text-secondary)' }}>{a.old_value || '—'}</td>
                      <td style={{ fontWeight: 600 }}>{a.new_value || '—'}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {before.toFixed(0)} → <strong>{after.toFixed(0)} ₽</strong>
                        {diff !== 0 && (
                          <span style={{ marginLeft: 6, color: diff > 0 ? '#c0392b' : '#27ae60' }}>
                            {diff > 0 ? '+' : ''}{diff.toFixed(0)}
                          </span>
                        )}
                      </td>
                      <td style={{ color: 'var(--c-text-secondary)' }}>
                        {a.changed_by || '—'}
                        {a.source === 'OPERATOR' && ' · оператор'}
                        <div>{new Date(a.created_at).toLocaleString('ru')}</div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Items */}
      <div className="card" data-tour="order-items">
        <div className="page-header" style={{ marginBottom: 12 }}>
          <h2 style={{ margin: 0 }}>Позиции заказа</h2>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
            {/* V19 (#1): отменённые позиции скрыты по дефолту. Снять галку — показать. */}
            {items.some(i => i.status === 'CANCELLED') && (
              <label className="toggle-box">
                <input
                  type="checkbox"
                  checked={!hideCanceledItems}
                  onChange={e => setHideCanceledItems(!e.target.checked)}
                />
                Показать отменённые
              </label>
            )}
            {/* ПР-002: однотипные изделия, заведённые по одному, — в одну позицию «×N». */}
            {isEditable && items.filter(i => i.status === 'CREATED').length > 1 && (
              <button
                className="btn-secondary"
                title="Объединить одинаковые позиции (тот же тип, размеры, описание и услуги, работа не начата) в одну с количеством"
                onClick={async () => {
                  try {
                    const res = await groupIdenticalItems(orderId)
                    await loadOrder()
                    showToast(res.merged > 0 ? `Объединено позиций: ${res.merged}` : 'Одинаковых позиций не нашлось', res.merged > 0 ? 'success' : 'warning')
                  } catch (e: unknown) {
                    showToast((e as any)?.response?.data?.message || 'Не удалось объединить', 'error')
                  }
                }}
              >Объединить одинаковые</button>
            )}
            {isEditable && (
              <button className="btn-primary" style={sectionActionBtn} onClick={() => setShowAddItem(true)}>+ Добавить позицию</button>
            )}
          </div>
        </div>
        {/* Горизонтальный скролл: в «Действиях» до четырёх кнопок, на узких
            экранах колонка иначе обрезалась по краю карточки. */}
        <div style={{ overflowX: 'auto' }}>
        <table className="items-table" style={{ minWidth: 1080 }}>
          <thead>
            <tr>
              <th style={{ width: 100 }}>#</th>
              <th style={{ width: 180 }}>Тип</th>
              <th>Описание / Дефекты</th>
              <th style={{ width: 160 }}>Размеры</th>
              <th style={{ width: 120 }}>Статус</th>
              <th style={{ width: 120, textAlign: 'right' }}>Стоимость</th>
              {isEditable && <th style={{ width: 300, textAlign: 'right' }}>Действия</th>}
            </tr>
          </thead>
          <tbody>
            {items.length === 0 ? (
              <tr><td colSpan={isEditable ? 7 : 6} className="empty">Нет позиций</td></tr>
            ) : (() => {
                // V10: «по умолчанию»-сортировки нет — порядок добавления сохраняется,
                // потому что auto-add теперь живёт на SKU и не влияет на тип позиции.
                // Тумблер «Скрыть отменённые» убирает CANCELLED-позиции из таблицы (но не из заказа).
                const sorted = hideCanceledItems ? items.filter(i => i.status !== 'CANCELLED') : items
                return sorted.map((item, idx) => (
                  <ItemRow
                    key={item.id}
                    item={item}
                    index={idx + 1}
                    orderId={orderId}
                    employees={employees}
                    roles={roles}
                    onRefresh={loadOrder}
                    isEditable={isEditable}
                    initialPhotos={photosByItemId.get(item.id) ?? NO_PHOTOS}
                    onPhotosChanged={(itemId, list) => setPhotosByItemId(prev => new Map(prev).set(itemId, list))}
                    // Служебные позиции (приём, доставка, оформление): цену показываем
                    // итоговую (после порога/зоны/промокода), количество не меняется.
                    isDefaultType={SERVICE_ITEM_TYPE_NAMES.has(item.item_type_name ?? '')}
                    freshlyAdded={freshlyAddedIds.has(item.id)}
                    onCancelItem={(it) => setCancelItem(it)}
                    services={servicesByItem.get(item.id) || []}
                    onQuickAssign={handleQuickAssign}
                    onQuickStatus={handleQuickStatus}
                  />
                ))
              })()
            }
          </tbody>
        </table>
        </div>
      </div>

      {/* Расчёт стоимости */}
      <div className="card" data-tour="order-calc">
        <h2 style={{ marginTop: 0 }}>Расчёт стоимости</h2>
        {/* V42: по какому прайсу считается заказ. Пока дата прайса не сегодняшняя,
            цены берутся из версий каталога на тот день — правка прайса не меняет
            уже оформленный заказ, и смена типа позиции туда-обратно возвращает
            прежнюю сумму. Перевести заказ на новые цены можно только этой кнопкой. */}
        {order.price_date && (
          <div style={{
            display: 'flex', justifyContent: 'space-between', alignItems: 'center',
            gap: 8, marginBottom: 8, fontSize: 'var(--font-sm)', color: 'var(--c-text-secondary)',
          }}>
            <span title="Цены услуг считаются по прайсу на эту дату">
              Прайс от {new Date(order.price_date).toLocaleDateString('ru')}
            </span>
            {isEditable && order.price_date !== todayIso() && (
              <button
                className="btn-secondary btn-sm"
                title="Пересчитать услуги по сегодняшним ценам каталога"
                onClick={() => setConfirmAction({
                  title: 'Пересчитать по текущему прайсу?',
                  message: 'Услуги заказа пересчитаются по сегодняшним ценам каталога — '
                    + 'итоговая сумма может измениться. Услуги с ручной ценой останутся как есть.',
                  action: () => { void handleReprice() },
                })}
              >Пересчитать по текущему прайсу</button>
            )}
          </div>
        )}
        {/* V54 (ТЗ v2, блок 6): заказ по контракту юрлица. Договорная цена за м²
            фиксируется на заказе при привязке — правка контракта задним числом
            уже учтённые заказы не трогает. Метры идут в план-факт только после
            отметки сдачи заказчику. */}
        {(clientContracts.length > 0 || order.contract_id) && (
          <div style={{
            marginBottom: 12, padding: 10, borderRadius: 6,
            background: order.contract_id ? '#eaf4fd' : 'var(--c-bg-secondary, #f8f9fa)',
            fontSize: 'var(--font-sm)',
          }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <strong>Контракт:</strong>
              {isEditable ? (
                <select
                  value={order.contract_id ?? ''}
                  onChange={e => { void handleContractChange(e.target.value ? Number(e.target.value) : null) }}
                  style={{ maxWidth: 320 }}
                >
                  <option value="">Без контракта (обычный прайс)</option>
                  {clientContracts.map(c => (
                    <option key={c.id} value={c.id}>
                      {contractNo(c)} — {c.price_per_sqm != null ? `${Number(c.price_per_sqm).toLocaleString('ru')} ₽/м²` : 'цена по прайсу'}
                    </option>
                  ))}
                  {/* Контракт мог уйти в архив — показываем его, чтобы связь была видна. */}
                  {order.contract_id != null && !clientContracts.some(c => c.id === order.contract_id) && (
                    <option value={order.contract_id}>Контракт #{order.contract_id} (в архиве)</option>
                  )}
                </select>
              ) : (
                <span>{order.contract_id ? `Контракт #${order.contract_id}` : 'нет'}</span>
              )}
              {order.contract_price_per_sqm != null && (
                <span title="Цена зафиксирована при привязке заказа к контракту">
                  по {Number(order.contract_price_per_sqm).toLocaleString('ru')} ₽/м²
                </span>
              )}
            </div>
            {order.contract_id != null && (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8, flexWrap: 'wrap' }}>
                {order.contract_delivered_at ? (
                  <>
                    <span style={{ color: '#27ae60', fontWeight: 600 }}>
                      Сдан по контракту {new Date(order.contract_delivered_at).toLocaleDateString('ru')}
                    </span>
                    {isEditable && (
                      <button className="btn-secondary btn-sm" onClick={() => { void handleContractDelivery(false) }}>
                        Отменить сдачу
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <span style={{ color: 'var(--c-text-secondary)' }}>
                      Пока не сдан — метры в объём контракта не засчитаны
                    </span>
                    {isEditable && (
                      <button className="btn-secondary btn-sm" onClick={() => { void handleContractDelivery(true) }}>
                        Отметить сдачу
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid #eee' }}>
            <span>Сумма позиций (базовая):</span>
            <strong>{Number(order.base_amount).toFixed(2)} &#8381;</strong>
          </div>

          {orderModifiers.length > 0 && (
            <div>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>Модификаторы:</div>
              {orderModifiers.map(m => {
                // Эффект в рублях считает бэк (discount_amount); для старых записей — по проценту.
                const amount = m.discount_amount != null
                  ? Number(m.discount_amount)
                  : Number(order.base_amount) * m.percent / 100
                const isPositive = !isDiscount(m)
                const alreadyOnClient = clientModifierIds.has(m.modifier_id)
                return (
                  <div key={m.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '4px 0' }}>
                    <span>
                      {m.modifier_name} ({modifierText(m)})
                      {m.promo_code && <code style={{ marginLeft: 6 }}>{m.promo_code}</code>}
                      {m.kind === 'FREE_DELIVERY' && (
                        <span style={{ color: 'var(--c-text-secondary)', fontSize: 'var(--font-sm)' }}> — доставка в позициях обнулена</span>
                      )}
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ color: isPositive ? '#e74c3c' : '#27ae60', fontWeight: 600 }}>
                        {amount > 0 ? '+' : ''}{amount.toFixed(2)} &#8381;
                      </span>
                      {/* V19: точечный перенос модификатора на клиента — кнопка прячется,
                          если он уже привязан или у заказа нет клиента. */}
                      {isEditable && order.client_id && !alreadyOnClient && (
                        <button
                          className="btn-secondary btn-sm"
                          title="Сохранить именно этот модификатор в клиента"
                          style={{ padding: '2px 8px', fontSize: 'var(--font-sm)' }}
                          onClick={async () => {
                            try {
                              await addClientModifier(order.client_id!, m.modifier_id)
                              setClientModifierIds(prev => new Set([...prev, m.modifier_id]))
                              showToast('Модификатор сохранён в клиента', 'success')
                            } catch (e: unknown) {
                              showToast((e as any)?.response?.data?.message || 'Ошибка', 'error')
                            }
                          }}
                        >→ клиенту</button>
                      )}
                      {alreadyOnClient && (
                        <span title="Этот модификатор уже привязан к клиенту"
                          style={{ fontSize: 'var(--font-sm)', color: '#27ae60' }}>✓ у клиента</span>
                      )}
                      {isEditable && (
                        <button className="btn-danger btn-sm" onClick={() => handleRemoveModifier(m.modifier_id)} style={{ padding: '2px 6px' }}>&times;</button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {isEditable && (() => {
            // ПР-018: в списке только действующие скидки; промокоды подписаны кодом.
            const usedIds = orderModifiers.map(m => m.modifier_id)
            const available = allModifiers.filter(m => !usedIds.includes(m.id) && isApplicableNow(m))
            return (
              <div style={{ marginTop: 4, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                {available.length > 0 && (
                  <StyledSelect<string>
                    value=""
                    width={300}
                    ariaLabel="Добавить скидку или надбавку"
                    placeholder="+ Добавить скидку / надбавку…"
                    options={available.map(m => ({
                      value: String(m.id),
                      label: `${m.name} (${modifierText(m)})${m.promo_code ? ` · ${m.promo_code}` : ''}`,
                    }))}
                    onChange={v => { const id = Number(v); if (id) void handleAddModifier(id) }}
                  />
                )}
                <input
                  value={promoInput}
                  onChange={e => setPromoInput(e.target.value.toUpperCase())}
                  onKeyDown={e => { if (e.key === 'Enter') void handleApplyPromo(promoInput) }}
                  placeholder="Промокод"
                  style={{ width: 140, height: 'var(--control-h)' }}
                />
                <button className="btn-secondary btn-sm" disabled={!promoInput.trim()} onClick={() => void handleApplyPromo(promoInput)}>
                  Применить
                </button>
              </div>
            )
          })()}

          {/* Округление вниз до сотни делает бэк (OrderService.roundDownToHundred).
              Показываем строку, иначе оператор не понимает, почему база + модификаторы
              не сходятся с ИТОГО. */}
          {(() => {
            // Бесплатная доставка уже вычтена из позиций (base_amount), её не считаем второй раз.
            const beforeRounding = Number(order.base_amount)
              + orderModifiers
                .filter(m => m.kind !== 'FREE_DELIVERY')
                .reduce((acc, m) => acc + (m.discount_amount != null
                  ? Number(m.discount_amount)
                  : Number(order.base_amount) * m.percent / 100), 0)
            const diff = beforeRounding - Number(order.total_amount)
            if (diff < 0.005) return null
            return (
              <div style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0', color: '#7f8c8d', fontSize: 'var(--font-sm)' }}>
                <span>Округление до 100 &#8381;:</span>
                <span>&minus;{diff.toFixed(2)} &#8381;</span>
              </div>
            )
          })()}

          {/* Итог выделяем жирностью и линией, а не третьим размером шрифта:
              в карточке ровно два кегля — основной и мелкий. */}
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '12px 0', borderTop: '2px solid #333', marginTop: 8 }}>
            <strong>ИТОГО:</strong>
            <strong>{Number(order.total_amount).toFixed(2)} &#8381;</strong>
          </div>

          {/* V19: кнопка bulk-переноса — теперь явно «все оставшиеся», чтобы не путать
              с точечными кнопками «→ клиенту» рядом с каждым модификатором. */}
          {isEditable && order.client_id && orderModifiers.some(m => !clientModifierIds.has(m.modifier_id)) && (
            <button className="btn-secondary btn-sm" onClick={async () => {
              await handlePushToClient()
              // После bulk-push считаем что ВСЕ модификаторы заказа теперь у клиента.
              setClientModifierIds(prev => {
                const next = new Set(prev)
                orderModifiers.forEach(m => next.add(m.modifier_id))
                return next
              })
            }} style={{ alignSelf: 'flex-start' }}>
              Сохранить все оставшиеся модификаторы клиенту
            </button>
          )}
        </div>
      </div>

      {/* V45 (правка №3 от 19.09): возвраты и компенсации.
          Отдельный блок, а не строка в расчёте: это не скидка и не изменение
          цены заказа, а деньги, которые компания отдала обратно. В аналитике
          такие суммы считаются потерями по претензиям. */}
      <div className="card">
        <div className="page-header" style={{ marginBottom: 12 }}>
          <h2 style={{ margin: 0 }}>Возвраты и компенсации</h2>
          {!isReadonly && (
            <button className="btn-secondary" onClick={() => setShowRefund(true)}>
              + Зафиксировать
            </button>
          )}
        </div>
        {refunds.length === 0 ? (
          <div style={{ color: 'var(--c-text-secondary)', fontSize: 'var(--font-sm)' }}>
            По этому заказу возвратов и компенсаций не было.
          </div>
        ) : (
          <>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--font-sm)' }}>
              <thead>
                <tr>
                  <th style={{ width: 110 }}>Дата</th>
                  <th style={{ width: 180 }}>Событие</th>
                  <th style={{ width: 110 }}>Сумма</th>
                  <th>Причина</th>
                  <th style={{ width: 150 }}>Кто внёс</th>
                  {!isReadonly && <th style={{ width: 40 }}></th>}
                </tr>
              </thead>
              <tbody>
                {refunds.map(r => (
                  <tr key={r.id}>
                    <td style={{ whiteSpace: 'nowrap' }}>{new Date(r.occurred_on).toLocaleDateString('ru')}</td>
                    <td>{REFUND_KIND_LABELS[r.kind] || r.kind}</td>
                    <td style={{ whiteSpace: 'nowrap', color: '#c0392b', fontWeight: 600 }}>
                      −{Number(r.amount).toFixed(0)} ₽
                    </td>
                    <td>
                      {r.reason}
                      {r.comment && (
                        <div style={{ color: 'var(--c-text-secondary)' }}>{r.comment}</div>
                      )}
                    </td>
                    <td style={{ color: 'var(--c-text-secondary)' }}>{r.created_by || '—'}</td>
                    {!isReadonly && (
                      <td>
                        <button
                          className="btn-secondary btn-sm"
                          title="Удалить ошибочную запись"
                          onClick={() => setConfirmAction({
                            title: 'Удалить запись?',
                            message: `${REFUND_KIND_LABELS[r.kind] || r.kind} на ${Number(r.amount).toFixed(0)} ₽ будет удалён из потерь по претензиям.`,
                            action: () => { void handleDeleteRefund(r.id) },
                          })}
                        >✕</button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            <div style={{ marginTop: 10, textAlign: 'right', fontWeight: 600 }}>
              Всего потерь по заказу: <span style={{ color: '#c0392b' }}>
                {refunds.reduce((acc, r) => acc + Number(r.amount), 0).toFixed(0)} ₽
              </span>
            </div>
          </>
        )}
      </div>

      {/* History */}
      <div className="card">
        <h2>История изменений статуса</h2>
        {history.length === 0 ? (
          <div className="empty">История пуста</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Время</th>
                <th>Было</th>
                <th>Стало</th>
              </tr>
            </thead>
            <tbody>
              {history.map(h => (
                <tr key={h.id}>
                  <td>{new Date(h.changed_at).toLocaleString('ru')}</td>
                  <td>{h.old_status ? <Badge status={h.old_status} labels={ORDER_STATUS_LABELS} /> : '—'}</td>
                  <td><Badge status={h.new_status} labels={ORDER_STATUS_LABELS} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {showAddItem && (
        <AddItemModal
          orderId={orderId}
          itemTypes={itemTypes}
          onClose={() => setShowAddItem(false)}
          onAdded={(newIds) => {
            setShowAddItem(false)
            // Помечаем свежедобавленные ID — ItemRow раскроет их и поставит фокус
            // в поле описания, чтобы оператор сразу дописывал, не раскрывая каждую.
            setFreshlyAddedIds(prev => {
              const next = new Set(prev)
              for (const id of newIds) next.add(id)
              return next
            })
            void loadOrder()
          }}
        />
      )}
      {showPay && <PayModal onClose={() => setShowPay(false)} onPay={handlePay} />}

      {/* Правка №3 (19.09): фиксация возврата или компенсации по претензии. */}
      {showRefund && (
        <RefundModal
          orderTotal={Number(order.total_amount)}
          onClose={() => setShowRefund(false)}
          onSubmit={data => { void handleAddRefund(data) }}
        />
      )}
      {showDeliverAndPay && <DeliverAndPayModal onClose={() => setShowDeliverAndPay(false)} onSubmit={handleDeliverAndPay} />}
      {showCancelOrderModal && (
        <CancelReasonModal
          title="Отмена заказа"
          subject={`Заказ #${String(order.id).padStart(5, '0')} будет отменён.`}
          /* Правка №3 (13.09): причина отмены заказа — из справочника. */
          useCatalog
          onCancel={() => setShowCancelOrderModal(false)}
          onConfirm={confirmCancelOrder}
        />
      )}
      {showRollbackModal && (
        <CancelReasonModal
          title="Откат статуса"
          subject={`Заказ #${String(order.id).padStart(5, '0')} вернётся в предыдущий статус.`
            + (order.status === 'COMPLETED' && order.paid
              ? ' Отметка об оплате будет снята — после доставки заказ нужно будет оплатить заново.'
              : '')
            + ' Причина попадёт в журнал действий.'}
          confirmLabel="Откатить"
          placeholder="Например: ошибочно нажал «Доставлен», клиент ещё не получил заказ"
          onCancel={() => setShowRollbackModal(false)}
          onConfirm={confirmRollbackStatus}
        />
      )}
      {/* Правка №5: быстрые действия по позиции без раскрытия строки. */}
      {quickItem && (
        <QuickItemActionsModal
          orderId={orderId}
          item={quickItem.item}
          mode={quickItem.mode}
          services={(servicesByItem.get(quickItem.item.id) || []).filter(s => s.status !== 'CANCELLED')}
          employees={employees}
          roles={roles}
          onClose={() => setQuickItem(null)}
          onDone={async () => { await loadOrder() }}
        />
      )}
      {/* V19 (#3): модалка отмены позиции — та же CancelReasonModal что у услуг. */}
      {cancelItem && (
        <CancelReasonModal
          title="Отмена позиции"
          subject={`Позиция #${cancelItem.id} «${cancelItem.item_type_name || ''}» будет отменена.`}
          onCancel={() => setCancelItem(null)}
          onConfirm={async (reason) => {
            const itemId = cancelItem.id
            setCancelItem(null)
            try {
              await updateOrderItemStatus(orderId, itemId, { status: 'CANCELLED', cancellation_reason: reason })
              await loadOrder()
              showToast('Позиция отменена', 'success')
            } catch (e: unknown) {
              showToast((e as any)?.response?.data?.message || 'Ошибка отмены', 'error')
            }
          }}
        />
      )}
      {convertCandidates && (
        <ConvertToWarrantyModal
          orderId={orderId}
          candidates={convertCandidates}
          paid={order.paid}
          onClose={() => setConvertCandidates(null)}
          onConfirm={handleConvertWarranty}
        />
      )}
      {showWarranty && (
        <WarrantyModal
          items={items}
          onClose={() => setShowWarranty(false)}
          onConfirm={handleWarranty}
        />
      )}

      {confirmAction && (
        <ConfirmModal
          title={confirmAction.title}
          message={confirmAction.message}
          onConfirm={() => { setConfirmAction(null); confirmAction.action() }}
          onCancel={() => setConfirmAction(null)}
        />
      )}

      {showClientCard && (
        <div className="modal-overlay" onClick={() => setShowClientCard(null)}>
          <div className="modal large" onClick={e => e.stopPropagation()} style={{ maxHeight: '85vh', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 16 }}>
              <div>
                <h2 style={{ margin: 0 }}>{showClientCard.name}</h2>
                <div style={{ color: '#888', fontSize: 'var(--font-sm)', marginTop: 4 }}>
                  {showClientCard.client_type === 'LEGAL_ENTITY' ? 'Юридическое лицо' : 'Физическое лицо'} &middot; #{showClientCard.id}
                </div>
              </div>
              {/* V19 (#8): кнопка «Редактировать» — открывает страницу клиентов с предзаполненным формом редактирования.
                  ПР-008: доступна и у завершённого заказа — правится карточка клиента, а не заказ. */}
              {!isReadonly && (
                <button
                  className="btn-secondary btn-sm"
                  onClick={() => {
                    const cid = showClientCard.id
                    setShowClientCard(null)
                    navigate(`/clients?editId=${cid}`)
                  }}
                  title="Редактировать данные клиента"
                >✎ Редактировать</button>
              )}
            </div>
            <div style={{ display: 'flex', gap: 32, flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 250px' }}>
                {showClientCard.client_type === 'INDIVIDUAL' && (
                  <>
                    <div style={{ marginBottom: 8 }}><strong>Фамилия:</strong> {showClientCard.last_name || 'не указано'}</div>
                    <div style={{ marginBottom: 8 }}><strong>Имя:</strong> {showClientCard.first_name || 'не указано'}</div>
                  </>
                )}
                {showClientCard.client_type === 'LEGAL_ENTITY' && (
                  <>
                    <div style={{ marginBottom: 8 }}><strong>ИНН:</strong> {showClientCard.inn || 'не указано'}</div>
                    <div style={{ marginBottom: 8 }}><strong>Контактное лицо:</strong> {showClientCard.contact_person || 'не указано'}</div>
                    <div style={{ marginBottom: 8 }}><strong>Тел. контакта:</strong> {showClientCard.contact_person_phone || 'не указано'}</div>
                  </>
                )}
                <div style={{ marginBottom: 8 }}><strong>Телефон:</strong> {showClientCard.phone || 'не указано'}</div>
                <div style={{ marginBottom: 8 }}><strong>Доп. телефон:</strong> {showClientCard.extra_phone || 'не указано'}</div>
              </div>
              <div style={{ flex: '1 1 250px' }}>
                <div style={{ marginBottom: 8 }}><strong>Адрес:</strong> {showClientCard.address || 'не указано'}</div>
                <div style={{ marginBottom: 8 }}><strong>Район:</strong> {showClientCard.district || 'не указано'}</div>
                <div style={{ marginBottom: 8 }}><strong>Комментарий:</strong> {showClientCard.comment || 'не указано'}</div>
                <div style={{ marginBottom: 8 }}><strong>Создан:</strong> {new Date(showClientCard.created_at).toLocaleDateString('ru')}</div>
              </div>
            </div>
            {clientCardMods.length > 0 && (
              <div style={{ marginTop: 12 }}>
                <strong>Модификаторы цены:</strong>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                  {clientCardMods.map(m => (
                    <span key={m.id} style={{
                      padding: '3px 8px', borderRadius: 4, fontSize: 'var(--font-sm)', fontWeight: 600,
                      color: isDiscount(m) ? '#27ae60' : m.percent > 0 ? '#e74c3c' : '#888',
                      background: isDiscount(m) ? '#eafaf1' : m.percent > 0 ? '#fdedec' : '#f5f5f5',
                    }}>
                      {m.name} ({modifierText(m)})
                    </span>
                  ))}
                </div>
              </div>
            )}
            {/* Client Events */}
            <div style={{ marginTop: 16 }}>
              <strong>События клиента</strong>
              <div style={{ display: 'flex', gap: 4, marginTop: 8, marginBottom: 8 }}>
                <input
                  value={newEventNote}
                  onChange={e => setNewEventNote(e.target.value)}
                  placeholder="Добавить заметку..."
                  style={{ flex: 1 }}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && newEventNote.trim() && showClientCard) {
                      addClientEvent(showClientCard.id, 'NOTE', newEventNote.trim())
                        .then(() => getClientEvents(showClientCard.id))
                        .then(evts => { setClientEvents(evts.slice(0, 10)); setNewEventNote('') })
                        .catch(() => {})
                    }
                  }}
                />
                <button
                  className="btn-primary btn-sm"
                  disabled={!newEventNote.trim()}
                  onClick={() => {
                    if (newEventNote.trim() && showClientCard) {
                      addClientEvent(showClientCard.id, 'NOTE', newEventNote.trim())
                        .then(() => getClientEvents(showClientCard.id))
                        .then(evts => { setClientEvents(evts.slice(0, 10)); setNewEventNote('') })
                        .catch(() => {})
                    }
                  }}
                >Добавить</button>
              </div>
              <div style={{ maxHeight: 200, overflowY: 'auto' }}>
                {clientEvents.length === 0 ? (
                  <div style={{ color: '#999', fontSize: 'var(--font-sm)' }}>Нет событий</div>
                ) : clientEvents.map(ev => {
                  const typeColors: Record<string, string> = { NOTE: '#888', CALL: '#3498db', COMPLAINT: '#e74c3c', ORDER_CREATED: '#27ae60', WARRANTY: '#f39c12' }
                  return (
                    <div key={ev.id} style={{ display: 'flex', gap: 8, padding: '4px 0', borderBottom: '1px solid #f0f0f0', fontSize: 'var(--font-sm)' }}>
                      <span style={{ color: typeColors[ev.event_type] || '#888', fontWeight: 600, minWidth: 60 }}>
                        {ev.event_type === 'NOTE' ? 'Заметка' : ev.event_type === 'CALL' ? 'Звонок' : ev.event_type === 'COMPLAINT' ? 'Жалоба' : ev.event_type === 'ORDER_CREATED' ? 'Заказ' : ev.event_type === 'WARRANTY' ? 'Гарантия' : ev.event_type}
                      </span>
                      <span style={{ flex: 1 }}>{ev.description}</span>
                      <span style={{ color: '#999', whiteSpace: 'nowrap' }}>{new Date(ev.created_at).toLocaleDateString('ru')}</span>
                    </div>
                  )
                })}
              </div>
            </div>
            <div className="modal-actions" style={{ marginTop: 16 }}>
              <button className="btn-secondary" onClick={() => setShowClientCard(null)}>Закрыть</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
