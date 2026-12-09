import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react'
import './App.css'

type Stage = 'live' | 'captured' | 'select' | 'generating' | 'result'
type CameraState = 'loading' | 'live' | 'error'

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
  { id: 'white-tshirt', name: '白色 T 恤', image: '/garments/white-tshirt.svg' },
  { id: 'red-tshirt', name: '红色 T 恤', image: '/garments/red-tshirt.svg' },
  { id: 'navy-tshirt', name: '藏青 T 恤', image: '/garments/navy-tshirt.svg' },
  { id: 'black-dress', name: '黑色连衣裙', image: '/garments/black-dress.svg' },
]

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

  const [stage, setStage] = useState<Stage>('live')
  const [cameraState, setCameraState] = useState<CameraState>('loading')
  const [cameras, setCameras] = useState<CameraDevice[]>([])
  const [activeDeviceId, setActiveDeviceId] = useState('')
  const [cameraError, setCameraError] = useState('')

  const [photo, setPhoto] = useState<string | null>(null)
  const [garments, setGarments] = useState<Garment[]>(INITIAL_GARMENTS)
  const [selectedGarmentId, setSelectedGarmentId] = useState<string | null>(null)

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
      stopStream()
    }
  }, [stopStream])

  const handleSwitch = (deviceId: string) => {
    setActiveDeviceId(deviceId)
    void startCamera(deviceId)
  }

  const handleCapture = () => {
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

  const handleTryOn = () => {
    if (!selectedGarmentId) return
    setStage('generating')
    window.setTimeout(() => setStage('result'), 1500)
  }

  const handleChangeGarment = () => setStage('select')
  const handleRestart = () => {
    setPhoto(null)
    setSelectedGarmentId(null)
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
              <video ref={attachStream} className="mirror" autoPlay playsInline muted />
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
              <h2 className="panel-title">选择服装</h2>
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

        {stage === 'result' && photo && (
          <div className="result-stage">
            <div className="result-wrap">
              <img className="result-img" src={photo} alt="试穿结果（模拟）" />
              <span className="mock-badge">模拟结果 · AI 换装尚未接入</span>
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
          <button type="button" className="btn btn-primary" onClick={handleCapture}>
            拍照
          </button>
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
          <button
            type="button"
            className="btn btn-primary"
            disabled={!selectedGarmentId}
            onClick={handleTryOn}
          >
            开始试穿
          </button>
        )}

        {stage === 'result' && (
          <>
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
