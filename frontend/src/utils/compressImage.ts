/**
 * ПР-024: сжатие фото перед загрузкой.
 *
 * Снимок с телефона весит 3–8 МБ и уходил в программу как есть (base64 в
 * JSON): загрузка тянулась, интерфейс подвисал, а карточка заказа потом
 * открывалась десятки секунд (ПР-021). Уменьшаем длинную сторону до 1600 px
 * и пережимаем в JPEG — для фото ковра этого с запасом, файл ~200–500 КБ.
 * Небольшие картинки, GIF и SVG не трогаем.
 */
const MAX_SIDE = 1600
const QUALITY = 0.82
const SKIP_BELOW_BYTES = 350 * 1024

export interface PreparedImage {
  /** base64 без префикса data:… */
  base64: string
  contentType: string
  filename: string
  dataUrl: string
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Не удалось прочитать изображение'))
    img.src = src
  })
}

export async function prepareImage(file: File): Promise<PreparedImage> {
  const original = await readAsDataUrl(file)
  const pack = (dataUrl: string, contentType: string, filename: string): PreparedImage =>
    ({ base64: dataUrl.slice(dataUrl.indexOf(',') + 1), contentType, filename, dataUrl })

  const compressible = /^image\/(jpeg|png|webp|heic|heif)$/.test(file.type) || file.type === ''
  if (!compressible) return pack(original, file.type || 'application/octet-stream', file.name)
  try {
    const img = await loadImage(original)
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight))
    if (scale === 1 && file.size < SKIP_BELOW_BYTES) return pack(original, file.type || 'image/jpeg', file.name)
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(img.naturalWidth * scale)
    canvas.height = Math.round(img.naturalHeight * scale)
    const ctx = canvas.getContext('2d')
    if (!ctx) return pack(original, file.type, file.name)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const jpeg = canvas.toDataURL('image/jpeg', QUALITY)
    // Если вдруг вышло больше исходника (уже сжатый маленький файл) — оставляем исходник.
    if (jpeg.length >= original.length) return pack(original, file.type || 'image/jpeg', file.name)
    return pack(jpeg, 'image/jpeg', file.name.replace(/\.[^.]+$/, '') + '.jpg')
  } catch {
    // Браузер не смог прочитать формат (например, HEIC в старом Chrome) — шлём как есть.
    return pack(original, file.type || 'application/octet-stream', file.name)
  }
}
