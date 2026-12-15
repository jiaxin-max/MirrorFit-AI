import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react'
import './App.css'

type Stage = 'live' | 'captured' | 'select' | 'generating' | 'result'
type CameraState = 'loading' | 'live' | 'error'
type MaskType = 'upper' | 'lower' | 'overall'
type GarmentFilter = 'all' | 'mine' | MaskType
type TryOnEngine = 'dashscope' | 'catvton'
type CameraRotation = 0 | 90 | 180 | 270

interface CameraDevice {
  deviceId: string
  label: string
}

interface Garment {
  id: string
  name: string
  image: string
  maskType: MaskType
  builtIn?: boolean
}

interface ApiGarment {
  id: string
  name: string
  mask_type: MaskType
  image: string
}

const ROTATION_OPTIONS: CameraRotation[] = [0, 90, 180, 270]
const ROTATION_STORAGE_KEY = 'mirrorfit.cameraRotation'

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

const INITIAL_GARMENTS: Garment[] = [
  { id: 'garment-1', name: '示例上衣 1', image: '/garments/garment-1.jpg', maskType: 'upper', builtIn: true },
  { id: 'garment-2', name: '示例上衣 2', image: '/garments/garment-2.jpg', maskType: 'upper', builtIn: true },
  { id: 'garment-3', name: '示例上衣 3', image: '/garments/garment-3.jpg', maskType: 'upper', builtIn: true },
  { id: 'garment-4', name: '示例上衣 4', image: '/garments/garment-4.jpg', maskType: 'upper', builtIn: true },
]

const MASK_OPTIONS: { value: MaskType; label: string }[] = [
  { value: 'upper', label: '上装' },
  { value: 'lower', label: '下装' },
  { value: 'overall', label: '全身/连衣裙' },
]

const MASK_SHORT_LABELS: Record<MaskType, string> = {
  upper: '上装',
  lower: '下装',
  overall: '全身',
}

const FILTER_OPTIONS: { value: GarmentFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'mine', label: '我的衣柜' },
  { value: 'upper', label: '上装' },
  { value: 'lower', label: '下装' },
  { value: 'overall', label: '全身/连衣裙' },
]

const ENGINE_OPTIONS: { value: TryOnEngine; label: string }[] = [
  { value: 'dashscope', label: '阿里云百炼' },
  { value: 'catvton', label: 'CatVTON 本地' },
]

const ENGINE_LABELS: Record<TryOnEngine, string> = {
  dashscope: '阿里云百炼',
  catvton: 'CatVTON 本地',
}

const API_BASE =
  (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/$/, '') ||
  'http://localhost:8000'

const TRYON_TIMEOUT_MS = 120_000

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
        return '摄像头权限被拒绝，请在浏览器中允许访问摄像头。'
      case 'NotFoundError':
        return '未检测到摄像头设备。'
      case 'NotReadableError':
        return '摄像头被其他程序占用或无法读取。'
      default:
        return `无法访问摄像头：${err.message}`
    }
  }
  return '无法访问摄像头。'
}

