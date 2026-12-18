export type CameraRotation = 0 | 90 | 180 | 270

/** 多帧融合允许的帧间最大平均亮度差（超过则判定人物移动，自动退回最清晰单帧以杜绝重影） */
const MAX_BURST_MOTION_DIFF = 12
const ANALYSIS_W = 160
const ANALYSIS_H = 216

interface UvcCapabilities {
  focusMode?: string[]
  exposureMode?: string[]
  whiteBalanceMode?: string[]
}

export function drawRotatedMirror(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  canvasWidth: number,
  canvasHeight: number,
  rotation: CameraRotation,
) {
  ctx.save()
  ctx.clearRect(0, 0, canvasWidth, canvasHeight)
  ctx.translate(canvasWidth / 2, canvasHeight / 2)
  ctx.scale(-1, 1)
  ctx.rotate((rotation * Math.PI) / 180)
  const isVertical = rotation === 90 || rotation === 270
  const drawW = isVertical ? canvasHeight : canvasWidth
  const drawH = isVertical ? canvasWidth : canvasHeight
  ctx.drawImage(video, -drawW / 2, -drawH / 2, drawW, drawH)
  ctx.restore()
}

/** 尝试开启摄像头原生 UVC 连续对焦 / 自动曝光 / 自动白平衡（不支持时静默跳过） */
export async function applyCameraHardwareTuning(stream: MediaStream): Promise<void> {
  const track = stream.getVideoTracks()[0]
  if (!track || typeof track.getCapabilities !== 'function' || typeof track.applyConstraints !== 'function') {
    return
  }

  try {
    const caps = track.getCapabilities() as MediaTrackCapabilities & UvcCapabilities
    const advanced: Record<string, unknown> = {}
    if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
      advanced.focusMode = 'continuous'
    }
    if (Array.isArray(caps.exposureMode) && caps.exposureMode.includes('continuous')) {
      advanced.exposureMode = 'continuous'
    }
    if (Array.isArray(caps.whiteBalanceMode) && caps.whiteBalanceMode.includes('continuous')) {
      advanced.whiteBalanceMode = 'continuous'
    }
    if (Object.keys(advanced).length > 0) {
      await track.applyConstraints({
        advanced: [advanced as MediaTrackConstraintSet],
      })
    }
  } catch {
    // 部分驱动或浏览器不支持扩展 UVC 约束，保持默认即可
  }
}

function captureRawImageData(
  video: HTMLVideoElement,
  rotation: CameraRotation,
): { width: number; height: number; imageData: ImageData } | null {
  if (!video.videoWidth || !video.videoHeight) return null
  const isVertical = rotation === 90 || rotation === 270
  const width = isVertical ? video.videoHeight : video.videoWidth
  const height = isVertical ? video.videoWidth : video.videoHeight
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  drawRotatedMirror(ctx, video, width, height, rotation)
  return { width, height, imageData: ctx.getImageData(0, 0, width, height) }
}

/** 在小尺寸中心裁剪区上计算拉普拉斯方差（清晰度越高分值越大）并返回灰度缩略图用于运动检测 */
function analyzeFrame(imageData: ImageData): { sharpness: number; grayThumb: Uint8Array } {
  const { width, height, data } = imageData
  const thumb = new Uint8Array(ANALYSIS_W * ANALYSIS_H)

  // 取中间 72% 区域（聚焦人物主体而非边缘背景）
  const roiX = Math.floor(width * 0.14)
  const roiY = Math.floor(height * 0.14)
  const roiW = Math.max(1, Math.floor(width * 0.72))
  const roiH = Math.max(1, Math.floor(height * 0.72))

  for (let y = 0; y < ANALYSIS_H; y++) {
    const srcY = Math.min(height - 1, roiY + Math.floor((y * roiH) / ANALYSIS_H))
    const rowOff = srcY * width
    const dstOff = y * ANALYSIS_W
    for (let x = 0; x < ANALYSIS_W; x++) {
      const srcX = Math.min(width - 1, roiX + Math.floor((x * roiW) / ANALYSIS_W))
      const p = (rowOff + srcX) * 4
      thumb[dstOff + x] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8
    }
  }

  let sum = 0
  let sumSq = 0
  let count = 0
  for (let y = 1; y < ANALYSIS_H - 1; y++) {
    const row = y * ANALYSIS_W
    for (let x = 1; x < ANALYSIS_W - 1; x++) {
      const idx = row + x
      const lap =
        thumb[idx - ANALYSIS_W] +
        thumb[idx + ANALYSIS_W] +
        thumb[idx - 1] +
        thumb[idx + 1] -
        4 * thumb[idx]
      sum += lap
      sumSq += lap * lap
      count++
    }
  }

  const mean = count > 0 ? sum / count : 0
  const variance = count > 0 ? sumSq / count - mean * mean : 0
  return { sharpness: variance, grayThumb: thumb }
}

