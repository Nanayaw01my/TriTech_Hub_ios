/**
 * Make a photo small enough to send over a weak connection: at most `max`
 * pixels on the long side, saved as JPEG. Returns a data URL. If anything goes
 * wrong, the original is returned unchanged.
 */
export default function shrinkImage(dataUrl, { max = 1600, quality = 0.8 } = {}) {
  return new Promise((resolve) => {
    if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image')) return resolve(dataUrl)
    const img = new Image()
    img.onload = () => {
      try {
        const scale = Math.min(1, max / Math.max(img.width, img.height))
        const w = Math.round(img.width * scale)
        const h = Math.round(img.height * scale)
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        canvas.getContext('2d').drawImage(img, 0, 0, w, h)
        const out = canvas.toDataURL('image/jpeg', quality)
        resolve(out.length < dataUrl.length || !/^data:image\/jpe?g/i.test(dataUrl) ? out : dataUrl)
      } catch {
        resolve(dataUrl)
      }
    }
    img.onerror = () => resolve(dataUrl)
    img.src = dataUrl
  })
}
