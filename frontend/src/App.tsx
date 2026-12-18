import { useCallback, useEffect, useRef, useState } from 'react'
import {
  API_BASE,
  FILTER_OPTIONS,
  MASK_SHORT_LABELS,
  WARDROBE_SYNC_CHANNEL,
  formatPrice,
  getTagTone,
  mapApiGarment,
  type ApiGarment,
  type Garment,
  type GarmentFilter,
} from './garmentTypes'
import {
  applyCameraHardwareTuning,
  captureBurstDenoisedDataUrl,
  captureSingleFrameDataUrl,
  drawRotatedMirror,
  type CameraRotation,
} from './cameraEnhance'
import {
  HandContourSmoother,
  detectHandsOnCanvas,
  drawHandContours,
  getHandLandmarker,
} from './gestureCapture'
import { LiveMirrorDenoiser } from './liveDenoiser'
import './App.css'

type Stage = 'live' | 'captured' | 'select' | 'generating' | 'result'
type CameraState = 'loading' | 'live' | 'error'
type CaptureMode = 'gesture' | 'countdown'
type GestureStatus = 'loading' | 'ready' | 'holding' | 'error'
type TryOnEngine = 'dashscope' | 'dashscope_pro' | 'catvton'

interface CameraDevice {
  deviceId: string
  label: string
}

const ROTATION_OPTIONS: CameraRotation[] = [0, 90, 180, 270]
const ROTATION_STORAGE_KEY = 'mirrorfit.cameraRotation'
const ENGINE_STORAGE_KEY = 'mirrorfit.tryonEngine'
const ENHANCE_STORAGE_KEY = 'mirrorfit.cameraEnhance'

function loadSavedEnhance(): boolean {
  try {
    const raw = window.localStorage.getItem(ENHANCE_STORAGE_KEY)
    if (raw === '0' || raw === 'false') return false
    if (raw === '1' || raw === 'true') return true
  } catch {
    // 忽略存储读取异常
  }
  return true
}

function loadSavedRotation(): CameraRotation {
  try {
    const raw = window.localStorage.getItem(ROTATION_STORAGE_KEY)
    const num = Number(raw)
    if (num === 0 || num === 90 || num === 180 || num === 270) {
      return num
    }
  } catch {
    // 忽略存储读取异常
  }
  return 0
}

function loadSavedEngine(): TryOnEngine | null {
  try {
    const raw = window.localStorage.getItem(ENGINE_STORAGE_KEY)
    if (raw === 'dashscope' || raw === 'dashscope_pro' || raw === 'catvton') {
      return raw
    }
  } catch {
    // 忽略存储读取异常
  }
  return null
}

const ENGINE_OPTIONS: { value: TryOnEngine; label: string; desc: string }[] = [
  {
    value: 'dashscope',
    label: '高清云端 · 百炼 3.0',
    desc: 'qwen-image-3.0 · 速度与色彩细节均衡（推荐）',
  },
  {
    value: 'dashscope_pro',
    label: '超清云端 · 百炼 3.0 Pro',
    desc: 'qwen-image-3.0-pro · 面料纹理与光影还原更细腻',
  },
  {
    value: 'catvton',
    label: '本地离线 · CatVTON',
    desc: '本机 GPU 推理 · 零云端费用',
  },
]

const GENERATING_TIPS = [
  '正在为你智能量身剪裁…',
  '正在自然融合面料质感与光影…',
  '即将呈现你的专属试穿造型…',
]

const TRYON_TIMEOUT_MS = 150_000
const SYNC_POLL_MS = 5000
const STAFF_SETTINGS_PIN = '1'
const GESTURE_HOLD_MS = 800
const GESTURE_MISS_GRACE_MS = 180
const GESTURE_DETECT_INTERVAL_MS = 65
const GESTURE_RING_CIRCUMFERENCE = 2 * Math.PI * 30

function dataUrlToBlob(dataUrl: string): Blob {
  const [header, data] = dataUrl.split(',')
  const mime = header.match(/:(.*?);/)?.[1] ?? 'image/jpeg'
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new Blob([bytes], { type: mime })
}

async function urlToBlob(url: string): Promise<Blob> {
  const res = await fetch(url)
  if (!res.ok) throw new Error('无法加载服装图片')
  return res.blob()
}

function cameraErrorMessage(err: unknown): string {
  if (err instanceof DOMException) {
    switch (err.name) {
      case 'NotAllowedError':
        return '请在浏览器中允许使用摄像头，以便开启魔镜预览。'
      case 'NotFoundError':
        return '未检测到摄像头设备，请检查连接后重试。'
      case 'NotReadableError':
        return '摄像头正被其他程序占用，请关闭后重试。'
      default:
        return `摄像头暂时无法启动：${err.message}`
    }
  }
  return '摄像头暂时无法启动，请稍后重试。'
}

/* —— 精致线性 SVG 图标 —— */
function IconCamera() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
      <circle cx="12" cy="13" r="4" />
    </svg>
  )
}

function IconVictory() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9.5 11.5L7.6 4.4a1.4 1.4 0 0 1 2.7-.7l1.9 6.5" />
      <path d="M12.2 10.2l1.8-6.5a1.4 1.4 0 0 1 2.7.7l-1.9 7.1" />
      <path d="M14.8 11.5c1.1 0 2 .9 2 2v1.2c0 3.5-2.3 6.3-5.8 6.3-2.9 0-5.2-1.8-5.8-4.7l-.5-2.7a1.5 1.5 0 0 1 2.8-.9l.9 1.7" />
      <path d="M14.5 13.8h-2.3" />
    </svg>
  )
}

function IconTimer() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="13" r="8" />
      <path d="M12 9v4l2.5 1.5" />
      <path d="M9 2h6" />
    </svg>
  )
}

function IconSparkles() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3l1.9 5.3L19 10l-5.1 1.7L12 17l-1.9-5.3L5 10l5.1-1.7L12 3z" />
      <path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16z" />
    </svg>
  )
}

function IconSettings() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  )
}

function IconCheck() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  )
}

function IconCompare() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <line x1="12" y1="4" x2="12" y2="20" />
    </svg>
  )
}

function IconDownload() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  )
}

function IconRefresh() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="23 4 23 10 17 10" />
      <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
    </svg>
  )
}

function IconHanger() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 7a2 2 0 1 0-2-2" />
      <path d="M12 7v2l8.5 5.4a1.5 1.5 0 0 1-.8 2.8H4.3a1.5 1.5 0 0 1-.8-2.8L12 9z" />
    </svg>
  )
}

function IconArrowRight() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="5" y1="12" x2="19" y2="12" />
      <polyline points="12 5 19 12 12 19" />
    </svg>
  )
}

function IconDocument() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="16" y1="13" x2="8" y2="13" />
      <line x1="16" y1="17" x2="8" y2="17" />
      <line x1="10" y1="9" x2="8" y2="9" />
    </svg>
  )
}

function IconClose() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  )
}