function meanAbsThumbDiff(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length)
  if (len === 0) return 255
  let total = 0
  for (let i = 0; i < len; i++) {
    total += Math.abs(a[i] - b[i])
  }
  return total / len
}

/** 等待摄像头产出真正的新视频帧（最多等待 maxWaitMs，避免低帧率暗光下重复采集同一帧） */
function waitNextVideoFrame(video: HTMLVideoElement, prevTime: number, maxWaitMs = 65): Promise<void> {
  return new Promise((resolve) => {
    const start = performance.now()
    const check = () => {
      if (video.currentTime !== prevTime || performance.now() - start >= maxWaitMs) {
        resolve()
        return
      }
      window.requestAnimationFrame(check)
    }
    window.requestAnimationFrame(check)
  })
}

export function captureSingleFrameDataUrl(
  video: HTMLVideoElement,
  rotation: CameraRotation,
  quality = 0.92,
): string | null {
  if (!video.videoWidth || !video.videoHeight) return null
  const isVertical = rotation === 90 || rotation === 270
  const canvas = document.createElement('canvas')
  canvas.width = isVertical ? video.videoHeight : video.videoWidth
  canvas.height = isVertical ? video.videoWidth : video.videoHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  drawRotatedMirror(ctx, video, canvas.width, canvas.height, rotation)
  return canvas.toDataURL('image/jpeg', quality)
}

/**
 * 8 帧真新帧连拍防抖 + 选清晰帧融合降噪：
 * - 等待摄像头真实产出 8 个不同视频帧，按中心区域拉普拉斯清晰度排序剔除模糊帧
 * - 取最清晰且运动差 <= 阈值的最多 6 帧做像素平均，大幅降低暗光颗粒噪点且不产生重影
 */
export async function captureBurstDenoisedDataUrl(
  video: HTMLVideoElement,
  rotation: CameraRotation,
  frameCount = 8,
  keepCount = 6,
): Promise<{ dataUrl: string; fusedCount: number } | null> {
  interface SampledFrame {
    width: number
    height: number
    imageData: ImageData
    sharpness: number
    grayThumb: Uint8Array
  }

  const frames: SampledFrame[] = []
  let lastTime = -1
  for (let i = 0; i < frameCount; i++) {
    if (i > 0) {
      await waitNextVideoFrame(video, lastTime, 65)
    }
    lastTime = video.currentTime
    const raw = captureRawImageData(video, rotation)
    if (!raw) continue
    const metrics = analyzeFrame(raw.imageData)
    frames.push({ ...raw, ...metrics })
  }

  if (frames.length === 0) return null

  frames.sort((a, b) => b.sharpness - a.sharpness)
  const best = frames[0]
  const selected: SampledFrame[] = [best]

  for (let i = 1; i < frames.length && selected.length < keepCount; i++) {
    const candidate = frames[i]
    if (candidate.width !== best.width || candidate.height !== best.height) continue
    if (meanAbsThumbDiff(best.grayThumb, candidate.grayThumb) <= MAX_BURST_MOTION_DIFF) {
      selected.push(candidate)
    }
  }

  const outCanvas = document.createElement('canvas')
  outCanvas.width = best.width
  outCanvas.height = best.height
  const outCtx = outCanvas.getContext('2d')
  if (!outCtx) return null

  if (selected.length === 1) {
    outCtx.putImageData(best.imageData, 0, 0)
  } else {
    const n = selected.length
    const totalBytes = best.imageData.data.length
    const fused = outCtx.createImageData(best.width, best.height)
    const dst = fused.data
    const sources = selected.map((f) => f.imageData.data)

    for (let p = 0; p < totalBytes; p += 4) {
      let r = 0
      let g = 0
      let b = 0
      for (let k = 0; k < n; k++) {
        const src = sources[k]
        r += src[p]
        g += src[p + 1]
        b += src[p + 2]
      }
      dst[p] = Math.round(r / n)
      dst[p + 1] = Math.round(g / n)
      dst[p + 2] = Math.round(b / n)
      dst[p + 3] = 255
    }
    outCtx.putImageData(fused, 0, 0)
  }

  return {
    dataUrl: outCanvas.toDataURL('image/jpeg', 0.94),
    fusedCount: selected.length,
  }
}
