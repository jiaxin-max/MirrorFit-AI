import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react'
import './App.css'

type Stage = 'live' | 'captured' | 'select' | 'generating' | 'result'
type CameraState = 'loading' | 'live' | 'error'
type MaskType = 'upper' | 'lower' | 'overall'

interface CameraDevice {
  deviceId: string
  label: string
}

interface Garment {
  id: string
  name: string
  image: string
}

const INITIAL_GARMENTS: Garment[] = [
  { id: 'garment-1', name: '示例上衣 1', image: '/garments/garment-1.jpg' },
  { id: 'garment-2', name: '示例上衣 2', image: '/garments/garment-2.jpg' },
  { id: 'garment-3', name: '示例上衣 3', image: '/garments/garment-3.jpg' },
  { id: 'garment-4', name: '示例上衣 4', image: '/garments/garment-4.jpg' },
]

const MASK_OPTIONS: { value: MaskType; label: string }[] = [
  { value: 'upper', label: '上装' },
  { value: 'lower', label: '下装' },
  { value: 'overall', label: '全身/连衣裙' },
]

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

function App() {
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const [stage, setStage] = useState<Stage>('live')
  const [cameraState, setCameraState] = useState<CameraState>('loading')
  const [cameras, setCameras] = useState<CameraDevice[]>([])
  const [activeDeviceId, setActiveDeviceId] = useState('')
  const [cameraError, setCameraError] = useState('')

  const [countdown, setCountdown] = useState<number | null>(null)
  const [photo, setPhoto] = useState<string | null>(null)
  const [garments, setGarments] = useState<Garment[]>(INITIAL_GARMENTS)
  const [selectedGarmentId, setSelectedGarmentId] = useState<string | null>(null)
  const [maskType, setMaskType] = useState<MaskType>('upper')
  const [resultImage, setResultImage] = useState<string | null>(null)
  const [resultMock, setResultMock] = useState(false)
  const [compareOriginal, setCompareOriginal] = useState(false)
  const [tryOnError, setTryOnError] = useState('')

  const attachStream = useCallback((node: HTMLVideoElement | null) => {
    videoRef.current = node
    if (node && streamRef.current) {
      node.srcObject = streamRef.current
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

  const captureFrame = useCallback(() => {
    const video = videoRef.current
    if (!video || !video.videoWidth || !video.videoHeight) return
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.translate(canvas.width, 0)
    ctx.scale(-1, 1)
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
    setPhoto(canvas.toDataURL('image/jpeg', 0.92))
    setStage('captured')
  }, [])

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
    setStage('select')
  }

  const handleUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      const image = reader.result as string
      const g: Garment = { id: `upload-${Date.now()}`, name: file.name, image }
      setGarments((prev) => [...prev, g])
      setSelectedGarmentId(g.id)
    }
    reader.readAsDataURL(file)
    e.target.value = ''
  }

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
      setResultMock(Boolean(data.mock))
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
    setResultMock(false)
    setCompareOriginal(false)
    setStage('live')
  }

  const selectedGarment = garments.find((g) => g.id === selectedGarmentId) ?? null

  return (
    <div className="app">
      <header className="topbar">
        <h1 className="brand">MirrorFit AI</h1>
        {stage === 'live' && cameras.length > 1 && cameraState === 'live' && (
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
      </header>

      <main className="stage">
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
              <div className="video-wrap">
                <video ref={attachStream} className="mirror" autoPlay playsInline muted />
                <div className="frame-guide" aria-hidden="true">
                  <span className="guide-hint">3:4 试衣区域 · 请站于框内</span>
                </div>
                {countdown !== null && countdown > 0 && (
                  <div className="countdown-overlay" aria-live="assertive">
                    {countdown}
                  </div>
                )}
              </div>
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
              {tryOnError && <div className="error-note">{tryOnError}</div>}
              <div className="garment-grid">
                {garments.map((g) => (
                  <button
                    type="button"
                    key={g.id}
                    className={`garment-card${g.id === selectedGarmentId ? ' selected' : ''}`}
                    onClick={() => setSelectedGarmentId(g.id)}
                  >
                    <img src={g.image} alt={g.name} />
                    <span className="garment-name">{g.name}</span>
                  </button>
                ))}
                <label className="garment-card upload-card">
                  <span className="upload-plus">＋</span>
                  <span className="garment-name">上传服装</span>
                  <input type="file" accept="image/*" onChange={handleUpload} />
                </label>
              </div>
            </section>
          </div>
        )}

        {stage === 'generating' && (
          <div className="generating-box">
            <div className="spinner" />
            <p className="generating-text">正在生成试穿结果…</p>
          </div>
        )}

        {stage === 'result' && resultImage && (
          <div className={`result-stage${compareOriginal ? ' comparing' : ''}`}>
            {compareOriginal && photo && (
              <div className="result-wrap">
                <img className="result-img" src={photo} alt="拍摄原图" />
                <span className="compare-label">拍摄原图</span>
              </div>
            )}
            <div className="result-wrap">
              <img className="result-img" src={resultImage} alt="试穿结果" />
              {compareOriginal && <span className="compare-label">试穿效果</span>}
              {resultMock && <span className="mock-badge">模拟结果 · AI 换装尚未接入</span>}
            </div>
            {selectedGarment && (
              <div className="result-garment">
                <img src={selectedGarment.image} alt={selectedGarment.name} />
                <span>{selectedGarment.name}</span>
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
