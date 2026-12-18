import { FilesetResolver, HandLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision'

export interface DetectedHand {
  landmarks: NormalizedLandmark[]
  isVictory: boolean
}

const WASM_BASE_PATH = '/mediapipe/wasm'
const MODEL_ASSET_PATH = '/mediapipe/hand_landmarker.task'

/** 21 点手部骨骼连接关系（MediaPipe 标准拓扑） */
const HAND_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
]

/** 食指与中指（组成 ✌ V 字手势的核心骨骼） */
const VICTORY_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [5, 6], [6, 7], [7, 8],
  [9, 10], [10, 11], [11, 12],
]

const FINGERTIP_INDICES = [4, 8, 12, 16, 20] as const

let landmarkerPromise: Promise<HandLandmarker> | null = null
let lastDetectTimestampMs = 0

async function createLandmarker(): Promise<HandLandmarker> {
  const vision = await FilesetResolver.forVisionTasks(WASM_BASE_PATH)
  try {
    return await HandLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: MODEL_ASSET_PATH,
        delegate: 'GPU',
      },
      runningMode: 'VIDEO',
      numHands: 2,
      minHandDetectionConfidence: 0.55,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    })
  } catch {
    // 部分驱动环境 GPU delegate 不可用时自动无缝回退 CPU WASM
    return HandLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: MODEL_ASSET_PATH,
        delegate: 'CPU',
      },
      runningMode: 'VIDEO',
      numHands: 2,
      minHandDetectionConfidence: 0.55,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    })
  }
}

export function getHandLandmarker(): Promise<HandLandmarker> {
  if (!landmarkerPromise) {
    landmarkerPromise = createLandmarker().catch((err) => {
      landmarkerPromise = null
      throw err
    })
  }
  return landmarkerPromise
}

function scaledDist(a: NormalizedLandmark, b: NormalizedLandmark, aspect: number): number {
  return Math.hypot((a.x - b.x) * aspect, a.y - b.y)
}

/**
 * 判断单只手是否为「✌ / 耶 / 剪刀手」：
 * - 使用宽高比校正距离，兼容 9:16 竖屏与横屏、左右手及手腕自然倾斜角度
 * - 要求食指与中指明确伸直且指尖张开成 V 字，无名指与小拇指自然弯曲收拢
 */
export function isVictoryGesture(landmarks: NormalizedLandmark[], aspect: number): boolean {
  if (landmarks.length < 21) return false

  const wrist = landmarks[0]
  const indexMcp = landmarks[5]
  const indexPip = landmarks[6]
  const indexTip = landmarks[8]

  const middleMcp = landmarks[9]
  const middlePip = landmarks[10]
  const middleTip = landmarks[12]

  const ringPip = landmarks[14]
  const ringTip = landmarks[16]

  const pinkyPip = landmarks[18]
  const pinkyTip = landmarks[20]

  const palmSize = scaledDist(wrist, middleMcp, aspect)
  if (palmSize < 0.03) return false

  const dIndexTip = scaledDist(indexTip, wrist, aspect)
  const dIndexPip = scaledDist(indexPip, wrist, aspect)
  const dMiddleTip = scaledDist(middleTip, wrist, aspect)
  const dMiddlePip = scaledDist(middlePip, wrist, aspect)
  const dRingTip = scaledDist(ringTip, wrist, aspect)
  const dRingPip = scaledDist(ringPip, wrist, aspect)
  const dPinkyTip = scaledDist(pinkyTip, wrist, aspect)
  const dPinkyPip = scaledDist(pinkyPip, wrist, aspect)

  const indexExtended =
    dIndexTip > dIndexPip * 1.12 && scaledDist(indexTip, indexMcp, aspect) > palmSize * 0.55
  const middleExtended =
    dMiddleTip > dMiddlePip * 1.12 && scaledDist(middleTip, middleMcp, aspect) > palmSize * 0.58

  const ringCurled = dRingTip < dRingPip * 1.08 && dRingTip < dMiddleTip * 0.80
  const pinkyCurled = dPinkyTip < dPinkyPip * 1.10 && dPinkyTip < dMiddleTip * 0.78

  // 食指与中指指尖明显张开成 V 字（避免并拢双指或单指误判）
  const vSpread = scaledDist(indexTip, middleTip, aspect) > palmSize * 0.22

  return indexExtended && middleExtended && ringCurled && pinkyCurled && vSpread
}

export function detectHandsOnCanvas(
  landmarker: HandLandmarker,
  sourceCanvas: HTMLCanvasElement,
): DetectedHand[] {
  const now = Math.round(performance.now())
  const ts = now > lastDetectTimestampMs ? now : lastDetectTimestampMs + 1
  lastDetectTimestampMs = ts

  const result = landmarker.detectForVideo(sourceCanvas, ts)
  const aspect =
    sourceCanvas.height > 0 ? sourceCanvas.width / sourceCanvas.height : 1

  const hands: DetectedHand[] = []
  for (const landmarks of result.landmarks ?? []) {
    hands.push({
      landmarks,
      isVictory: isVictoryGesture(landmarks, aspect),
    })
  }
  return hands
}

