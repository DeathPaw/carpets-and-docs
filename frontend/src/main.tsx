import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'
import { installModalBehaviour } from './modalGuard'
import { loadLookups } from './utils/lookups'

// Ставим до первого рендера: слушатели на document, от React не зависят.
installModalBehaviour()

// ПР-030: каналы привлечения и поводы обращения — из справочника до первого
// рендера. Сервер недоступен — работаем со встроенными списками.
void loadLookups().catch(() => {}).finally(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
})