function App() {
  const stageRef = useRef<HTMLElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const previewCanvasRef = useRef<HTMLCanvasElement>(null)
  const gestureOverlayRef = useRef<HTMLCanvasElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const wardrobeVersionRef = useRef<number | null>(null)

  const [stage, setStage] = useState<Stage>('live')
  const [cameraState, setCameraState] = useState<CameraState>('loading')
  const [cameras, setCameras] = useState<CameraDevice[]>([])
  const [activeDeviceId, setActiveDeviceId] = useState('')
  const [cameraError, setCameraError] = useState('')
  const [rotation, setRotation] = useState<CameraRotation>(loadSavedRotation)
  const [enhanceEnabled, setEnhanceEnabled] = useState<boolean>(loadSavedEnhance)
  const [capturing, setCapturing] = useState(false)
  const [enhancingPhoto, setEnhancingPhoto] = useState(false)
  const [captureMode, setCaptureMode] = useState<CaptureMode>('gesture')
  const [gestureStatus, setGestureStatus] = useState<GestureStatus>('loading')
  const [gestureError, setGestureError] = useState('')
  const [gestureProgress, setGestureProgress] = useState(0)
  const [gestureHandCount, setGestureHandCount] = useState(0)
  const [gestureRetrySeq, setGestureRetrySeq] = useState(0)
  const [videoSize, setVideoSize] = useState({ width: 1920, height: 1080 })
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 })
  const capturingRef = useRef(false)
  const captureSeqRef = useRef(0)
  const enhanceAbortRef = useRef<AbortController | null>(null)
  const rotationRef = useRef<CameraRotation>(rotation)
  const enhanceEnabledRef = useRef<boolean>(enhanceEnabled)

  const [countdown, setCountdown] = useState<number | null>(null)
  const [shutterFlash, setShutterFlash] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [agreementOpen, setAgreementOpen] = useState(false)
  const [settingsAuthOpen, setSettingsAuthOpen] = useState(false)
  const [settingsPinInput, setSettingsPinInput] = useState('')
  const [settingsPinError, setSettingsPinError] = useState('')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [tipIndex, setTipIndex] = useState(0)

  const [photo, setPhoto] = useState<string | null>(null)
  const [garments, setGarments] = useState<Garment[]>([])
  const [garmentFilter, setGarmentFilter] = useState<GarmentFilter>('all')
  const [selectedGarmentId, setSelectedGarmentId] = useState<string | null>(null)
  const [selectedEngine, setSelectedEngine] = useState<TryOnEngine>(
    () => loadSavedEngine() ?? 'catvton',
  )
  const [dashscopeAvailable, setDashscopeAvailable] = useState(false)
  const [dashscopeProAvailable, setDashscopeProAvailable] = useState(false)
  const [resultImage, setResultImage] = useState<string | null>(null)
  const [compareOriginal, setCompareOriginal] = useState(false)
  const [tryOnError, setTryOnError] = useState('')
  const engineInitializedRef = useRef(false)

  const syncGarments = useCallback(async (force = false) => {
    try {
      const res = await fetch(`${API_BASE}/garments`, { cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as { items?: ApiGarment[]; version?: number }
      if (!force && typeof data.version === 'number' && data.version === wardrobeVersionRef.current) {
        return
      }
      if (typeof data.version === 'number') {
        wardrobeVersionRef.current = data.version
      }
      const nextItems = (data.items ?? []).map(mapApiGarment)
      setGarments(nextItems)
      setSelectedGarmentId((curr) =>
        curr && !nextItems.some((item) => item.id === curr) ? null : curr,
      )
    } catch {
      // 后端尚未启动时忽略
    }
  }, [])

  const applyHealth = useCallback(
    (data: {
      default_engine?: TryOnEngine
      engines?: {
        dashscope?: { available?: boolean }
        dashscope_pro?: { available?: boolean }
      }
    }) => {
      const dsReady = Boolean(data.engines?.dashscope?.available)
      const dsProReady = Boolean(
        data.engines?.dashscope_pro?.available ?? data.engines?.dashscope?.available,
      )
      setDashscopeAvailable(dsReady)
      setDashscopeProAvailable(dsProReady)
      if (!engineInitializedRef.current) {
        engineInitializedRef.current = true
        const saved = loadSavedEngine()
        if (saved === 'dashscope_pro' && dsProReady) {
          setSelectedEngine('dashscope_pro')
        } else if (saved === 'dashscope' && dsReady) {
          setSelectedEngine('dashscope')
        } else if (saved === 'catvton') {
          setSelectedEngine('catvton')
        } else if (data.default_engine === 'dashscope_pro' && dsProReady) {
          setSelectedEngine('dashscope_pro')
        } else if (data.default_engine === 'dashscope' && dsReady) {
          setSelectedEngine('dashscope')
        } else {
          setSelectedEngine('catvton')
        }
      }
    },
    [],
  )

  const handleEngineChange = (next: TryOnEngine) => {
    setSelectedEngine(next)
    try {
      window.localStorage.setItem(ENGINE_STORAGE_KEY, next)
    } catch {
      // 忽略存储写入异常
    }
  }

  const refreshHealth = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/health`)
      if (!res.ok) return
      const data = (await res.json()) as {
        default_engine?: TryOnEngine
        engines?: {
          dashscope?: { available?: boolean }
          dashscope_pro?: { available?: boolean }
        }
      }
      applyHealth(data)
    } catch {
      // 后端尚未启动时忽略
    }
  }, [applyHealth])

  // 初始化 + 实时自动同步商户端商品更新（跨标签页 BroadcastChannel + 窗口聚焦 + 定时轮询）
  useEffect(() => {
    let cancelled = false
    fetch(`${API_BASE}/health`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data) {
          applyHealth(
            data as {
              default_engine?: TryOnEngine
              engines?: {
                dashscope?: { available?: boolean }
                dashscope_pro?: { available?: boolean }
              }
            },
          )
        }
      })
      .catch(() => {})

    fetch(`${API_BASE}/garments`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { items?: ApiGarment[]; version?: number } | null) => {
        if (!cancelled && data) {
          if (typeof data.version === 'number') {
            wardrobeVersionRef.current = data.version
          }
          setGarments((data.items ?? []).map(mapApiGarment))
        }
      })
      .catch(() => {})

    let channel: BroadcastChannel | null = null
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel(WARDROBE_SYNC_CHANNEL)
        channel.onmessage = () => {
          void syncGarments(true)
        }
      } catch {
        channel = null
      }
    }

    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void syncGarments(false)
      }
    }
    window.addEventListener('focus', onFocusOrVisible)
    document.addEventListener('visibilitychange', onFocusOrVisible)

    const pollTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void syncGarments(false)
      }
    }, SYNC_POLL_MS)

    return () => {
      cancelled = true
      channel?.close()
      window.removeEventListener('focus', onFocusOrVisible)
      document.removeEventListener('visibilitychange', onFocusOrVisible)
      window.clearInterval(pollTimer)
    }
  }, [applyHealth, syncGarments])

  const attachStream = useCallback((node: HTMLVideoElement | null) => {
    videoRef.current = node
    if (node && streamRef.current) {
      node.srcObject = streamRef.current
      void node.play().catch(() => {})
    }
  }, [])

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
  }, [])

  const startCamera = useCallback(
    async (deviceId?: string) => {
      stopStream()
      setCameraState('loading')
      setCameraError('')
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            frameRate: { ideal: 30 },
          },
          audio: false,
        })
        streamRef.current = stream
        void applyCameraHardwareTuning(stream)
        setCameraState('live')
      } catch (err) {
        setCameraState('error')
        setCameraError(cameraErrorMessage(err))
      }
    },
    [stopStream],
  )

  useEffect(() => {
    let cancelled = false

    async function init() {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            frameRate: { ideal: 30 },
          },
          audio: false,
        })
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        streamRef.current = stream
        void applyCameraHardwareTuning(stream)
        setCameraState('live')

        const devices = await navigator.mediaDevices.enumerateDevices()
        const videoDevices = devices
          .filter((d) => d.kind === 'videoinput')
          .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `摄像头 ${i + 1}` }))
        setCameras(videoDevices)

        const track = stream.getVideoTracks()[0]
        if (track) {
          setActiveDeviceId(track.getSettings().deviceId ?? videoDevices[0]?.deviceId ?? '')
        }
      } catch (err) {
        if (!cancelled) {
          setCameraState('error')
          setCameraError(cameraErrorMessage(err))
        }
      }
    }

    init()
    return () => {
      cancelled = true
      abortRef.current?.abort()
      enhanceAbortRef.current?.abort()
      stopStream()
    }
  }, [stopStream])

  useEffect(() => {
    const node = stageRef.current
    if (!node) return
    const updateSize = () => {
      const style = window.getComputedStyle(node)
      const padX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
      const padY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
      setStageSize({
        width: Math.max(0, node.clientWidth - padX),
        height: Math.max(0, node.clientHeight - padY),
      })
    }
    updateSize()
    const observer = new ResizeObserver(updateSize)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const handleRotationChange = (next: CameraRotation) => {
    rotationRef.current = next
    setRotation(next)
    try {
      window.localStorage.setItem(ROTATION_STORAGE_KEY, String(next))
    } catch {
      // 忽略存储写入异常
    }
  }

  const handleToggleEnhance = () => {
    setEnhanceEnabled((prev) => {
      const next = !prev
      enhanceEnabledRef.current = next
      try {
        window.localStorage.setItem(ENHANCE_STORAGE_KEY, next ? '1' : '0')
      } catch {
        // 忽略存储写入异常
      }
      return next
    })
  }

  useEffect(() => {
    if (stage !== 'live' || cameraState !== 'live') return
    let rafId = 0
    let denoiser: LiveMirrorDenoiser | null = null
    let webglTried = false

    const renderFrame = () => {
      const video = videoRef.current
      const canvas = previewCanvasRef.current
      if (video && canvas && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        const vw = video.videoWidth
        const vh = video.videoHeight
        setVideoSize((prev) => (prev.width === vw && prev.height === vh ? prev : { width: vw, height: vh }))

        const currRotation = rotationRef.current
        const currEnhance = enhanceEnabledRef.current
        const vertical = currRotation === 90 || currRotation === 270
        const targetW = vertical ? vh : vw
        const targetH = vertical ? vw : vh
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW
          canvas.height = targetH
        }

        if (!webglTried) {
          webglTried = true
          denoiser = LiveMirrorDenoiser.create(canvas)
        }

        if (denoiser) {
          denoiser.render(video, targetW, targetH, currRotation, currEnhance)
        } else {
          const ctx = canvas.getContext('2d')
          if (ctx) {
            drawRotatedMirror(ctx, video, targetW, targetH, currRotation)
          }
        }
      }
      rafId = window.requestAnimationFrame(renderFrame)
    }

    rafId = window.requestAnimationFrame(renderFrame)
    return () => {
      window.cancelAnimationFrame(rafId)
      denoiser?.dispose()
      denoiser = null
    }
  }, [stage, cameraState])

  const captureFrame = useCallback(() => {
    const video = videoRef.current
    if (!video || !video.videoWidth || !video.videoHeight || capturingRef.current) return

    capturingRef.current = true
    setCapturing(true)
    const seq = ++captureSeqRef.current
    enhanceAbortRef.current?.abort()

    const finishCapture = async () => {
      try {
        let capturedUrl: string | null = null
        if (enhanceEnabled) {
          const burst = await captureBurstDenoisedDataUrl(video, rotation)
          capturedUrl = burst?.dataUrl ?? null
        } else {
          capturedUrl = captureSingleFrameDataUrl(video, rotation)
        }
        if (!capturedUrl || seq !== captureSeqRef.current) return

        setShutterFlash(true)
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, 160)
        })
        if (seq !== captureSeqRef.current) {
          setShutterFlash(false)
          return
        }

        setShutterFlash(false)
        setPhoto(capturedUrl)
        setStage('captured')

        if (!enhanceEnabled) return

        // 拍照后无缝调用后端 OpenCV 计算摄影精修（耗时约 50~100ms，失败时静默保留多帧降噪原图）
        const controller = new AbortController()
        enhanceAbortRef.current = controller
        const timeoutId = window.setTimeout(() => controller.abort(), 8000)
        setEnhancingPhoto(true)
        try {
          const form = new FormData()
          form.append('image', dataUrlToBlob(capturedUrl), 'capture.jpg')
          const res = await fetch(`${API_BASE}/enhance`, {
            method: 'POST',
            body: form,
            signal: controller.signal,
          })
          if (res.ok && seq === captureSeqRef.current) {
            const data = (await res.json()) as { enhanced_image?: string }
            if (data.enhanced_image && seq === captureSeqRef.current) {
              setPhoto(data.enhanced_image)
            }
          }
        } catch {
          // 后端未开启或超时则静默保留前端多帧降噪版本，绝不阻断顾客流程
        } finally {
          window.clearTimeout(timeoutId)
          if (enhanceAbortRef.current === controller) {
            enhanceAbortRef.current = null
          }
          if (seq === captureSeqRef.current) {
            setEnhancingPhoto(false)
          }
        }
      } finally {
        capturingRef.current = false
        setCapturing(false)
      }
    }

    void finishCapture()
  }, [rotation, enhanceEnabled])

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onFsChange)
    return () => document.removeEventListener('fullscreenchange', onFsChange)
  }, [])

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {})
    } else {
      void document.documentElement.requestFullscreen().catch(() => {})
    }
  }

  useEffect(() => {
    if (countdown === null) return
    const timer = window.setTimeout(() => {
      if (countdown <= 1) {
        setCountdown(null)
        setCaptureMode('gesture')
        captureFrame()
      } else {
        setCountdown(countdown - 1)
      }
    }, 1000)
    return () => window.clearTimeout(timer)
  }, [countdown, captureFrame])

  const anyModalOpen = agreementOpen || settingsAuthOpen || settingsOpen

  useEffect(() => {
    if (captureMode !== 'gesture' || stage !== 'live' || cameraState !== 'live' || anyModalOpen) {
      return
    }

    let cancelled = false
    let rafId = 0
    let lastDetectAt = 0
    let holdStartAt: number | null = null
    let lastMissAt: number | null = null
    let triggered = false
    const smoother = new HandContourSmoother()
    const sampleCanvas = document.createElement('canvas')
    const sampleCtx = sampleCanvas.getContext('2d')

    const clearOverlay = () => {
      const overlay = gestureOverlayRef.current
      if (!overlay) return
      const ctx = overlay.getContext('2d')
      if (ctx) {
        ctx.clearRect(0, 0, overlay.width, overlay.height)
      }
    }

    getHandLandmarker()
      .then((landmarker) => {
        if (cancelled) return
        setGestureStatus('ready')
        setGestureError('')
        setGestureProgress(0)
        setGestureHandCount(0)

        const tick = (now: number) => {
          if (cancelled || triggered) return
          rafId = window.requestAnimationFrame(tick)

          if (now - lastDetectAt < GESTURE_DETECT_INTERVAL_MS) return
          const video = videoRef.current
          const overlay = gestureOverlayRef.current
          if (
            !video ||
            !overlay ||
            !sampleCtx ||
            video.readyState < 2 ||
            !video.videoWidth ||
            !video.videoHeight ||
            capturingRef.current
          ) {
            return
          }
          lastDetectAt = now

          const currRot = rotationRef.current
          const vertical = currRot === 90 || currRot === 270
          const srcW = vertical ? video.videoHeight : video.videoWidth
          const srcH = vertical ? video.videoWidth : video.videoHeight

          // 缩放到轻量小画布供手部检测（~360px 长边），不拖慢 60fps 实时镜面降噪
          const maxSide = 360
          const scale = maxSide / Math.max(srcW, srcH)
          const sw = Math.max(64, Math.round(srcW * scale))
          const sh = Math.max(64, Math.round(srcH * scale))
          if (sampleCanvas.width !== sw || sampleCanvas.height !== sh) {
            sampleCanvas.width = sw
            sampleCanvas.height = sh
          }
          drawRotatedMirror(sampleCtx, video, sw, sh, currRot)

          // 同步叠层 Canvas 分辨率并实时绘制柔光手部轮廓
          const dpr = Math.min(window.devicePixelRatio || 1, 2)
          const ow = Math.max(1, Math.round(overlay.clientWidth * dpr))
          const oh = Math.max(1, Math.round(overlay.clientHeight * dpr))
          if (overlay.width !== ow || overlay.height !== oh) {
            overlay.width = ow
            overlay.height = oh
          }
          const octx = overlay.getContext('2d')

          let smoothedHands: ReturnType<HandContourSmoother['smooth']> = []
          try {
            const rawHands = detectHandsOnCanvas(landmarker, sampleCanvas)
            smoothedHands = smoother.smooth(rawHands)
          } catch {
            return
          }

          if (octx) {
            drawHandContours(octx, ow, oh, smoothedHands)
          }
          setGestureHandCount(smoothedHands.length)

          const hasVictory = smoothedHands.some((h) => h.isVictory)
          if (hasVictory) {
            lastMissAt = null
            if (holdStartAt === null) {
              holdStartAt = now
            }
            const progress = Math.min(1, (now - holdStartAt) / GESTURE_HOLD_MS)
            setGestureStatus('holding')
            setGestureProgress(progress)

            if (progress >= 1) {
              triggered = true
              clearOverlay()
              setGestureStatus('ready')
              setGestureProgress(0)
              setGestureHandCount(0)
              captureFrame()
            }
          } else if (holdStartAt !== null) {
            if (lastMissAt === null) {
              lastMissAt = now
            } else if (now - lastMissAt > GESTURE_MISS_GRACE_MS) {
              holdStartAt = null
              lastMissAt = null
              setGestureStatus('ready')
              setGestureProgress(0)
            }
          }
        }

        rafId = window.requestAnimationFrame(tick)
      })
      .catch((err) => {
        if (cancelled) return
        setGestureStatus('error')
        setGestureError(
          err instanceof Error ? `手势识别初始化失败：${err.message}` : '手势识别初始化失败，请重试。',
        )
      })

    return () => {
      cancelled = true
      window.cancelAnimationFrame(rafId)
      smoother.reset()
      clearOverlay()
    }
  }, [captureMode, stage, cameraState, anyModalOpen, gestureRetrySeq, captureFrame])

  useEffect(() => {
    if (stage !== 'generating') return
    const timer = window.setInterval(() => {
      setTipIndex((prev) => (prev + 1) % GENERATING_TIPS.length)
    }, 3500)
    return () => window.clearInterval(timer)
  }, [stage])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) {
        if (e.key === 'Escape') {
          setAgreementOpen(false)
          setSettingsAuthOpen(false)
          setSettingsOpen(false)
        }
        return
      }
      if (e.key === 'Escape') {
        setAgreementOpen(false)
        setSettingsAuthOpen(false)
        setSettingsOpen(false)
        setCountdown(null)
        setCaptureMode('gesture')
        setGestureProgress(0)
      } else if (
        e.code === 'Space' &&
        stage === 'live' &&
        cameraState === 'live' &&
        countdown === null &&
        !agreementOpen &&
        !settingsAuthOpen &&
        !settingsOpen
      ) {
        e.preventDefault()
        captureFrame()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [stage, cameraState, countdown, agreementOpen, settingsAuthOpen, settingsOpen, captureFrame])

  const handleOpenSettingsAuth = () => {
    setSettingsPinInput('')
    setSettingsPinError('')
    setSettingsAuthOpen(true)
  }

  const handleVerifySettingsPin = () => {
    if (settingsPinInput === STAFF_SETTINGS_PIN) {
      setSettingsAuthOpen(false)
      setSettingsPinInput('')
      setSettingsPinError('')
      void refreshHealth()
      setSettingsOpen(true)
    } else {
      setSettingsPinError('密码不正确，请重新输入')
      setSettingsPinInput('')
    }
  }

  const handleNumpadDigit = (digit: string) => {
    if (settingsPinError) setSettingsPinError('')
    setSettingsPinInput((prev) => (prev.length >= 8 ? prev : prev + digit))
  }

  const handleNumpadBackspace = () => {
    if (settingsPinError) setSettingsPinError('')
    setSettingsPinInput((prev) => prev.slice(0, -1))
  }

  const handleNumpadClear = () => {
    setSettingsPinError('')
    setSettingsPinInput('')
  }

  const handleSwitch = (deviceId: string) => {
    setCountdown(null)
    setCaptureMode('gesture')
    setGestureProgress(0)
    setGestureHandCount(0)
    setActiveDeviceId(deviceId)
    void startCamera(deviceId)
  }

  const handleSwitchToGesture = () => {
    setCountdown(null)
    setCaptureMode('gesture')
    setGestureProgress(0)
    setGestureHandCount(0)
    if (gestureStatus === 'error') {
      setGestureError('')
      setGestureStatus('loading')
      setGestureRetrySeq((n) => n + 1)
    }
  }

  const handleCountdownCapture = () => {
    setCaptureMode('countdown')
    setGestureProgress(0)
    setGestureHandCount(0)
    setCountdown(3)
  }

  const handleRetake = () => {
    captureSeqRef.current++
    enhanceAbortRef.current?.abort()
    setEnhancingPhoto(false)
    setCountdown(null)
    setCaptureMode('gesture')
    setGestureProgress(0)
    setGestureHandCount(0)
    setPhoto(null)
    setStage('live')
  }

  const handleSelectGarment = () => {
    void refreshHealth()
    void syncGarments(false)
    setStage('select')
  }

  const visibleGarments = garments.filter((g) => {
    if (garmentFilter === 'all') return true
    return g.maskType === garmentFilter
  })

  const handleTryOn = async () => {
    if (!selectedGarmentId || !photo) return
    const garment = garments.find((g) => g.id === selectedGarmentId)
    if (!garment) return

    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const timeoutId = window.setTimeout(() => controller.abort('timeout'), TRYON_TIMEOUT_MS)

    setTryOnError('')
    setCompareOriginal(false)
    setTipIndex(0)
    setStage('generating')

    try {
      const personBlob = dataUrlToBlob(photo)
      const garmentBlob = garment.image.startsWith('data:')
        ? dataUrlToBlob(garment.image)
        : await urlToBlob(garment.image)

      const garmentName = garment.image.startsWith('data:')
        ? 'garment'
        : garment.image.split('/').pop() ?? 'garment'

      const form = new FormData()
      form.append('person_image', personBlob, 'person.jpg')
      form.append('garment_image', garmentBlob, garmentName)
      form.append('mask_type', garment.maskType)
      form.append('engine', selectedEngine)

      const res = await fetch(`${API_BASE}/tryon`, {
        method: 'POST',
        body: form,
        signal: controller.signal,
      })
      if (!res.ok) {
        let detail = `服务暂时繁忙（${res.status}）`
        try {
          const errJson = (await res.json()) as { detail?: string }
          if (errJson.detail) detail = errJson.detail
        } catch {
          // 忽略非 JSON 错误体
        }
        throw new Error(detail)
      }
      const data = await res.json()
      setResultImage(data.result_image ?? null)
      setStage('result')
    } catch (err) {
      if (controller.signal.aborted) {
        setTryOnError(
          controller.signal.reason === 'timeout'
            ? '试穿生成超时，请稍后再试。'
            : '已取消本次试穿。',
        )
      } else {
        setTryOnError(
          err instanceof Error
            ? `试穿暂未成功：${err.message}`
            : '试穿暂未成功，请稍后重试。',
        )
      }
      setStage('select')
    } finally {
      window.clearTimeout(timeoutId)
      if (abortRef.current === controller) {
        abortRef.current = null
      }
    }
  }

  const handleCancelGenerate = () => {
    abortRef.current?.abort('user')
  }

  const handleDownloadResult = () => {
    if (!resultImage) return
    const link = document.createElement('a')
    link.href = resultImage
    link.download = `mirrorfit-${Date.now()}.png`
    link.click()
  }

  const handleChangeGarment = () => {
    void syncGarments(false)
    setStage('select')
  }

  const handleRestart = () => {
    captureSeqRef.current++
    enhanceAbortRef.current?.abort()
    setEnhancingPhoto(false)
    setCaptureMode('gesture')
    setGestureProgress(0)
    setGestureHandCount(0)
    abortRef.current?.abort('user')
    setCountdown(null)
    setPhoto(null)
    setSelectedGarmentId(null)
    setResultImage(null)
    setCompareOriginal(false)
    setStage('live')
  }

  const selectedGarment = garments.find((g) => g.id === selectedGarmentId) ?? null

  const isVertical = rotation === 90 || rotation === 270
  const uprightW = isVertical ? videoSize.height : videoSize.width
  const uprightH = isVertical ? videoSize.width : videoSize.height
  const previewScale =
    stageSize.width > 0 && stageSize.height > 0 && uprightW > 0 && uprightH > 0
      ? Math.min(stageSize.width / uprightW, stageSize.height / uprightH)
      : 0
  const boxW = previewScale > 0 ? Math.floor(uprightW * previewScale) : 0
  const boxH = previewScale > 0 ? Math.floor(uprightH * previewScale) : 0
  const targetRatio = 3 / 4
  const showCropGuide = boxW > 0 && boxH > 0 && boxW / boxH > targetRatio + 0.02
  const guideW = showCropGuide ? Math.floor(boxH * targetRatio) : 0
  const guideH = showCropGuide ? boxH : 0

  const activeStep = stage === 'live' || stage === 'captured' ? 1 : stage === 'select' ? 2 : 3

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand-block">
          <h1 className="brand">MIRRORFIT</h1>
          <span className="brand-sub">智能试衣镜</span>
        </div>

        <ol className="stepper" aria-label="试衣步骤">
          <li className={activeStep === 1 ? 'current' : activeStep > 1 ? 'done' : ''}>
            <span className="step-dot">{activeStep > 1 ? <IconCheck /> : '1'}</span>
            <em>镜前拍照</em>
          </li>
          <li className={activeStep === 2 ? 'current' : activeStep > 2 ? 'done' : ''}>
            <span className="step-dot">{activeStep > 2 ? <IconCheck /> : '2'}</span>
            <em>挑选款式</em>
          </li>
          <li className={activeStep === 3 ? 'current' : ''}>
            <span className="step-dot">3</span>
            <em>试穿效果</em>
          </li>
        </ol>

        <div className="topbar-actions">
          <button
            type="button"
            className="agreement-trigger"
            onClick={() => setAgreementOpen(true)}
            title="查看用户协议与隐私告知"
          >
            <IconDocument />
            <span>用户协议</span>
          </button>
          <button
            type="button"
            className="icon-btn settings-trigger"
            onClick={handleOpenSettingsAuth}
            title="门店设置"
            aria-label="打开门店设置"
          >
            <IconSettings />
          </button>
        </div>
      </header>

      <main className="stage" ref={stageRef}>
        {stage === 'live' && (
          <>
            {cameraState === 'loading' && (
              <div className="state-card">
                <div className="luxury-loader" />
                <p className="state-title">正在唤醒智能魔镜…</p>
              </div>
            )}
            {cameraState === 'error' && (
              <div className="state-card error">
                <p className="state-title">{cameraError}</p>
                <button type="button" className="btn btn-primary" onClick={() => startCamera(activeDeviceId)}>
                  重新连接
                </button>
              </div>
            )}
            {cameraState === 'live' && (
              <>
                <video
                  ref={attachStream}
                  className="hidden-video"
                  autoPlay
                  playsInline
                  muted
                  onLoadedMetadata={(e) => {
                    const v = e.currentTarget
                    if (v.videoWidth && v.videoHeight) {
                      setVideoSize({ width: v.videoWidth, height: v.videoHeight })
                    }
                  }}
                />
                <div
                  className="mirror-frame"
                  style={boxW > 0 && boxH > 0 ? { width: `${boxW}px`, height: `${boxH}px` } : undefined}
                >
                  <canvas
                    key="webgl-mirror-canvas"
                    ref={previewCanvasRef}
                    className="preview-canvas"
                  />
                  <canvas
                    ref={gestureOverlayRef}
                    className="gesture-overlay-canvas"
                    aria-hidden="true"
                  />
                  <div className="mirror-corners" aria-hidden="true">
                    <span className="corner tl" />
                    <span className="corner tr" />
                    <span className="corner bl" />
                    <span className="corner br" />
                  </div>
                  <div className="mirror-floating-tip">
                    {captureMode === 'countdown' ? (
                      <>
                        <IconTimer />
                        <span>倒计时拍照中 · 请保持微笑站稳</span>
                      </>
                    ) : (
                      <>
                        <IconSparkles />
                        <span>手势拍照已开启 · 实时追踪手部轮廓</span>
                      </>
                    )}
                  </div>
                  {showCropGuide && guideW > 0 && guideH > 0 && (
                    <div
                      className="frame-guide"
                      aria-hidden="true"
                      style={{ width: `${guideW}px`, height: `${guideH}px` }}
                    >
                      <span className="guide-hint">建议站在框内</span>
                    </div>
                  )}
                  {captureMode === 'gesture' && !capturing && !anyModalOpen && (
                    <div
                      className={`gesture-center-guide${gestureStatus === 'holding' ? ' holding' : ''}`}
                      aria-live="polite"
                    >
                      {gestureStatus === 'loading' ? (
                        <>
                          <div className="luxury-loader gesture-loader" />
                          <strong className="gesture-guide-title">正在开启手势识别…</strong>
                          <p className="gesture-guide-desc">即将开始实时追踪手部轮廓</p>
                        </>
                      ) : gestureStatus === 'error' ? (
                        <>
                          <strong className="gesture-guide-title error">手势识别暂不可用</strong>
                          <p className="gesture-guide-desc">{gestureError}</p>
                        </>
                      ) : (
                        <>
                          <div className="gesture-ring-wrap">
                            <svg className="gesture-ring-svg" viewBox="0 0 72 72" aria-hidden="true">
                              <circle className="gesture-ring-track" cx="36" cy="36" r="30" />
                              <circle
                                className="gesture-ring-fill"
                                cx="36"
                                cy="36"
                                r="30"
                                strokeDasharray={GESTURE_RING_CIRCUMFERENCE}
                                strokeDashoffset={
                                  GESTURE_RING_CIRCUMFERENCE * (1 - gestureProgress)
                                }
                              />
                            </svg>
                            <span className="gesture-emoji" aria-hidden="true">
                              ✌
                            </span>
                          </div>
                          <strong className="gesture-guide-title">
                            {gestureStatus === 'holding'
                              ? '已识别 ✌ 手势，保持别动…'
                              : '单手或双手比出「✌」自动拍照'}
                          </strong>
                          <p className="gesture-guide-desc">
                            {gestureStatus === 'holding'
                              ? '蓄力完成后自动为您定格清晰造型'
                              : '面向镜头做出 耶 / 剪刀手，保持片刻即触发'}
                          </p>
                          <span className="gesture-guide-pill">
                            {gestureStatus === 'holding'
                              ? `正在蓄力 ${Math.round(gestureProgress * 100)}%`
                              : gestureHandCount > 0
                                ? `已捕捉 ${gestureHandCount} 只手部轮廓 · 请比出 ✌`
                                : '请将手抬入镜头画面内'}
                          </span>
                        </>
                      )}
                    </div>
                  )}
                  {countdown !== null && countdown > 0 && (
                    <div className="countdown-overlay" aria-live="assertive">
                      <div className="countdown-ring" key={countdown}>
                        <span>{countdown}</span>
                      </div>
                    </div>
                  )}
                  {shutterFlash && <div className="shutter-flash" aria-hidden="true" />}
                </div>
              </>
            )}
          </>
        )}

        {stage === 'captured' && photo && (
          <div className="captured-frame stage-enter" key="stage-captured">
            <img className="captured-img" src={photo} alt="已拍摄的照片" />
            <div className="mirror-floating-tip bottom">
              <span>
                {enhancingPhoto
                  ? '正在优化画面光影与清晰度…'
                  : '造型已定格，接下来挑选喜欢的款式吧'}
              </span>
            </div>
          </div>
        )}

        {stage === 'select' && photo && (
          <div className="select-layout stage-enter" key="stage-select">
            <section className="person-summary-card">
              <div className="person-thumb-box">
                <img src={photo} alt="你的照片" />
              </div>
              <div className="person-summary-info">
                <span className="eyebrow">MY LOOK</span>
                <h2 className="summary-title">挑选心仪款式</h2>
                <p className="summary-desc">
                  {selectedGarment
                    ? '已自动匹配试穿部位，点击下方按钮立即体验上身效果'
                    : garments.length > 0
                      ? '轻点下方任意商品卡片，系统将自动匹配上装、下装或全身/套装/连衣裙试穿'
                      : '门店正在上新中，请稍候片刻'}
                </p>
                {selectedGarment && (
                  <div className="selected-preview-pill" key={selectedGarment.id}>
                    <img src={selectedGarment.image} alt={selectedGarment.name} />
                    <div className="selected-preview-meta">
                      <strong title={selectedGarment.name}>{selectedGarment.name}</strong>
                      <span>
                        {MASK_SHORT_LABELS[selectedGarment.maskType]}
                        {(selectedGarment.salePrice ?? selectedGarment.originalPrice) !== null
                          ? ` · ${formatPrice(selectedGarment.salePrice ?? selectedGarment.originalPrice)}`
                          : ''}
                        {selectedGarment.discountLabel ? ` (${selectedGarment.discountLabel})` : ''}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </section>

            <section className="wardrobe-sheet">
              <div className="wardrobe-top">
                <div className="filter-bar" role="tablist" aria-label="款式筛选">
                  {FILTER_OPTIONS.map((opt) => (
                    <button
                      type="button"
                      key={opt.value}
                      className={`filter-tab${garmentFilter === opt.value ? ' active' : ''}`}
                      onClick={() => setGarmentFilter(opt.value)}
                    >
                      {opt.label}
                      {opt.value === 'all' ? ` (${garments.length})` : ''}
                    </button>
                  ))}
                </div>
              </div>

              {tryOnError && <div className="error-note">{tryOnError}</div>}

              {visibleGarments.length === 0 ? (
                <div className="empty-catalog-state">
                  <IconHanger />
                  <p>
                    {garments.length === 0
                      ? '门店正在上新中，敬请期待'
                      : '当前分类暂无款式，可切换其他分类浏览'}
                  </p>
                </div>
              ) : (
                <div className="garment-grid" key={garmentFilter}>
                  {visibleGarments.map((g) => {
                    const isSelected = g.id === selectedGarmentId
                    const displayPrice = g.salePrice ?? g.originalPrice
                    const hasStrike =
                      g.salePrice !== null &&
                      g.originalPrice !== null &&
                      g.originalPrice > g.salePrice
                    return (
                      <div
                        key={g.id}
                        className={`garment-card-wrap${isSelected ? ' selected' : ''}`}
                      >
                        <button
                          type="button"
                          className="garment-card-body"
                          onClick={() => setSelectedGarmentId(g.id)}
                        >
                          <div className="garment-img-stage">
                            <img src={g.image} alt={g.name} />
                            <span className="garment-badge">{MASK_SHORT_LABELS[g.maskType]}</span>
                            {isSelected ? (
                              <span className="selected-check" aria-label="已选中">
                                <IconCheck />
                              </span>
                            ) : (
                              g.discountLabel && (
                                <span className="promo-corner-badge">{g.discountLabel}</span>
                              )
                            )}
                          </div>

                          <div className="garment-meta-block">
                            <span className="garment-name" title={g.name}>
                              {g.name}
                            </span>

                            {g.tags.length > 0 && (
                              <div className="client-tag-row">
                                {g.tags.slice(0, 4).map((tag) => (
                                  <span
                                    key={tag}
                                    className={`client-tag tone-${getTagTone(tag)}`}
                                  >
                                    {tag}
                                  </span>
                                ))}
                              </div>
                            )}

                            {displayPrice !== null && (
                              <div className="client-price-row">
                                <strong className="client-sale-price">
                                  {formatPrice(displayPrice)}
                                </strong>
                                {hasStrike && (
                                  <del className="client-orig-price">
                                    {formatPrice(g.originalPrice)}
                                  </del>
                                )}
                                {g.discountLabel && isSelected && (
                                  <span className="client-inline-disc">{g.discountLabel}</span>
                                )}
                              </div>
                            )}

                            {g.discountPeriod && (
                              <span className="client-discount-period">
                                优惠期：{g.discountPeriod}
                              </span>
                            )}
                          </div>
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {stage === 'generating' && (
          <div className="generating-card stage-enter" key="stage-generating">
            <div className="generating-pair">
              {photo && (
                <div className="gen-thumb">
                  <img src={photo} alt="你的照片" />
                </div>
              )}
              <div className="gen-spark-badge">
                <IconSparkles />
              </div>
              {selectedGarment && (
                <div className="gen-thumb garment">
                  <img src={selectedGarment.image} alt={selectedGarment.name} />
                </div>
              )}
            </div>
            <div className="shimmer-track">
              <div className="shimmer-bar" />
            </div>
            <p className="generating-title tip-fade" key={tipIndex}>
              {GENERATING_TIPS[tipIndex]}
            </p>
            <p className="generating-sub">请稍候片刻，无需离开镜前</p>
          </div>
        )}

        {stage === 'result' && resultImage && (
          <div
            className={`result-stage stage-enter${compareOriginal ? ' comparing' : ''}`}
            key="stage-result"
          >
            <div className="result-main-col">
              <p className="ai-notice">AI生成效果仅供参考，实际穿着效果以实物为准</p>
              <div className="result-images">
                {photo && (
                  <div
                    className={`compare-slot${compareOriginal ? ' open' : ''}`}
                    aria-hidden={!compareOriginal}
                  >
                    <div className="result-wrap">
                      <img className="result-img" src={photo} alt="试穿前" />
                      <span className="compare-label">试穿前</span>
                    </div>
                  </div>
                )}
                <div className="after-slot">
                  <div className="result-wrap result-unveil">
                    <img className="result-img" src={resultImage} alt="试穿后" />
                    <span className="compare-label">{compareOriginal ? '试穿后' : '试穿效果'}</span>
                  </div>
                </div>
              </div>
              <p className="ai-notice subtle">内容由AI生成，请注意甄别</p>
            </div>
            {selectedGarment && (
              <div className="result-garment">
                <img src={selectedGarment.image} alt={selectedGarment.name} />
                <div className="result-garment-meta">
                  <small>当前试穿 · {MASK_SHORT_LABELS[selectedGarment.maskType]}</small>
                  <span title={selectedGarment.name}>{selectedGarment.name}</span>
                  {(selectedGarment.salePrice ?? selectedGarment.originalPrice) !== null && (
                    <div className="result-price-line">
                      <strong>
                        {formatPrice(selectedGarment.salePrice ?? selectedGarment.originalPrice)}
                      </strong>
                      {selectedGarment.salePrice !== null &&
                        selectedGarment.originalPrice !== null &&
                        selectedGarment.originalPrice > selectedGarment.salePrice && (
                          <del>{formatPrice(selectedGarment.originalPrice)}</del>
                        )}
                      {selectedGarment.discountLabel && (
                        <em>{selectedGarment.discountLabel}</em>
                      )}
                    </div>
                  )}
                  {selectedGarment.discountPeriod && (
                    <small className="result-period">优惠期：{selectedGarment.discountPeriod}</small>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </main>

      <footer className="controls">
        {stage === 'live' && cameraState === 'live' && (
          <>
            <button
              type="button"
              className={`btn ${captureMode === 'gesture' ? 'btn-active-toggle' : 'btn-secondary'}`}
              aria-pressed={captureMode === 'gesture'}
              disabled={capturing}
              onClick={handleSwitchToGesture}
            >
              <IconVictory />
              <span>
                {capturing
                  ? '正在抓拍…'
                  : captureMode === 'gesture'
                    ? gestureStatus === 'error'
                      ? '重试手势拍照'
                      : '手势拍照（当前）'
                    : '切回手势拍照'}
              </span>
            </button>
            <button
              type="button"
              className={`btn ${captureMode === 'countdown' ? 'btn-active-toggle' : 'btn-primary'}`}
              aria-pressed={captureMode === 'countdown'}
              disabled={capturing || captureMode === 'countdown'}
              onClick={handleCountdownCapture}
            >
              <IconTimer />
              <span>
                {captureMode === 'countdown'
                  ? countdown !== null
                    ? `倒计时拍照中（${countdown}s）`
                    : '正在抓拍…'
                  : '3 秒倒计时拍'}
              </span>
            </button>
          </>
        )}

        {stage === 'captured' && (
          <>
            <button type="button" className="btn btn-secondary" onClick={handleRetake}>
              <IconRefresh />
              <span>重新拍摄</span>
            </button>
            <button type="button" className="btn btn-primary" onClick={handleSelectGarment}>
              <span>去挑衣服</span>
              <IconArrowRight />
            </button>
          </>
        )}

        {stage === 'select' && (
          <>
            <button type="button" className="btn btn-secondary" onClick={handleRetake}>
              <IconRefresh />
              <span>重拍照片</span>
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!selectedGarmentId}
              onClick={handleTryOn}
            >
              <IconSparkles />
              <span>{selectedGarment ? `试穿「${selectedGarment.name}」` : '开始试穿'}</span>
            </button>
          </>
        )}

        {stage === 'generating' && (
          <button type="button" className="btn btn-secondary" onClick={handleCancelGenerate}>
            <IconClose />
            <span>取消本次试穿</span>
          </button>
        )}

        {stage === 'result' && (
          <>
            <button
              type="button"
              className={`btn btn-secondary${compareOriginal ? ' btn-active-toggle' : ''}`}
              onClick={() => setCompareOriginal((prev) => !prev)}
            >
              <IconCompare />
              <span>{compareOriginal ? '仅看效果' : '对比原图'}</span>
            </button>
            <button type="button" className="btn btn-secondary" onClick={handleDownloadResult}>
              <IconDownload />
              <span>保存照片</span>
            </button>
            <button type="button" className="btn btn-secondary" onClick={handleChangeGarment}>
              <IconHanger />
              <span>再换一件</span>
            </button>
            <button type="button" className="btn btn-primary" onClick={handleRestart}>
              <IconCamera />
              <span>重新拍照</span>
            </button>
          </>
        )}
      </footer>

      {/* —— 用户协议与隐私告知弹窗 —— */}
      {agreementOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="用户协议与隐私告知"
          onClick={(e) => {
            if (e.target === e.currentTarget) setAgreementOpen(false)
          }}
        >
          <div className="modal-card agreement-modal">
            <div className="modal-head">
              <div>
                <h3 className="modal-title">用户协议与隐私告知</h3>
                <p className="modal-subtitle">MirrorFit AI 智能试衣镜服务说明</p>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setAgreementOpen(false)}
                aria-label="关闭用户协议"
              >
                <IconClose />
              </button>
            </div>

            <div className="agreement-body">
              <section className="agreement-section">
                <h4>一、服务说明</h4>
                <p>
                  MirrorFit AI 智能试衣镜为线下门店提供的虚拟试衣互动体验服务。您可通过本设备拍摄当前形象，
                  并挑选门店展示服装进行 AI 换装合成，直观预览穿搭参考效果。
                </p>
              </section>

              <section className="agreement-section">
                <h4>二、AI 生成效果提示</h4>
                <p>
                  试穿效果由人工智能模型自动生成，受现场光线、站姿、拍摄角度及服装材质版型等因素影响，
                  AI 生成效果仅供参考，实际穿着效果、颜色、尺码与面料质感均以门店实物为准。
                  请理性甄别 AI 生成内容，切勿用于误导他人的不当用途。
                </p>
              </section>

              <section className="agreement-section">
                <h4>三、肖像与隐私保护</h4>
                <p>
                  1. 摄像头采集的画面仅用于本次镜面实时预览与虚拟试衣生成，不会建立人脸识别库，
                  不会对外公开展示，亦不会用于广告推送或任何与本次试穿无关的商业用途。
                </p>
                <p>
                  2. 您拍摄的原图与试穿效果图仅在当次会话中临时保留，点击「重新拍照」或刷新页面后即自动清除。
                </p>
                <p>
                  3. 若门店当前启用云端 AI 试衣引擎，图像仅通过加密通道传输至合规推理服务完成单次换装合成，不作其他留存用途。
                </p>
              </section>

              <section className="agreement-section">
                <h4>四、商品与促销信息说明</h4>
                <p>
                  页面展示的商品款式、推荐标签（如新品、热销、店长推荐等）、活动价格及优惠周期由所在门店维护并实时同步。
                  如与门店现场标价或实际库存存在差异，请以门店现场确认为准。
                </p>
              </section>

              <section className="agreement-section">
                <h4>五、使用规范与未成年人提示</h4>
                <p>
                  请爱护门店智能设备，勿遮挡镜头、大力拍打屏幕或擅自更改设备配置。未成年人建议在监护人陪同下体验本服务。
                </p>
              </section>

              <section className="agreement-section">
                <h4>六、协议生效</h4>
                <p>
                  当您开始拍照并使用本智能试衣镜服务时，即视为您已充分阅读、理解并同意本协议及隐私告知的全部内容；
                  如您不同意其中任何条款，请停止使用本设备。
                </p>
              </section>
            </div>

            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm full-width"
                onClick={() => setAgreementOpen(false)}
              >
                我已阅读并知晓
              </button>
            </div>
          </div>
        </div>
      )}

      {/* —— 门店设置密码验证弹窗（内置屏幕数字小键盘，无需物理键盘） —— */}
      {settingsAuthOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="门店设置密码验证"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSettingsAuthOpen(false)
          }}
        >
          <div className="modal-card pin-modal">
            <div className="modal-head">
              <div>
                <h3 className="modal-title">请输入管理密码</h3>
                <p className="modal-subtitle">门店设备设置仅供店员使用</p>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setSettingsAuthOpen(false)}
                aria-label="关闭验证弹窗"
              >
                <IconClose />
              </button>
            </div>

            <div className="pin-display" aria-live="polite">
              {settingsPinInput ? (
                <span className="pin-digits">{settingsPinInput}</span>
              ) : (
                <span className="pin-placeholder">请点选下方数字输入密码</span>
              )}
            </div>

            {settingsPinError && <div className="error-note">{settingsPinError}</div>}

            <div className="numpad-grid" role="group" aria-label="数字键盘">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
                <button
                  type="button"
                  key={d}
                  className="numpad-key"
                  onClick={() => handleNumpadDigit(d)}
                >
                  {d}
                </button>
              ))}
              <button type="button" className="numpad-key action" onClick={handleNumpadClear}>
                清空
              </button>
              <button
                type="button"
                className="numpad-key"
                onClick={() => handleNumpadDigit('0')}
              >
                0
              </button>
              <button type="button" className="numpad-key action" onClick={handleNumpadBackspace}>
                退格
              </button>
            </div>

            <div className="modal-actions pin-actions">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setSettingsAuthOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!settingsPinInput}
                onClick={handleVerifySettingsPin}
              >
                确定
              </button>
            </div>
          </div>
        </div>
      )}

      {/* —— 门店设置弹窗（仅供店员调试，不干扰普通顾客界面） —— */}
      {settingsOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="门店设置"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSettingsOpen(false)
          }}
        >
          <div className="modal-card settings-modal">
            <div className="modal-head">
              <div>
                <h3 className="modal-title">门店设备设置</h3>
                <p className="modal-subtitle">摄像头、竖屏方向、试衣引擎与商户后台</p>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setSettingsOpen(false)}
                aria-label="关闭设置"
              >
                <IconClose />
              </button>
            </div>

            {cameras.length > 1 && (
              <label className="modal-field">
                <span>摄像头设备</span>
                <select value={activeDeviceId} onChange={(e) => handleSwitch(e.target.value)}>
                  {cameras.map((c) => (
                    <option key={c.deviceId} value={c.deviceId}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div className="modal-field">
              <span>物理摄像头画面旋转</span>
              <div className="pill-row">
                {ROTATION_OPTIONS.map((deg) => (
                  <button
                    type="button"
                    key={deg}
                    className={`soft-pill${rotation === deg ? ' active' : ''}`}
                    onClick={() => handleRotationChange(deg)}
                  >
                    {deg}°
                  </button>
                ))}
              </div>
            </div>

            <div className="modal-field">
              <span>摄像头画质增强</span>
              <button
                type="button"
                className={`engine-option${enhanceEnabled ? ' active' : ''}`}
                onClick={handleToggleEnhance}
              >
                <div className="engine-option-top">
                  <strong>智能画质降噪优化</strong>
                  <span className={`status-tag ${enhanceEnabled ? 'ok' : 'off'}`}>
                    {enhanceEnabled ? '已开启' : '已关闭'}
                  </span>
                </div>
                <small>实时 GPU 时域+双边降噪 · 8 帧融合防抖抓拍 · 后端 NLM 强降噪与白平衡</small>
              </button>
            </div>

            <div className="modal-field">
              <span>试衣生成引擎</span>
              <div className="engine-list">
                {ENGINE_OPTIONS.map((opt) => {
                  const isActive = selectedEngine === opt.value
                  const unconfigured =
                    (opt.value === 'dashscope' && !dashscopeAvailable) ||
                    (opt.value === 'dashscope_pro' && !dashscopeProAvailable)
                  return (
                    <button
                      type="button"
                      key={opt.value}
                      className={`engine-option${isActive ? ' active' : ''}`}
                      onClick={() => handleEngineChange(opt.value)}
                    >
                      <div className="engine-option-top">
                        <strong>{opt.label}</strong>
                        <div className="engine-tags">
                          {isActive && <span className="status-tag current">当前选择</span>}
                          {unconfigured ? (
                            <span className="status-tag warn">未配置 Key</span>
                          ) : (
                            <span className="status-tag ok">已就绪</span>
                          )}
                        </div>
                      </div>
                      <small>{opt.desc}</small>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="modal-field">
              <span>商品与大屏管理</span>
              <div className="settings-actions-col">
                <a
                  href="/merchant"
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-primary btn-sm full-width merchant-link"
                >
                  打开商户商品管理后台 ↗
                </a>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm full-width"
                  onClick={toggleFullscreen}
                >
                  {isFullscreen ? '退出全屏显示' : '进入全屏试衣镜模式'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default App
