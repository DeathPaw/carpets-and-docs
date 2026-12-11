import { useEffect, useState } from 'react'
import { usePersistentState } from '../hooks/usePersistentState'
import { modifierText, isDiscount } from '../utils/modifiers'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { getClients, createClient, updateClient, getClientOrders, searchClients, getClientModifiers, addClientModifier, removeClientModifier, getClientEvents, addClientEvent } from '../api/clients'
import { getPriceModifiers } from '../api/references'
import { useToast } from '../components/Toast'
import PageFilterBar, { pageActionBtn } from '../components/PageFilterBar'
import { getDistricts } from '../api/districts'
import { formatPhone } from '../components/PhoneInput'
import ClientFormFields, { type ClientFormState, emptyClientForm, validateClientForm } from '../components/ClientFormFields'
import ClientAnalyticsPanel from '../components/clients/ClientAnalyticsPanel'
import { formatOrderNumber } from '../utils/format'
import type { Client, Order, CreateClientRequest } from '../types'
import { contractsApi, CONTRACT_KIND_LABELS, contractNo } from '../api/contracts'
import type { Contract } from '../api/contracts'

function CreateClientModal({
  onClose,
  onCreated,
  editClient
}: {
  onClose: () => void
  onCreated: (client: Client) => void
  editClient?: Client
}) {
  const [form, setForm] = useState<ClientFormState>(() =>
    editClient
      ? {
          client_type: editClient.client_type,
          first_name: editClient.first_name || '',
          last_name: editClient.last_name || '',
          name: editClient.name || '',
          phone: editClient.phone || '',
          extra_phone: editClient.extra_phone || '',
          contact_person: editClient.contact_person || '',
          contact_person_phone: editClient.contact_person_phone || '',
          inn: editClient.inn || '',
          address: editClient.address || '',
          apartment: editClient.apartment || '',
          district: editClient.district || '',
          comment: editClient.comment || '',
          lat: editClient.lat,
          lon: editClient.lon,
          restart_status: editClient.restart_status || '',
          source: editClient.source || '',
          source_note: editClient.source_note || '',
          gender: editClient.gender || '',
          age: editClient.age != null ? String(editClient.age) : '',
        }
      : emptyClientForm()
  )
  // Пенсионер/постоянный клиент теперь живут как модификаторы цены; is_pensioner/is_regular
  // храним в БД для обратной совместимости, но UI-переключателя для них здесь нет —
  // при редактировании просто сохраняем текущее значение.
  // is_problem — отдельный флаг с UI-тумблером (оператор помечает проблемного клиента,
  // при выборе клиента в CreateOrderModal и в его карточке отрисовывается красный алерт).
  const [isProblem, setIsProblem] = useState(editClient?.is_problem || false)
  const flags = {
    is_pensioner: editClient?.is_pensioner || false,
    is_problem: isProblem,
    is_regular: editClient?.is_regular || false,
  }
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [clientMods, setClientMods] = useState<number[]>([])
  const [allMods, setAllMods] = useState<import('../types').PriceModifier[]>([])

  useEffect(() => {
    getPriceModifiers().then(setAllMods).catch(() => {})
    if (editClient) {
      getClientModifiers(editClient.id).then(mods => setClientMods(mods.map(m => m.id))).catch(() => {})
    }
  }, [editClient])

  const submit = async () => {
    const validationError = validateClientForm(form)
    if (validationError) { setError(validationError); return }

    setLoading(true)
    try {
      const data: CreateClientRequest = {
        client_type: form.client_type,
        first_name: form.first_name || undefined,
        last_name: form.last_name || undefined,
        // Для физлица собираем name из last_name + first_name; для юрлица — это название организации.
        name: form.client_type === 'INDIVIDUAL'
          ? `${form.last_name || ''} ${form.first_name || ''}`.trim() || form.name
          : form.name,
        phone: form.phone ? formatPhone(form.phone) : '',
        extra_phone: form.extra_phone ? formatPhone(form.extra_phone) : '',
        contact_person: form.contact_person || undefined,
        contact_person_phone: form.contact_person_phone ? formatPhone(form.contact_person_phone) : '',
        inn: form.inn || undefined,
        address: form.address || undefined,
        apartment: form.apartment || undefined,
        district: form.district || undefined,
        comment: form.comment || undefined,
        lat: form.lat,
        lon: form.lon,
        // V46: пустая строка в селекте = «не заполнено», в базе пусть будет null.
        restart_status: (form.restart_status || null) as CreateClientRequest['restart_status'],
        source: (form.source || null) as CreateClientRequest['source'],
        source_note: form.source === 'OTHER' ? (form.source_note || null) : null,
        gender: (form.gender || null) as CreateClientRequest['gender'],
        age: form.age ? Number(form.age) : null,
        ...flags,
      }
      const client = editClient
        ? await updateClient(editClient.id, data)
        : await createClient(data)
      onCreated(client)
    } catch {
      setError(editClient ? 'Ошибка при обновлении клиента' : 'Ошибка при создании клиента')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="modal-overlay">
      <div className="modal" onClick={e => e.stopPropagation()} style={{ maxHeight: '85vh', overflowY: 'auto', position: 'relative' }}>
        <button
          onClick={onClose}
          style={{ position: 'absolute', top: 12, right: 12, background: 'none', border: 'none', fontSize: '1.5em', cursor: 'pointer', color: '#888', lineHeight: 1 }}
          title="Закрыть"
        >&times;</button>
        <h2>{editClient ? 'Редактировать клиента' : 'Новый клиент'}</h2>

        <ClientFormFields value={form} onChange={setForm} />

        <div style={{ marginBottom: 12 }}>
          <label style={{
            display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer',
            padding: '6px 12px', borderRadius: 4,
            background: isProblem ? '#fdecea' : '#f5f5f5',
            border: `1px solid ${isProblem ? '#e74c3c' : '#ddd'}`,
            color: isProblem ? '#922b21' : '#555', fontWeight: isProblem ? 600 : 400,
          }}>
            <input
              type="checkbox"
              checked={isProblem}
              onChange={e => setIsProblem(e.target.checked)}
              style={{ margin: 0 }}
            />
            ⚠ Проблемный клиент
          </label>
          {isProblem && (
            <div style={{ marginTop: 4, fontSize: 'var(--font-sm)', color: '#7f8c8d' }}>
              При создании заказа этот клиент будет отмечен красным алертом,
              администраторы получат уведомление.
            </div>
          )}
        </div>

        {allMods.length > 0 && (
          <div style={{ marginBottom: 12 }}>
            <label style={{ fontWeight: 600, marginBottom: 6, display: 'block' }}>Модификаторы цены:</label>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {allMods.map(m => {
                const active = clientMods.includes(m.id)
                const color = isDiscount(m) ? '#27ae60' : m.percent > 0 ? '#e74c3c' : '#888'
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={async () => {
                      if (!editClient) return
                      if (active) {
                        await removeClientModifier(editClient.id, m.id)
                        setClientMods(prev => prev.filter(id => id !== m.id))
                      } else {
                        await addClientModifier(editClient.id, m.id)
                        setClientMods(prev => [...prev, m.id])
                      }
                    }}
                    disabled={!editClient}
                    style={{
                      padding: '4px 10px',
                      borderRadius: 4,
                      border: `2px solid ${active ? color : '#ddd'}`,
                      background: active ? (isDiscount(m) ? '#eafaf1' : m.percent > 0 ? '#fdedec' : '#f5f5f5') : '#fff',
                      color: active ? color : '#999',
                      fontWeight: active ? 600 : 400,
                      cursor: editClient ? 'pointer' : 'default',
                      fontSize: 'var(--font-sm)',
                    }}
                  >
                    {m.name} ({modifierText(m)})
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {error && <div className="error-msg">{error}</div>}
        <div className="modal-actions">
          <button className="btn-secondary" onClick={onClose}>Отмена</button>
          <button className="btn-primary" onClick={submit} disabled={loading}>
            {loading ? 'Сохранение...' : 'Сохранить'}
          </button>
        </div>
      </div>
    </div>
  )
}

function ClientOrdersModal({
  client,
  onClose
}: {
  client: Client
  onClose: () => void
}) {
  const navigate = useNavigate()
  const [orders, setOrders] = useState<Order[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const load = async () => {
      try {
        const data = await getClientOrders(client.id)
        setOrders(data)
      } catch {
        // ignore
      } finally {
        setLoading(false)
      }
    }
    void load()
  }, [client.id])

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal large" onClick={e => e.stopPropagation()} style={{ maxHeight: '85vh', overflowY: 'auto' }}>
        <h2>Заказы клиента: {client.name}</h2>
        {loading ? (
          <div className="loading">Загрузка...</div>
        ) : orders.length === 0 ? (
          <div className="empty">У клиента пока нет заказов</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Статус</th>
                <th>Сумма</th>
                <th>Оплачен</th>
                <th>Создан</th>
                <th>Действия</th>
              </tr>
            </thead>
            <tbody>
              {orders.map(order => (
                <tr key={order.id}>
                  <td>{formatOrderNumber(order.id, order.created_at)}</td>
                  <td>{order.status}</td>
                  <td>{Number(order.total_amount).toFixed(2)} &#8381;</td>
                  <td>{order.paid ? 'Да' : '—'}</td>
                  <td>{new Date(order.created_at).toLocaleDateString('ru')}</td>
                  <td>
                    <button
                      className="btn-secondary btn-sm"
                      onClick={() => {
                        onClose()
                        navigate(`/orders/${order.id}`)
                      }}
                    >
                      Открыть
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="modal-actions">
          <button className="btn-secondary" onClick={onClose}>Закрыть</button>
        </div>
      </div>
    </div>
  )
}

function ClientCardModal({
  client,
  onClose,
  onEdit,
  onShowOrders,
}: {
  client: Client
  onClose: () => void
  onEdit: (c: Client) => void
  onShowOrders: (c: Client) => void
}) {
  const [clientMods, setClientMods] = useState<import('../types').PriceModifier[]>([])
  /** ТЗ v2, блок 6: у юрлица в карточке видны его договоры и их выполнение. */
  const [contracts, setContracts] = useState<Contract[]>([])
  const [events, setEvents] = useState<{id: number, client_id: number, event_type: string, description: string, created_at: string}[]>([])
  const [newNote, setNewNote] = useState('')

  useEffect(() => {
    getClientModifiers(client.id).then(setClientMods).catch(() => {})
    getClientEvents(client.id).then(evts => setEvents(evts.slice(0, 10))).catch(() => {})
    if (client.client_type === 'LEGAL_ENTITY') {
      contractsApi.list({ clientId: client.id }).then(setContracts).catch(() => setContracts([]))
    } else {
      setContracts([])
    }
  }, [client.id])

  const handleAddNote = () => {
    if (!newNote.trim()) return
    addClientEvent(client.id, 'NOTE', newNote.trim())
      .then(() => getClientEvents(client.id))
      .then(evts => { setEvents(evts.slice(0, 10)); setNewNote('') })
      .catch(() => {})
  }

  const isLegal = client.client_type === 'LEGAL_ENTITY'

  const eventTypeColors: Record<string, string> = { NOTE: '#888', CALL: '#3498db', COMPLAINT: '#e74c3c', ORDER_CREATED: '#27ae60', WARRANTY: '#f39c12' }
  const eventTypeLabels: Record<string, string> = { NOTE: 'Заметка', CALL: 'Звонок', COMPLAINT: 'Жалоба', ORDER_CREATED: 'Заказ', WARRANTY: 'Гарантия' }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal large" onClick={e => e.stopPropagation()} style={{ maxHeight: '85vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 16 }}>
          <div>
            <h2 style={{ margin: 0 }}>{client.name}</h2>
            <div style={{ color: '#888', fontSize: 'var(--font-sm)', marginTop: 4 }}>
              {isLegal ? 'Юридическое лицо' : 'Физическое лицо'} &middot; #{client.id}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn-primary btn-sm" onClick={() => { onClose(); onEdit(client) }}>Редактировать</button>
            <button className="btn-secondary btn-sm" onClick={() => { onClose(); onShowOrders(client) }}>Заказы клиента</button>
          </div>
        </div>

        {client.is_problem && (
          <div style={{
            marginTop: 12, padding: '8px 12px', background: '#fdecea',
            border: '1px solid #e74c3c', borderRadius: 4, color: '#922b21', fontWeight: 600,
          }}>
            ⚠ Проблемный клиент
          </div>
        )}

        <div style={{ display: 'flex', gap: 32, flexWrap: 'wrap', marginTop: client.is_problem ? 12 : 0 }}>
          <div style={{ flex: '1 1 250px' }}>
            {!isLegal && (
              <>
                <div style={{ marginBottom: 8 }}><strong>Фамилия:</strong> {client.last_name || 'не указано'}</div>
                <div style={{ marginBottom: 8 }}><strong>Имя:</strong> {client.first_name || 'не указано'}</div>
              </>
            )}
            {isLegal && (
              <>
                <div style={{ marginBottom: 8 }}><strong>ИНН:</strong> {client.inn || 'не указано'}</div>
                <div style={{ marginBottom: 8 }}><strong>Контактное лицо:</strong> {client.contact_person || 'не указано'}</div>
                <div style={{ marginBottom: 8 }}><strong>Тел. контакта:</strong> {client.contact_person_phone ? formatPhone(client.contact_person_phone) : 'не указано'}</div>
              </>
            )}
            <div style={{ marginBottom: 8 }}><strong>Телефон:</strong> {client.phone ? formatPhone(client.phone) : 'не указано'}</div>
            <div style={{ marginBottom: 8 }}><strong>Доп. телефон:</strong> {client.extra_phone ? formatPhone(client.extra_phone) : 'не указано'}</div>
          </div>
          <div style={{ flex: '1 1 250px' }}>
            <div style={{ marginBottom: 8 }}><strong>Адрес:</strong> {client.address || 'не указано'}</div>
            <div style={{ marginBottom: 8 }}><strong>Район:</strong> {client.district || 'не указано'}</div>
            <div style={{ marginBottom: 8 }}><strong>Комментарий:</strong> {client.comment || 'не указано'}</div>
            <div style={{ marginBottom: 8 }}><strong>Создан:</strong> {new Date(client.created_at).toLocaleDateString('ru')}</div>
          </div>
        </div>

        {clientMods.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <strong>Модификаторы цены:</strong>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
              {clientMods.map(m => (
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

        {isLegal && (
          <div style={{ marginTop: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>Контракты</strong>
              <Link to="/contracts" onClick={onClose} style={{ fontSize: 'var(--font-sm)' }}>
                Перейти в реестр →
              </Link>
            </div>
            {contracts.length === 0 ? (
              <div style={{ color: '#999', fontSize: 'var(--font-sm)', marginTop: 4 }}>Контрактов нет</div>
            ) : (
              <table style={{ width: '100%', fontSize: 'var(--font-sm)', marginTop: 6 }}>
                <thead>
                  <tr><th>Номер</th><th>Вид</th><th>Срок</th><th>План, м²</th><th>Цена, ₽/м²</th><th>Статус</th></tr>
                </thead>
                <tbody>
                  {contracts.map(c => (
                    <tr key={c.id}>
                      <td>{contractNo(c)}</td>
                      <td>{c.kind ? CONTRACT_KIND_LABELS[c.kind] : '—'}</td>
                      <td>{c.signed_on ?? '…'}{c.expires_on ? ` — ${c.expires_on}` : ' — срок не указан'}</td>
                      <td>{c.planned_sqm != null ? Number(c.planned_sqm).toLocaleString('ru') : '—'}</td>
                      <td>{c.price_per_sqm != null ? Number(c.price_per_sqm).toLocaleString('ru') : '—'}</td>
                      <td>{c.is_active ? 'Действует' : 'В архиве'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {/* Client Events */}
        <div style={{ marginTop: 16 }}>
          <strong>События клиента</strong>
          <div style={{ display: 'flex', gap: 4, marginTop: 8, marginBottom: 8 }}>
            <input
              value={newNote}
              onChange={e => setNewNote(e.target.value)}
              placeholder="Добавить заметку..."
              style={{ flex: 1 }}
              onKeyDown={e => { if (e.key === 'Enter') handleAddNote() }}
            />
            <button className="btn-primary btn-sm" disabled={!newNote.trim()} onClick={handleAddNote}>Добавить</button>
          </div>
          <div style={{ maxHeight: 200, overflowY: 'auto' }}>
            {events.length === 0 ? (
              <div style={{ color: '#999', fontSize: 'var(--font-sm)' }}>Нет событий</div>
            ) : events.map(ev => (
              <div key={ev.id} style={{ display: 'flex', gap: 8, padding: '4px 0', borderBottom: '1px solid #f0f0f0', fontSize: 'var(--font-sm)' }}>
                <span style={{ color: eventTypeColors[ev.event_type] || '#888', fontWeight: 600, minWidth: 60 }}>
                  {eventTypeLabels[ev.event_type] || ev.event_type}
                </span>
                <span style={{ flex: 1 }}>{ev.description}</span>
                <span style={{ color: '#999', whiteSpace: 'nowrap' }}>{new Date(ev.created_at).toLocaleDateString('ru')}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="modal-actions" style={{ marginTop: 16 }}>
          <button className="btn-secondary" onClick={onClose}>Закрыть</button>
        </div>
      </div>
    </div>
  )
}

export default function ClientsPage() {
  const { showToast } = useToast()
  const [clients, setClients] = useState<Client[]>([])
  const [loading, setLoading] = useState(true)
  const [showCreate, setShowCreate] = useState(false)
  const [editClient, setEditClient] = useState<Client | null>(null)
  const [showOrders, setShowOrders] = useState<Client | null>(null)
  const [viewClient, setViewClient] = useState<Client | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchTimeout, setSearchTimeout] = useState<ReturnType<typeof setTimeout> | null>(null)
  // ANALYTICS — портрет базы (правки №1 и №2 от 13.09): свой набор фильтров,
  // агрегаты по заказам и выгрузка отобранного сегмента.
  const [tab, setTab] = useState<'INDIVIDUAL' | 'LEGAL_ENTITY' | 'ANALYTICS'>('INDIVIDUAL')
  // V19 (#5): раздельные фильтры — имя, телефон, № заказа.
  const [orderIdFilter, setOrderIdFilter] = useState('')
  // Район — клиентская фильтрация: список клиентов грузится целиком.
  const [districtFilter, setDistrictFilter] = useState<string[]>([])
  const [districtNames, setDistrictNames] = useState<string[]>([])
  useEffect(() => {
    getDistricts(true).then(ds => setDistrictNames(ds.map(d => d.name))).catch(() => setDistrictNames([]))
  }, [])

  const load = async () => {
    setLoading(true)
    try {
      const data = await getClients()
      setClients(data)
    } catch (e: unknown) {
      const msg = (e as any)?.response?.data?.message || 'Ошибка загрузки клиентов'
      showToast(msg, 'error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load() }, [])

  // V19 (#8): открыть карточку клиента в режиме редактирования по URL-параметру editId
  // (используется при переходе из карточки заказа: «✎ Редактировать клиента»).
  const [searchParams] = useSearchParams()
  useEffect(() => {
    const id = searchParams.get('editId')
    if (id && clients.length > 0) {
      const c = clients.find(c => c.id === Number(id))
      if (c) setEditClient(c)
    }
  }, [searchParams, clients])

  const handleSearch = (q: string) => {
    setSearchQuery(q)
    if (searchTimeout) clearTimeout(searchTimeout)
    const timeout = setTimeout(async () => {
      if (q.trim()) {
        setLoading(true)
        try {
          const results = await searchClients(q.trim())
          setClients(results)
        } catch (e: unknown) {
          const msg = (e as any)?.response?.data?.message || 'Ошибка поиска клиентов'
          showToast(msg, 'error')
        } finally {
          setLoading(false)
        }
      } else {
        void load()
      }
    }, 400)
    setSearchTimeout(timeout)
  }

  const handleCreated = () => {
    setShowCreate(false)
    setEditClient(null)
    void load()
  }

  // V19 (#5, #8): № заказа и legacy ID — отдельный lookup через бэк. Каждый из них,
  // если задан, ищет заказ → client_id. Результат: либо id клиента, либо -1 «не найден».
  const [orderLookupClientId, setOrderLookupClientId] = useState<number | null>(null)
  useEffect(() => {
    const oid = orderIdFilter.trim() ? Number(orderIdFilter) : null
    if (oid == null) { setOrderLookupClientId(null); return }
    if (!Number.isFinite(oid) || oid <= 0) { setOrderLookupClientId(-1); return }
    // Клиент ищется через заказ: находим заказ по номеру и берём его client_id.
    import('../api/orders').then(m => m.getOrdersQuery({ orderId: oid, size: 1 }))
      .then(res => setOrderLookupClientId(res.content[0]?.client_id ?? -1))
      .catch(() => setOrderLookupClientId(-1))
  }, [orderIdFilter])

  // ПР-033: сортировка по номеру последнего заказа (клик по заголовку); выбор запоминается.
  const [lastOrders, setLastOrders] = useState<Record<string, number>>({})
  useEffect(() => {
    import('../api/client').then(m => m.default.get<Record<string, number>>('/api/clients/last-orders'))
      .then(r => setLastOrders(r.data)).catch(() => setLastOrders({}))
  }, [])
  const [orderSort, setOrderSort] = usePersistentState<'' | 'asc' | 'desc'>('clients.orderSort', '')
  const cycleOrderSort = () => setOrderSort(s => s === '' ? 'desc' : s === 'desc' ? 'asc' : '')
  const lastOrderOf = (c: Client) => lastOrders[String(c.id)] ?? null
  const orderSortMark = orderSort === 'desc' ? ' ↓' : orderSort === 'asc' ? ' ↑' : ''
  const lastOrderTh = (
    <th style={{ width: 120, cursor: 'pointer' }} onClick={cycleOrderSort}
        title="Сортировка по номеру последнего заказа: ↓ → ↑ → без сортировки">
      Последний заказ{orderSortMark}
    </th>
  )
  const lastOrderTd = (c: Client) => (
    <td>{lastOrderOf(c) ? String(lastOrderOf(c)).padStart(5, '0') : '—'}</td>
  )

  const filteredUnsorted = clients.filter(c => {
    if ((c.client_type || 'INDIVIDUAL') !== tab) return false
    if (districtFilter.length > 0 && !districtFilter.includes(c.district || '')) return false
    if (orderLookupClientId !== null) {
      if (orderLookupClientId === -1) return false
      if (c.id !== orderLookupClientId) return false
    }
    return true
  })
  // Клиенты без заказов — всегда в конце.
  const filtered = orderSort === '' ? filteredUnsorted : [...filteredUnsorted].sort((a, b) => {
    const x = lastOrderOf(a), y = lastOrderOf(b)
    if (x == null && y == null) return 0
    if (x == null) return 1
    if (y == null) return -1
    return orderSort === 'asc' ? x - y : y - x
  })

  const renderIndividualsTable = (list: Client[]) => (
    <table>
      <thead>
        <tr>
          <th style={{ width: 70 }}>#</th>
          <th>Фамилия Имя</th>
          {/* Ширина под «+7 (931) 254-44-18» целиком: без неё номер разрывался
              между «-44-» и «18», и строка читалась как два разных значения. */}
          <th style={{ width: 170 }}>Телефон</th>
          <th style={{ width: 170 }}>Доп. телефон</th>
          <th>Адрес</th>
          {lastOrderTh}
          {/* Район убрали — у юрлиц его и так нет, для физлиц он в адресе по сути дублируется. */}
        </tr>
      </thead>
      <tbody>
        {list.length === 0 ? (
          <tr><td colSpan={6} className="empty">Клиенты не найдены</td></tr>
        ) : list.map(c => (
          <tr key={c.id} onClick={() => setViewClient(c)} style={{ cursor: 'pointer' }}>
            <td>{c.id}</td>
            <td>
              {c.name}
              {c.comment && <div style={{ fontSize: 'var(--font-sm)', color: '#888' }}>{c.comment}</div>}
            </td>
            <td style={{ whiteSpace: 'nowrap' }}>{c.phone || '—'}</td>
            <td style={{ whiteSpace: 'nowrap' }}>{c.extra_phone || '—'}</td>
            <td>{c.address || '—'}</td>
            {lastOrderTd(c)}
          </tr>
        ))}
      </tbody>
    </table>
  )

  const renderLegalTable = (list: Client[]) => (
    <table>
      <thead>
        <tr>
          <th style={{ width: 70 }}>#</th>
          <th>Организация</th>
          <th style={{ width: 130 }}>ИНН</th>
          <th>Контактное лицо</th>
          <th style={{ width: 170 }}>Тел. контакта</th>
          <th style={{ width: 170 }}>Телефон</th>
          <th>Адрес</th>
          {lastOrderTh}
        </tr>
      </thead>
      <tbody>
        {list.length === 0 ? (
          <tr><td colSpan={8} className="empty">Клиенты не найдены</td></tr>
        ) : list.map(c => (
          <tr key={c.id} onClick={() => setViewClient(c)} style={{ cursor: 'pointer' }}>
            <td>{c.id}</td>
            <td>
              {c.name}
              {c.comment && <div style={{ fontSize: 'var(--font-sm)', color: '#888' }}>{c.comment}</div>}
            </td>
            <td>{c.inn || '—'}</td>
            <td>{c.contact_person || '—'}</td>
            <td style={{ whiteSpace: 'nowrap' }}>{c.contact_person_phone || '—'}</td>
            <td style={{ whiteSpace: 'nowrap' }}>{c.phone || '—'}</td>
            <td>{c.address || '—'}</td>
            {lastOrderTd(c)}
          </tr>
        ))}
      </tbody>
    </table>
  )

  return (
    <div>
      <PageFilterBar
        title="Клиенты"
        districts={districtNames}
        districtValue={districtFilter}
        onDistrictChange={setDistrictFilter}
        orderNo={orderIdFilter}
        onOrderNoChange={setOrderIdFilter}
        search={searchQuery}
        onSearchChange={handleSearch}
        right={
          <button className="btn-primary" style={pageActionBtn} onClick={() => setShowCreate(true)}>
            + Новый клиент
          </button>
        }
        extra={
          /* Вкладки — такой же отбор, как район или поиск, поэтому едут вместе
             с шапкой: список клиентов длинный, и переключаться, прокручивая
             наверх, неудобно. */
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              className={tab === 'INDIVIDUAL' ? 'btn-primary' : 'btn-secondary'}
              onClick={() => setTab('INDIVIDUAL')}
            >
              Физические лица ({clients.filter(c => (c.client_type || 'INDIVIDUAL') === 'INDIVIDUAL').length})
            </button>
            <button
              className={tab === 'LEGAL_ENTITY' ? 'btn-primary' : 'btn-secondary'}
              onClick={() => setTab('LEGAL_ENTITY')}
            >
              Юридические лица ({clients.filter(c => c.client_type === 'LEGAL_ENTITY').length})
            </button>
            {/* Правки №1 и №2 (13.09): портрет базы — кто наши клиенты, по
                районам, источникам и скидкам, с выгрузкой отобранного сегмента. */}
            <button
              className={tab === 'ANALYTICS' ? 'btn-primary' : 'btn-secondary'}
              onClick={() => setTab('ANALYTICS')}
              style={{ marginLeft: 'auto' }}
            >
              Портрет базы
            </button>
          </div>
        }
      />

      {tab === 'ANALYTICS' ? (
        <ClientAnalyticsPanel districtNames={districtNames} />
      ) : loading ? (
        <div className="loading">Загрузка...</div>
      ) : tab === 'INDIVIDUAL' ? renderIndividualsTable(filtered) : renderLegalTable(filtered)}

      {showCreate && (
        <CreateClientModal
          onClose={() => setShowCreate(false)}
          onCreated={handleCreated}
        />
      )}

      {editClient && (
        <CreateClientModal
          onClose={() => setEditClient(null)}
          onCreated={handleCreated}
          editClient={editClient}
        />
      )}

      {showOrders && (
        <ClientOrdersModal
          client={showOrders}
          onClose={() => setShowOrders(null)}
        />
      )}

      {viewClient && (
        <ClientCardModal
          client={viewClient}
          onClose={() => setViewClient(null)}
          onEdit={(c) => { setViewClient(null); setEditClient(c) }}
          onShowOrders={(c) => { setViewClient(null); setShowOrders(c) }}
        />
      )}
    </div>
  )
}
