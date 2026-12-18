import type { CameraRotation } from './cameraEnhance'

const VERT_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`

const TEMPORAL_FRAG_SRC = `
precision mediump float;
uniform sampler2D uVideo;
uniform sampler2D uPrev;
uniform vec2 uTexel;
uniform float uRotIndex;
uniform float uReset;
uniform float uEnhance;
varying vec2 vUv;

vec2 mapVideoUv(vec2 screenUv) {
  float sx = screenUv.x;
  float sy = 1.0 - screenUv.y;
  if (uRotIndex < 0.5) {
    return vec2(1.0 - sx, sy);
  } else if (uRotIndex < 1.5) {
    return vec2(sy, sx);
  } else if (uRotIndex < 2.5) {
    return vec2(sx, 1.0 - sy);
  }
  return vec2(1.0 - sy, 1.0 - sx);
}

vec3 sampleVideo(vec2 screenUv) {
  vec2 uv = clamp(mapVideoUv(screenUv), vec2(0.001), vec2(0.999));
  return texture2D(uVideo, uv).rgb;
}

void main() {
  vec3 curr = sampleVideo(vUv);
  if (uEnhance < 0.5 || uReset > 0.5) {
    gl_FragColor = vec4(curr, 1.0);
    return;
  }

  vec3 prev = texture2D(uPrev, vUv).rgb;

  // 3x3 局部均值比较：过滤单像素随机 ISO 噪点，精准区分真实人物运动与静止噪点
  vec3 currAvg = vec3(0.0);
  vec3 prevAvg = vec3(0.0);
  vec2 stepUv = uTexel * 1.5;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      vec2 off = vec2(float(dx), float(dy)) * stepUv;
      vec2 suv = clamp(vUv + off, vec2(0.001), vec2(0.999));
      currAvg += sampleVideo(suv);
      prevAvg += texture2D(uPrev, suv).rgb;
    }
  }
  currAvg /= 9.0;
  prevAvg /= 9.0;

  float areaDiff = length((currAvg - prevAvg) * vec3(1.15, 1.45, 1.05));
  float pixDiff = length(curr - prev);
  float motion = smoothstep(0.022, 0.088, max(areaDiff, pixDiff * 0.36));

  // 静止区高权重累加历史帧（等效多帧平均显著降噪），运动区瞬间切换防拖影
  float alpha = mix(0.16, 0.92, motion);
  gl_FragColor = vec4(mix(prev, curr, alpha), 1.0);
}
`

const SPATIAL_FRAG_SRC = `
precision mediump float;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform float uEnhance;
varying vec2 vUv;

vec3 rgb2ycbcr(vec3 c) {
  float y  =  0.2990 * c.r + 0.5870 * c.g + 0.1140 * c.b;
  float cb = -0.1687 * c.r - 0.3313 * c.g + 0.5000 * c.b + 0.5;
  float cr =  0.5000 * c.r - 0.4187 * c.g - 0.0813 * c.b + 0.5;
  return vec3(y, cb, cr);
}

vec3 ycbcr2rgb(vec3 ycc) {
  float y = ycc.x;
  float cb = ycc.y - 0.5;
  float cr = ycc.z - 0.5;
  return clamp(vec3(
    y + 1.4020 * cr,
    y - 0.3441 * cb - 0.7141 * cr,
    y + 1.7720 * cb
  ), 0.0, 1.0);
}

