import { useCallback, useEffect, useRef, useState } from 'react'
import './App.css'

type CameraState = 'loading' | 'live' | 'error'

interface CameraDevice {
  deviceId: string
  label: string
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

  // ref 回调：video 元素挂载时立即接上已有的摄像头流，
  // 避免在元素尚未渲染时就赋值 srcObject 而失效。
  const attachStream = useCallback((node: HTMLVideoElement | null) => {
    videoRef.current = node
    if (node && streamRef.current) {
      node.srcObject = streamRef.current
    }
  }, [])

  const [cameras, setCameras] = useState<CameraDevice[]>([])
  const [activeDeviceId, setActiveDeviceId] = useState('')
  const [state, setState] = useState<CameraState>('loading')
  const [error, setError] = useState('')
  const [photo, setPhoto] = useState<string | null>(null)

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
  }, [])

  const startCamera = useCallback(
    async (deviceId?: string) => {
      stopStream()
      setState('loading')
      setError('')
      setPhoto(null)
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
        setState('live')
      } catch (err) {
        setState('error')
        setError(cameraErrorMessage(err))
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
        setState('live')

        const devices = await navigator.mediaDevices.enumerateDevices()
        const videoDevices = devices
          .filter((d) => d.kind === 'videoinput')
          .map((d, i) => ({
            deviceId: d.deviceId,
            label: d.label || `摄像头 ${i + 1}`,
          }))
        setCameras(videoDevices)

        const track = stream.getVideoTracks()[0]
        if (track) {
          setActiveDeviceId(track.getSettings().deviceId ?? videoDevices[0]?.deviceId ?? '')
        }
      } catch (err) {
        if (!cancelled) {
          setState('error')
          setError(cameraErrorMessage(err))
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
    // 水平翻转，使照片与镜像预览一致
    ctx.translate(canvas.width, 0)
    ctx.scale(-1, 1)
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
    setPhoto(canvas.toDataURL('image/jpeg', 0.92))
  }

  const handleRetake = () => {
    setPhoto(null)
  }

  return (
    <div className="app">
      <header className="topbar">
        <h1 className="brand">MirrorFit AI</h1>
        {cameras.length > 1 && state === 'live' && (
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
        {state === 'loading' && <div className="message">正在启动摄像头…</div>}

        {state === 'error' && (
          <div className="message error">
            <p>{error}</p>
            <button type="button" className="btn" onClick={() => startCamera(activeDeviceId)}>
              重试
            </button>
          </div>
        )}

        {state === 'live' && !photo && (
          <video ref={attachStream} className="mirror" autoPlay playsInline muted />
        )}

        {state === 'live' && photo && <img className="mirror preview" src={photo} alt="已拍摄的照片" />}
      </main>

      <footer className="controls">
        {state === 'live' && !photo && (
          <button type="button" className="btn btn-primary" onClick={handleCapture}>
            拍照
          </button>
        )}

        {state === 'live' && photo && (
          <>
            <button type="button" className="btn" onClick={handleRetake}>
              重拍
            </button>
            <button type="button" className="btn btn-primary" disabled title="下一阶段实现">
              选择服装 →
            </button>
          </>
        )}
      </footer>
    </div>
  )
}

export default App