function drawRotatedMirror(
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

function App() {
  const stageRef = useRef<HTMLElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const previewCanvasRef = useRef<HTMLCanvasElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const [stage, setStage] = useState<Stage>('live')
  const [cameraState, setCameraState] = useState<CameraState>('loading')
  const [cameras, setCameras] = useState<CameraDevice[]>([])
  const [activeDeviceId, setActiveDeviceId] = useState('')
  const [cameraError, setCameraError] = useState('')
  const [rotation, setRotation] = useState<CameraRotation>(loadSavedRotation)
  const [videoSize, setVideoSize] = useState({ width: 1920, height: 1080 })
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 })

  const [countdown, setCountdown] = useState<number | null>(null)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [photo, setPhoto] = useState<string | null>(null)
  const [savedGarments, setSavedGarments] = useState<Garment[]>([])
  const [garmentFilter, setGarmentFilter] = useState<GarmentFilter>('all')
  const [uploadingGarment, setUploadingGarment] = useState(false)
  const [editingGarment, setEditingGarment] = useState<{
    id: string
    name: string
    maskType: MaskType
  } | null>(null)
  const [savingEdit, setSavingEdit] = useState(false)
  const [selectedGarmentId, setSelectedGarmentId] = useState<string | null>(null)
  const [maskType, setMaskType] = useState<MaskType>('upper')
  const [selectedEngine, setSelectedEngine] = useState<TryOnEngine>('catvton')
  const [dashscopeAvailable, setDashscopeAvailable] = useState(false)
  const [resultEngine, setResultEngine] = useState<TryOnEngine>('catvton')
  const [resultImage, setResultImage] = useState<string | null>(null)
  const [compareOriginal, setCompareOriginal] = useState(false)
  const [tryOnError, setTryOnError] = useState('')
  const engineInitializedRef = useRef(false)

  const mapApiGarment = useCallback((item: ApiGarment): Garment => {
    const validType: MaskType =
      item.mask_type === 'lower' || item.mask_type === 'overall' ? item.mask_type : 'upper'
    return {
      id: item.id,
      name: item.name,
      image: item.image.startsWith('http') ? item.image : `${API_BASE}${item.image}`,
      maskType: validType,
      builtIn: false,
    }
  }, [])

  const fetchSavedGarments = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/garments`)
      if (!res.ok) return
      const data = (await res.json()) as { items?: ApiGarment[] }
      setSavedGarments((data.items ?? []).map(mapApiGarment))
    } catch {
      // 后端尚未启动时忽略
    }
  }, [mapApiGarment])

  const applyHealth = useCallback(
    (data: {
      default_engine?: TryOnEngine
      engines?: {
        dashscope?: { available?: boolean }
      }
    }) => {
      const dsReady = Boolean(data.engines?.dashscope?.available)
      setDashscopeAvailable(dsReady)
      if (!engineInitializedRef.current) {
        engineInitializedRef.current = true
        if (data.default_engine === 'dashscope' && dsReady) {
          setSelectedEngine('dashscope')
        }
      }
    },
    [],
  )

  const refreshHealth = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/health`)
      if (!res.ok) return
      const data = (await res.json()) as {
        default_engine?: TryOnEngine
        engines?: {
          dashscope?: { available?: boolean }
        }
      }
      applyHealth(data)
    } catch {
      // 后端尚未启动时忽略，试穿时会给出错误提示
    }
  }, [applyHealth])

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
              }
            },
          )
        }
      })
      .catch(() => {})
    fetch(`${API_BASE}/garments`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data) {
          const items = ((data as { items?: ApiGarment[] }).items ?? []).map(mapApiGarment)
          setSavedGarments(items)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [applyHealth, mapApiGarment])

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
          },
          audio: false,
        })
        streamRef.current = stream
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
          video: { width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false,
        })
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        streamRef.current = stream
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
    setRotation(next)
    try {
      window.localStorage.setItem(ROTATION_STORAGE_KEY, String(next))
    } catch {
      // 忽略存储写入异常
    }
  }

  useEffect(() => {
    if (stage !== 'live' || cameraState !== 'live') return
    let rafId = 0

    const renderFrame = () => {
      const video = videoRef.current
      const canvas = previewCanvasRef.current
      if (video && canvas && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        const vw = video.videoWidth
        const vh = video.videoHeight
        setVideoSize((prev) => (prev.width === vw && prev.height === vh ? prev : { width: vw, height: vh }))

        const vertical = rotation === 90 || rotation === 270
        const targetW = vertical ? vh : vw
        const targetH = vertical ? vw : vh
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW
          canvas.height = targetH
        }
        const ctx = canvas.getContext('2d')
        if (ctx) {
          drawRotatedMirror(ctx, video, targetW, targetH, rotation)
        }
      }
      rafId = window.requestAnimationFrame(renderFrame)
    }

    rafId = window.requestAnimationFrame(renderFrame)
    return () => window.cancelAnimationFrame(rafId)
  }, [stage, cameraState, rotation])

  const captureFrame = useCallback(() => {
    const video = videoRef.current
    if (!video || !video.videoWidth || !video.videoHeight) return
    const isVertical = rotation === 90 || rotation === 270
    const canvas = document.createElement('canvas')
    canvas.width = isVertical ? video.videoHeight : video.videoWidth
    canvas.height = isVertical ? video.videoWidth : video.videoHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    drawRotatedMirror(ctx, video, canvas.width, canvas.height, rotation)
    setPhoto(canvas.toDataURL('image/jpeg', 0.92))
    setStage('captured')
  }, [rotation])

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
        captureFrame()
      } else {
        setCountdown(countdown - 1)
      }
    }, 1000)
    return () => window.clearTimeout(timer)
  }, [countdown, captureFrame])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) {
        if (e.key === 'Escape' && editingGarment) {
          setEditingGarment(null)
        }
        return
      }
      if (e.key === 'Escape' && editingGarment) {
        setEditingGarment(null)
      } else if (e.code === 'Space' && stage === 'live' && cameraState === 'live' && countdown === null) {
        e.preventDefault()
        captureFrame()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [stage, cameraState, countdown, editingGarment, captureFrame])

  const handleSwitch = (deviceId: string) => {
    setCountdown(null)
    setActiveDeviceId(deviceId)
    void startCamera(deviceId)
  }

  const handleCapture = () => {
    setCountdown(null)
    captureFrame()
  }

  const handleCountdownCapture = () => {
    setCountdown(3)
  }

  const handleCancelCountdown = () => {
    setCountdown(null)
  }

  const handleRetake = () => {
    setPhoto(null)
    setStage('live')
  }

  const handleSelectGarment = () => {
    void refreshHealth()
    void fetchSavedGarments()
    setStage('select')
  }

  const handleUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return

    setTryOnError('')
    setUploadingGarment(true)
    try {
      const form = new FormData()
      form.append('image', file, file.name)
      form.append('name', file.name)
      form.append('mask_type', maskType)

      const res = await fetch(`${API_BASE}/garments`, { method: 'POST', body: form })
      if (!res.ok) {
        let detail = `上传失败（${res.status}）`
        try {
          const errJson = (await res.json()) as { detail?: string }
          if (errJson.detail) detail = errJson.detail
        } catch {
          // 忽略非 JSON 错误体
        }
        throw new Error(detail)
      }
      const data = (await res.json()) as { item: ApiGarment }
      const added = mapApiGarment(data.item)
      setSavedGarments((prev) => [added, ...prev])
      setSelectedGarmentId(added.id)
      setMaskType(added.maskType)
    } catch (err) {
      setTryOnError(
        err instanceof Error
          ? `保存服装失败：${err.message}（请确认后端已启动）`
          : '保存服装失败，请确认后端已启动',
      )
    } finally {
      setUploadingGarment(false)
    }
  }

  const handlePickGarment = (g: Garment) => {
    setSelectedGarmentId(g.id)
    setMaskType(g.maskType)
  }

  const handleDeleteGarment = async (g: Garment) => {
    if (!window.confirm(`确定要从本地衣柜中删除「${g.name}」吗？`)) return
    setTryOnError('')
    try {
      const res = await fetch(`${API_BASE}/garments/${encodeURIComponent(g.id)}`, {
        method: 'DELETE',
      })
      if (!res.ok) {
        throw new Error(`删除失败（${res.status}）`)
      }
      setSavedGarments((prev) => prev.filter((item) => item.id !== g.id))
      if (selectedGarmentId === g.id) {
        setSelectedGarmentId(null)
      }
    } catch (err) {
      setTryOnError(err instanceof Error ? err.message : '删除服装失败')
    }
  }

  const handleSaveGarmentEdit = async () => {
    if (!editingGarment) return
    const cleanName = editingGarment.name.trim()
    if (!cleanName) {
      setTryOnError('服装名称不能为空')
      return
    }
    setSavingEdit(true)
    setTryOnError('')
    try {
      const res = await fetch(
        `${API_BASE}/garments/${encodeURIComponent(editingGarment.id)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: cleanName,
            mask_type: editingGarment.maskType,
          }),
        },
      )
      if (!res.ok) {
        let detail = `修改失败（${res.status}）`
        try {
          const errJson = (await res.json()) as { detail?: string }
          if (errJson.detail) detail = errJson.detail
        } catch {
          // 忽略非 JSON 错误体
        }
        throw new Error(detail)
      }
      const data = (await res.json()) as { item: ApiGarment }
      const updated = mapApiGarment(data.item)
      setSavedGarments((prev) => prev.map((item) => (item.id === updated.id ? updated : item)))
      if (selectedGarmentId === updated.id) {
        setMaskType(updated.maskType)
      }
      setEditingGarment(null)
    } catch (err) {
      setTryOnError(err instanceof Error ? err.message : '修改服装失败')
    } finally {
      setSavingEdit(false)
    }
  }

  const garments = [...savedGarments, ...INITIAL_GARMENTS]
  const visibleGarments = garments.filter((g) => {
    if (garmentFilter === 'all') return true
    if (garmentFilter === 'mine') return !g.builtIn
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
      form.append('mask_type', maskType)
      form.append('engine', selectedEngine)

      const res = await fetch(`${API_BASE}/tryon`, {
        method: 'POST',
        body: form,
        signal: controller.signal,
      })
      if (!res.ok) {
        let detail = `请求失败（${res.status}）`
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
      setResultEngine(data.engine === 'dashscope' ? 'dashscope' : 'catvton')
      setStage('result')
    } catch (err) {
      if (controller.signal.aborted) {
        setTryOnError(
          controller.signal.reason === 'timeout'
            ? '试穿生成超时，请检查后端状态后重试。'
            : '已取消本次试穿生成。',
        )
      } else {
        setTryOnError(
          err instanceof Error
            ? `试穿请求失败：${err.message}（请确认后端已启动）`
            : '试穿请求失败，请确认后端已启动',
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

  const handleChangeGarment = () => setStage('select')
  const handleRestart = () => {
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
  // 仅横屏（宽高比大于 3:4）时后端会居中裁剪左右区域，竖屏将完整保留上下画面
  const showCropGuide = boxW > 0 && boxH > 0 && boxW / boxH > targetRatio + 0.02
  const guideW = showCropGuide ? Math.floor(boxH * targetRatio) : 0
  const guideH = showCropGuide ? boxH : 0

  const activeStep = stage === 'live' || stage === 'captured' ? 1 : stage === 'select' ? 2 : 3

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand-group">
          <h1 className="brand">MirrorFit AI</h1>
          <ol className="stepper" aria-label="当前步骤">
            <li className={activeStep === 1 ? 'current' : activeStep > 1 ? 'done' : ''}>
              <span>1</span>拍照
            </li>
            <li className={activeStep === 2 ? 'current' : activeStep > 2 ? 'done' : ''}>
              <span>2</span>选衣
            </li>
            <li className={activeStep === 3 ? 'current' : ''}>
              <span>3</span>试穿
            </li>
          </ol>
        </div>
        <div className="topbar-tools">
          {stage === 'live' && cameraState === 'live' && (
            <>
              <div className="rotation-switch" role="group" aria-label="画面旋转">
                <span>旋转</span>
                {ROTATION_OPTIONS.map((deg) => (
                  <button
                    type="button"
                    key={deg}
                    className={`rot-pill${rotation === deg ? ' active' : ''}`}
                    onClick={() => handleRotationChange(deg)}
                  >
                    {deg}°
                  </button>
                ))}
              </div>
              {cameras.length > 1 && (
                <label className="camera-switch">
                  <span>摄像头</span>
                  <select value={activeDeviceId} onChange={(e) => handleSwitch(e.target.value)}>
                    {cameras.map((c) => (
                      <option key={c.deviceId} value={c.deviceId}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </>
          )}
          <button
            type="button"
            className="rot-pill fullscreen-btn"
            onClick={toggleFullscreen}
            title={isFullscreen ? '退出全屏' : '进入全屏'}
          >
            {isFullscreen ? '退出全屏' : '全屏'}
          </button>
        </div>
      </header>

      <main className="stage" ref={stageRef}>
        {stage === 'live' && (
          <>
            {cameraState === 'loading' && <div className="message">正在启动摄像头…</div>}
            {cameraState === 'error' && (
              <div className="message error">
                <p>{cameraError}</p>
                <button type="button" className="btn" onClick={() => startCamera(activeDeviceId)}>
                  重试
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
                  className="video-wrap"
                  style={boxW > 0 && boxH > 0 ? { width: `${boxW}px`, height: `${boxH}px` } : undefined}
                >
                  <canvas ref={previewCanvasRef} className="preview-canvas" />
                  {guideW > 0 && guideH > 0 && (
                    <div
                      className="frame-guide"
                      aria-hidden="true"
                      style={{ width: `${guideW}px`, height: `${guideH}px` }}
                    >
                      <span className="guide-hint">3:4 试衣区域 · 请站于框内</span>
                    </div>
                  )}
                  {countdown !== null && countdown > 0 && (
                    <div className="countdown-overlay" aria-live="assertive">
                      {countdown}
                    </div>
                  )}
                </div>
              </>
            )}
          </>
        )}

        {stage === 'captured' && photo && (
          <img className="mirror preview" src={photo} alt="已拍摄的照片" />
        )}

        {stage === 'select' && photo && (
          <div className="select-layout">
            <section className="person-panel">
              <h2 className="panel-title">你的照片</h2>
              <img src={photo} alt="人物照片" />
            </section>
            <section className="garment-panel">
              <div className="panel-header">
                <h2 className="panel-title">选择服装</h2>
                <div className="panel-options">
                  <div className="mask-type-group" role="group" aria-label="试衣引擎">
                    {ENGINE_OPTIONS.map((opt) => {
                      const unconfigured = opt.value === 'dashscope' && !dashscopeAvailable
                      return (
                        <button
                          type="button"
                          key={opt.value}
                          className={`mask-pill${selectedEngine === opt.value ? ' active' : ''}`}
                          onClick={() => setSelectedEngine(opt.value)}
                        >
                          {opt.label}
                          {unconfigured ? '（未配置Key）' : ''}
                        </button>
                      )
                    })}
                  </div>
                  <div className="mask-type-group" role="group" aria-label="试衣部位">
                    {MASK_OPTIONS.map((opt) => (
                      <button
                        type="button"
                        key={opt.value}
                        className={`mask-pill${maskType === opt.value ? ' active' : ''}`}
                        onClick={() => setMaskType(opt.value)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              {selectedEngine === 'dashscope' && !dashscopeAvailable && (
                <div className="info-note">
                  请在项目根目录 <code>.env</code> 中填入 <code>DASHSCOPE_API_KEY</code>（阿里云百炼控制台获取），保存后直接点击“开始试穿”即可生效，无需重启服务。
                </div>
              )}
              {tryOnError && <div className="error-note">{tryOnError}</div>}
              <div className="filter-bar" role="tablist" aria-label="衣柜筛选">
                {FILTER_OPTIONS.map((opt) => (
                  <button
                    type="button"
                    key={opt.value}
                    className={`filter-tab${garmentFilter === opt.value ? ' active' : ''}`}
                    onClick={() => setGarmentFilter(opt.value)}
                  >
                    {opt.label}
                    {opt.value === 'mine' ? ` (${savedGarments.length})` : ''}
                  </button>
                ))}
              </div>
              <div className="garment-grid">
                <label className={`garment-card upload-card${uploadingGarment ? ' uploading' : ''}`}>
                  <span className="upload-plus">{uploadingGarment ? '…' : '＋'}</span>
                  <span className="garment-name">
                    {uploadingGarment ? '保存中…' : '上传并保存到衣柜'}
                  </span>
                  <input
                    type="file"
                    accept="image/*"
                    disabled={uploadingGarment}
                    onChange={(e) => void handleUpload(e)}
                  />
                </label>
                {visibleGarments.map((g) => (
                  <div
                    key={g.id}
                    className={`garment-card-wrap${g.id === selectedGarmentId ? ' selected' : ''}`}
                  >
                    <button
                      type="button"
                      className="garment-card-body"
                      onClick={() => handlePickGarment(g)}
                    >
                      <span className="garment-badge">
                        {g.builtIn ? '示例' : MASK_SHORT_LABELS[g.maskType]}
                      </span>
                      <img src={g.image} alt={g.name} />
                      <span className="garment-name" title={g.name}>
                        {g.name}
                      </span>
                    </button>
                    {!g.builtIn && (
                      <div className="garment-actions">
                        <button
                          type="button"
                          className="card-action-btn"
                          title="编辑名称与部位"
                          onClick={() =>
                            setEditingGarment({ id: g.id, name: g.name, maskType: g.maskType })
                          }
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          className="card-action-btn danger"
                          title="从衣柜删除"
                          onClick={() => void handleDeleteGarment(g)}
                        >
                          删除
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
              {editingGarment && (
                <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="编辑服装">
                  <div className="modal-card">
                    <h3 className="modal-title">管理服装</h3>
                    <label className="modal-field">
                      <span>服装名称</span>
                      <input
                        type="text"
                        value={editingGarment.name}
                        maxLength={60}
                        onChange={(e) =>
                          setEditingGarment((prev) =>
                            prev ? { ...prev, name: e.target.value } : null,
                          )
                        }
                      />
                    </label>
                    <div className="modal-field">
                      <span>默认试衣部位</span>
                      <div className="mask-type-group">
                        {MASK_OPTIONS.map((opt) => (
                          <button
                            type="button"
                            key={opt.value}
                            className={`mask-pill${editingGarment.maskType === opt.value ? ' active' : ''}`}
                            onClick={() =>
                              setEditingGarment((prev) =>
                                prev ? { ...prev, maskType: opt.value } : null,
                              )
                            }
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="modal-actions">
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={savingEdit}
                        onClick={() => setEditingGarment(null)}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={savingEdit}
                        onClick={() => void handleSaveGarmentEdit()}
                      >
                        {savingEdit ? '保存中…' : '保存'}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </section>
          </div>
        )}

        {stage === 'generating' && (
          <div className="generating-box">
            <div className="spinner" />
            <p className="generating-text">
              正在通过 {ENGINE_LABELS[selectedEngine]} 生成试穿结果…
            </p>
          </div>
        )}

        {stage === 'result' && resultImage && (
          <div className={`result-stage${compareOriginal ? ' comparing' : ''}`}>
            <div className="result-images">
              {compareOriginal && photo && (
                <div className="result-wrap">
                  <img className="result-img" src={photo} alt="拍摄原图" />
                  <span className="compare-label">拍摄原图</span>
                </div>
              )}
              <div className="result-wrap">
                <img className="result-img" src={resultImage} alt="试穿结果" />
                <span className="compare-label">试穿效果 · {ENGINE_LABELS[resultEngine]}</span>
              </div>
            </div>
            {selectedGarment && (
              <div className="result-garment">
                <img src={selectedGarment.image} alt={selectedGarment.name} />
                <div className="result-garment-meta">
                  <small>当前试穿</small>
                  <span title={selectedGarment.name}>{selectedGarment.name}</span>
                </div>
              </div>
            )}
          </div>
        )}
      </main>

      <footer className="controls">
        {stage === 'live' && cameraState === 'live' && (
          <>
            {countdown !== null ? (
              <button type="button" className="btn" onClick={handleCancelCountdown}>
                取消倒计时
              </button>
            ) : (
              <>
                <button type="button" className="btn" onClick={handleCountdownCapture}>
                  3 秒倒计时拍照
                </button>
                <button type="button" className="btn btn-primary" onClick={handleCapture}>
                  立即拍照
                </button>
              </>
            )}
          </>
        )}

        {stage === 'captured' && (
          <>
            <button type="button" className="btn" onClick={handleRetake}>
              重拍
            </button>
            <button type="button" className="btn btn-primary" onClick={handleSelectGarment}>
              选择服装 →
            </button>
          </>
        )}

        {stage === 'select' && (
          <>
            <button type="button" className="btn" onClick={handleRetake}>
              重拍照片
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!selectedGarmentId}
              onClick={handleTryOn}
            >
              开始试穿
            </button>
          </>
        )}

        {stage === 'generating' && (
          <button type="button" className="btn" onClick={handleCancelGenerate}>
            取消生成
          </button>
        )}

        {stage === 'result' && (
          <>
            <button
              type="button"
              className="btn"
              onClick={() => setCompareOriginal((prev) => !prev)}
            >
              {compareOriginal ? '仅看结果' : '对比原图'}
            </button>
            <button type="button" className="btn" onClick={handleDownloadResult}>
              保存结果
            </button>
            <button type="button" className="btn" onClick={handleChangeGarment}>
              换一件衣服
            </button>
            <button type="button" className="btn btn-primary" onClick={handleRestart}>
              重新拍照
            </button>
          </>
        )}
      </footer>
    </div>
  )
}

export default App