void main() {
  vec3 centerRgb = texture2D(uTex, vUv).rgb;
  if (uEnhance < 0.5) {
    gl_FragColor = vec4(centerRgb, 1.0);
    return;
  }

  vec3 centerYcc = rgb2ycbcr(centerRgb);
  float ySum = 0.0;
  float yW = 0.0;
  vec2 cSum = vec2(0.0);
  float cW = 0.0;

  // 亮度紧致 5x5 保边双边滤波 + 色度宽核 5x5 强力抹除暗光红绿彩色斑块
  const float inv2SigmaL = 1.0 / (2.0 * 0.068 * 0.068);
  const float inv2SigmaC = 1.0 / (2.0 * 0.160 * 0.160);
  const float inv2SigmaSL = 1.0 / (2.0 * 1.65 * 1.65);
  const float inv2SigmaSC = 1.0 / (2.0 * 2.10 * 2.10);

  for (int dy = -2; dy <= 2; dy++) {
    for (int dx = -2; dx <= 2; dx++) {
      vec2 d = vec2(float(dx), float(dy));
      float dist2 = dot(d, d);

      vec2 uvL = clamp(vUv + d * uTexel, vec2(0.001), vec2(0.999));
      vec3 sYccL = rgb2ycbcr(texture2D(uTex, uvL).rgb);
      float dyL = sYccL.x - centerYcc.x;
      float wL = exp(-dist2 * inv2SigmaSL - dyL * dyL * inv2SigmaL);
      ySum += sYccL.x * wL;
      yW += wL;

      vec2 uvC = clamp(vUv + d * (uTexel * 1.65), vec2(0.001), vec2(0.999));
      vec3 sYccC = rgb2ycbcr(texture2D(uTex, uvC).rgb);
      vec2 dc = sYccC.yz - centerYcc.yz;
      float wC = exp(-dist2 * inv2SigmaSC - dot(dc, dc) * inv2SigmaC);
      cSum += sYccC.yz * wC;
      cW += wC;
    }
  }

  vec3 cleanYcc = vec3(ySum / max(yW, 1e-4), cSum / max(cW, 1e-4));
  vec3 cleanRgb = ycbcr2rgb(cleanYcc);

  // 极柔和暗部微提亮（不拉硬对比度，避免放大残余噪点）
  cleanRgb = pow(max(cleanRgb, vec3(0.0)), vec3(0.97));
  gl_FragColor = vec4(cleanRgb, 1.0);
}
`

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader)
    return null
  }
  return shader
}

function createProgram(gl: WebGLRenderingContext, vertSrc: string, fragSrc: string): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc)
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc)
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs)
    if (fs) gl.deleteShader(fs)
    return null
  }
  const prog = gl.createProgram()
  if (!prog) {
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    return null
  }
  gl.attachShader(prog, vs)
  gl.attachShader(prog, fs)
  gl.linkProgram(prog)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog)
    return null
  }
  return prog
}

function createTexture(gl: WebGLRenderingContext): WebGLTexture | null {
  const tex = gl.createTexture()
  if (!tex) return null
  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  return tex
}

function rotationToIndex(rotation: CameraRotation): number {
  switch (rotation) {
    case 90:
      return 1
    case 180:
      return 2
    case 270:
      return 3
    default:
      return 0
  }
}

/**
 * 基于 WebGL 的 60fps 实时镜面时域+空域联合降噪器：
 * - Pass 1：运动自适应时域多帧累积（静止区自动等效多帧平均，运动区瞬间响应无拖影）
 * - Pass 2：YCbCr 空间 5x5 保边双边滤波（重点抹除暗光红绿彩色斑点并保留五官发丝边缘）
 * - 内置新帧时间去重，避免 120Hz/144Hz 屏幕重复累加同一视频帧削弱时域降噪效果
 */
export class LiveMirrorDenoiser {
  private gl: WebGLRenderingContext
  private temporalProg: WebGLProgram
  private spatialProg: WebGLProgram
  private quadBuf: WebGLBuffer
  private videoTex: WebGLTexture
  private pingTex: [WebGLTexture, WebGLTexture]
  private pingFbo: [WebGLFramebuffer, WebGLFramebuffer]
  private readIdx = 0
  private fboW = 0
  private fboH = 0
  private needsReset = true
  private lastVideoTime = -1
  private lastRotation: CameraRotation | null = null
  private lastEnhance: boolean | null = null
  private disposed = false

  private constructor(
    gl: WebGLRenderingContext,
    temporalProg: WebGLProgram,
    spatialProg: WebGLProgram,
    quadBuf: WebGLBuffer,
    videoTex: WebGLTexture,
    pingTex: [WebGLTexture, WebGLTexture],
    pingFbo: [WebGLFramebuffer, WebGLFramebuffer],
  ) {
    this.gl = gl
    this.temporalProg = temporalProg
    this.spatialProg = spatialProg
    this.quadBuf = quadBuf
    this.videoTex = videoTex
    this.pingTex = pingTex
    this.pingFbo = pingFbo
  }

  static create(canvas: HTMLCanvasElement): LiveMirrorDenoiser | null {
    const gl = canvas.getContext('webgl', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    })
    if (!gl) return null

    const temporalProg = createProgram(gl, VERT_SRC, TEMPORAL_FRAG_SRC)
    const spatialProg = createProgram(gl, VERT_SRC, SPATIAL_FRAG_SRC)
    const quadBuf = gl.createBuffer()
    const videoTex = createTexture(gl)
    const t0 = createTexture(gl)
    const t1 = createTexture(gl)
    const f0 = gl.createFramebuffer()
    const f1 = gl.createFramebuffer()

    if (!temporalProg || !spatialProg || !quadBuf || !videoTex || !t0 || !t1 || !f0 || !f1) {
      if (temporalProg) gl.deleteProgram(temporalProg)
      if (spatialProg) gl.deleteProgram(spatialProg)
      if (quadBuf) gl.deleteBuffer(quadBuf)
      if (videoTex) gl.deleteTexture(videoTex)
      if (t0) gl.deleteTexture(t0)
      if (t1) gl.deleteTexture(t1)
      if (f0) gl.deleteFramebuffer(f0)
      if (f1) gl.deleteFramebuffer(f1)
      return null
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf)
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    )

    return new LiveMirrorDenoiser(
      gl,
      temporalProg,
      spatialProg,
      quadBuf,
      videoTex,
      [t0, t1],
      [f0, f1],
    )
  }

  private ensureSize(width: number, height: number): void {
    if (this.fboW === width && this.fboH === height) return
    const gl = this.gl
    this.fboW = width
    this.fboH = height
    this.needsReset = true

    for (let i = 0; i < 2; i++) {
      gl.bindTexture(gl.TEXTURE_2D, this.pingTex[i])
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.pingFbo[i])
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        this.pingTex[i],
        0,
      )
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }

  reset(): void {
    this.needsReset = true
    this.lastVideoTime = -1
  }

  render(
    video: HTMLVideoElement,
    width: number,
    height: number,
    rotation: CameraRotation,
    enhance: boolean,
  ): void {
    if (this.disposed || width <= 0 || height <= 0) return

    const stateChanged =
      this.lastRotation !== rotation ||
      this.lastEnhance !== enhance ||
      this.fboW !== width ||
      this.fboH !== height

    if (stateChanged) {
      this.lastRotation = rotation
      this.lastEnhance = enhance
      this.needsReset = true
    }

    const vTime = video.currentTime
    // 跳过高刷新率屏幕在同一视频帧上的重复渲染，确保时域降噪只在真实新帧到来时更新
    if (!this.needsReset && vTime === this.lastVideoTime) {
      return
    }
    this.lastVideoTime = vTime

    const gl = this.gl
    this.ensureSize(width, height)

    // 上传当前摄像头视频帧
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.videoTex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video)

    const writeIdx = 1 - this.readIdx

    // Pass 1：旋转镜像 + 运动自适应时域降噪 -> pingFbo[writeIdx]
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.pingFbo[writeIdx])
    gl.viewport(0, 0, width, height)
    gl.useProgram(this.temporalProg)

    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf)
    const posLoc1 = gl.getAttribLocation(this.temporalProg, 'aPos')
    gl.enableVertexAttribArray(posLoc1)
    gl.vertexAttribPointer(posLoc1, 2, gl.FLOAT, false, 0, 0)

    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.videoTex)
    gl.uniform1i(gl.getUniformLocation(this.temporalProg, 'uVideo'), 0)

    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, this.pingTex[this.readIdx])
    gl.uniform1i(gl.getUniformLocation(this.temporalProg, 'uPrev'), 1)

    gl.uniform2f(gl.getUniformLocation(this.temporalProg, 'uTexel'), 1 / width, 1 / height)
    gl.uniform1f(gl.getUniformLocation(this.temporalProg, 'uRotIndex'), rotationToIndex(rotation))
    gl.uniform1f(gl.getUniformLocation(this.temporalProg, 'uReset'), this.needsReset ? 1.0 : 0.0)
    gl.uniform1f(gl.getUniformLocation(this.temporalProg, 'uEnhance'), enhance ? 1.0 : 0.0)

    gl.drawArrays(gl.TRIANGLES, 0, 6)

    // Pass 2：YCbCr 保边双边空域降噪 -> 直接输出到预览 Canvas
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, width, height)
    gl.useProgram(this.spatialProg)

    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf)
    const posLoc2 = gl.getAttribLocation(this.spatialProg, 'aPos')
    gl.enableVertexAttribArray(posLoc2)
    gl.vertexAttribPointer(posLoc2, 2, gl.FLOAT, false, 0, 0)

    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.pingTex[writeIdx])
    gl.uniform1i(gl.getUniformLocation(this.spatialProg, 'uTex'), 0)

    gl.uniform2f(gl.getUniformLocation(this.spatialProg, 'uTexel'), 1 / width, 1 / height)
    gl.uniform1f(gl.getUniformLocation(this.spatialProg, 'uEnhance'), enhance ? 1.0 : 0.0)

    gl.drawArrays(gl.TRIANGLES, 0, 6)

    this.readIdx = writeIdx
    this.needsReset = false
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const gl = this.gl
    gl.deleteProgram(this.temporalProg)
    gl.deleteProgram(this.spatialProg)
    gl.deleteBuffer(this.quadBuf)
    gl.deleteTexture(this.videoTex)
    gl.deleteTexture(this.pingTex[0])
    gl.deleteTexture(this.pingTex[1])
    gl.deleteFramebuffer(this.pingFbo[0])
    gl.deleteFramebuffer(this.pingFbo[1])
  }
}