/** 轻量关键点平滑器：通过手腕最近邻匹配并做指数滑动平均，让实时轮廓跟手不抖动 */
export class HandContourSmoother {
  private prevHands: NormalizedLandmark[][] = []

  smooth(hands: DetectedHand[], alpha = 0.62): DetectedHand[] {
    if (hands.length === 0) {
      this.prevHands = []
      return []
    }

    const usedPrev = new Set<number>()
    const nextPrev: NormalizedLandmark[][] = []
    const smoothedHands: DetectedHand[] = []

    for (const hand of hands) {
      const wrist = hand.landmarks[0]
      let bestIdx = -1
      let bestDist = 0.16

      for (let i = 0; i < this.prevHands.length; i++) {
        if (usedPrev.has(i)) continue
        const pw = this.prevHands[i][0]
        const d = Math.hypot(wrist.x - pw.x, wrist.y - pw.y)
        if (d < bestDist) {
          bestDist = d
          bestIdx = i
        }
      }

      if (bestIdx >= 0) {
        usedPrev.add(bestIdx)
        const prev = this.prevHands[bestIdx]
        const blended = hand.landmarks.map((pt, idx) => {
          const old = prev[idx]
          return {
            x: old.x + (pt.x - old.x) * alpha,
            y: old.y + (pt.y - old.y) * alpha,
            z: old.z + (pt.z - old.z) * alpha,
            visibility: pt.visibility,
          }
        })
        nextPrev.push(blended)
        smoothedHands.push({ landmarks: blended, isVictory: hand.isVictory })
      } else {
        nextPrev.push(hand.landmarks)
        smoothedHands.push(hand)
      }
    }

    this.prevHands = nextPrev
    return smoothedHands
  }

  reset(): void {
    this.prevHands = []
  }
}

interface Point2D {
  x: number
  y: number
}

/** Andrew 单调链计算 2D 凸包，用于绘制手部柔光包络轮廓 */
function computeConvexHull(points: Point2D[]): Point2D[] {
  if (points.length <= 3) return points
  const sorted = [...points].sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x))
  const cross = (o: Point2D, a: Point2D, b: Point2D) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)

  const lower: Point2D[] = []
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop()
    }
    lower.push(p)
  }

  const upper: Point2D[] = []
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i]
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop()
    }
    upper.push(p)
  }

  upper.pop()
  lower.pop()
  return lower.concat(upper)
}

function drawRoundedClosedContour(ctx: CanvasRenderingContext2D, pts: Point2D[]) {
  if (pts.length < 3) return
  const n = pts.length
  ctx.beginPath()
  const firstMidX = (pts[n - 1].x + pts[0].x) / 2
  const firstMidY = (pts[n - 1].y + pts[0].y) / 2
  ctx.moveTo(firstMidX, firstMidY)
  for (let i = 0; i < n; i++) {
    const curr = pts[i]
    const next = pts[(i + 1) % n]
    const midX = (curr.x + next.x) / 2
    const midY = (curr.y + next.y) / 2
    ctx.quadraticCurveTo(curr.x, curr.y, midX, midY)
  }
  ctx.closePath()
}

/**
 * 在透明叠层 Canvas 上实时绘制手部柔光轮廓、指骨骨架与指尖节点：
 * - 普通手部入镜：柔和瓷白轮廓 + 纤细骨架（让顾客直观确认手已被识别）
 * - 识别出 ✌ 剪刀手：香槟金色高亮发光轮廓 + 食指/中指高光指尖 + 悬浮「✌ 已识别」徽标
 */
