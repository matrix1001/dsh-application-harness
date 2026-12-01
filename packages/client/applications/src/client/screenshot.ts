/**
 * Capture the visible application page as a bounded image. The caller passes
 * the page host element; the result is a data URL the host stores as an image
 * attachment. Layout and styles come from the live DOM, so this is the only
 * client-side rendering path.
 * @module @matrix1001/dsh-application-harness-client-applications/client/screenshot
 */
import { toCanvas } from 'html-to-image'

/** The bounded capture the host accepts. */
export interface CapturedPage {
  readonly dataUrl: string
  readonly mediaType: 'image/webp' | 'image/png'
  readonly width: number
  readonly height: number
}

/** The longest edge a capture keeps; the host enforces the attachment limits. */
const MAX_EDGE = 1600

/**
 * Capture one visible element into a data URL.
 * @param root - the page host element.
 * @returns the encoded image and its pixel size.
 * @throws when the element has no visible area or the browser cannot render it.
 */
export async function capturePage(root: HTMLElement): Promise<CapturedPage> {
  const rect = root.getBoundingClientRect()
  if (rect.width < 1 || rect.height < 1) throw new Error('the page has no visible area')
  const pixelRatio = Math.min(2, MAX_EDGE / Math.max(rect.width, rect.height))
  const canvas = await toCanvas(root, {
    pixelRatio,
    cacheBust: true,
    backgroundColor: getComputedStyle(root).backgroundColor || '#ffffff',
  })
  const webp = canvas.toDataURL('image/webp', 0.9)
  if (webp.startsWith('data:image/webp')) {
    return { dataUrl: webp, mediaType: 'image/webp', width: canvas.width, height: canvas.height }
  }
  return { dataUrl: canvas.toDataURL('image/png'), mediaType: 'image/png', width: canvas.width, height: canvas.height }
}