export function drawHandContours(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  hands: DetectedHand[],
): void {
  ctx.clearRect(0, 0, width, height)
  if (hands.length === 0) return

  const scale = Math.max(0.85, Math.min(width, height) / 620)

  for (const hand of hands) {
    const pts: Point2D[] = hand.landmarks.map((lm) => ({
      x: lm.x * width,
      y: lm.y * height,
    }))

    // 计算质心与略微外扩的柔光凸包轮廓
    let cx = 0
    let cy = 0
    let minY = height
    for (const p of pts) {
      cx += p.x
      cy += p.y
      if (p.y < minY) minY = p.y
    }
    cx /= pts.length
    cy /= pts.length

    const expandPx = 12 * scale
    const hull = computeConvexHull(pts).map((p) => {
      const dx = p.x - cx
      const dy = p.y - cy
      const len = Math.hypot(dx, dy) || 1
      return {
        x: p.x + (dx / len) * expandPx,
        y: p.y + (dy / len) * expandPx,
      }
    })

    // 1. 柔光手部包络轮廓
    ctx.save()
    drawRoundedClosedContour(ctx, hull)
    if (hand.isVictory) {
      ctx.fillStyle = 'rgba(212, 163, 106, 0.16)'
      ctx.strokeStyle = 'rgba(245, 200, 122, 0.96)'
      ctx.lineWidth = 2.6 * scale
      ctx.shadowColor = 'rgba(224, 173, 98, 0.72)'
      ctx.shadowBlur = 14 * scale
    } else {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.08)'
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.68)'
      ctx.lineWidth = 1.8 * scale
      ctx.setLineDash([7 * scale, 5 * scale])
      ctx.shadowColor = 'rgba(25, 24, 22, 0.25)'
      ctx.shadowBlur = 6 * scale
    }
    ctx.fill()
    ctx.stroke()
    ctx.restore()

    // 2. 完整 21 点手部骨骼连线
    ctx.save()
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.strokeStyle = hand.isVictory
      ? 'rgba(245, 208, 140, 0.72)'
      : 'rgba(255, 255, 255, 0.62)'
    ctx.lineWidth = (hand.isVictory ? 2.4 : 1.8) * scale
    ctx.beginPath()
    for (const [a, b] of HAND_CONNECTIONS) {
      ctx.moveTo(pts[a].x, pts[a].y)
      ctx.lineTo(pts[b].x, pts[b].y)
    }
    ctx.stroke()

    // ✌ 命中时单独加亮食指 + 中指 V 字指骨
    if (hand.isVictory) {
      ctx.strokeStyle = '#ffdf9e'
      ctx.lineWidth = 3.8 * scale
      ctx.shadowColor = 'rgba(224, 173, 98, 0.85)'
      ctx.shadowBlur = 12 * scale
      ctx.beginPath()
      for (const [a, b] of VICTORY_CONNECTIONS) {
        ctx.moveTo(pts[a].x, pts[a].y)
        ctx.lineTo(pts[b].x, pts[b].y)
      }
      ctx.stroke()
    }
    ctx.restore()

    // 3. 关节点与指尖高光
    ctx.save()
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]
      const isVictoryTip = hand.isVictory && (i === 8 || i === 12)
      const isTip = (FINGERTIP_INDICES as readonly number[]).includes(i)
      const radius = isVictoryTip ? 6 * scale : isTip ? 4 * scale : 2.3 * scale

      ctx.beginPath()
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2)
      if (isVictoryTip) {
        ctx.fillStyle = '#fff5dc'
        ctx.strokeStyle = '#d49a4c'
        ctx.lineWidth = 2.2 * scale
        ctx.shadowColor = 'rgba(245, 200, 122, 0.9)'
        ctx.shadowBlur = 12 * scale
        ctx.fill()
        ctx.stroke()
      } else if (hand.isVictory) {
        ctx.fillStyle = 'rgba(255, 232, 185, 0.92)'
        ctx.shadowBlur = 0
        ctx.fill()
      } else {
        ctx.fillStyle = isTip ? 'rgba(255, 255, 255, 0.92)' : 'rgba(255, 255, 255, 0.58)'
        ctx.shadowBlur = 0
        ctx.fill()
      }
    }
    ctx.restore()

    // 4. 命中 ✌ 时在手部轮廓正上方显示精巧「✌ 识别成功」悬浮标签
    if (hand.isVictory) {
      ctx.save()
      const label = '✌ 已识别'
      const fontSize = Math.round(13 * scale)
      ctx.font = `600 ${fontSize}px "Noto Sans SC", system-ui, sans-serif`
      const textW = ctx.measureText(label).width
      const padX = 10 * scale
      const pillW = textW + padX * 2
      const pillH = 26 * scale
      const pillX = Math.max(8, Math.min(width - pillW - 8, cx - pillW / 2))
      const pillY = Math.max(8, minY - expandPx - pillH - 8 * scale)
      const r = pillH / 2

      ctx.beginPath()
      ctx.moveTo(pillX + r, pillY)
      ctx.arcTo(pillX + pillW, pillY, pillX + pillW, pillY + pillH, r)
      ctx.arcTo(pillX + pillW, pillY + pillH, pillX, pillY + pillH, r)
      ctx.arcTo(pillX, pillY + pillH, pillX, pillY, r)
      ctx.arcTo(pillX, pillY, pillX + pillW, pillY, r)
      ctx.closePath()

      ctx.fillStyle = 'rgba(25, 24, 22, 0.78)'
      ctx.fill()
      ctx.strokeStyle = 'rgba(245, 200, 122, 0.9)'
      ctx.lineWidth = 1.4 * scale
      ctx.stroke()

      ctx.fillStyle = '#ffe5b0'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(label, pillX + pillW / 2, pillY + pillH / 2 + 0.5)
      ctx.restore()
    }
  }
}
