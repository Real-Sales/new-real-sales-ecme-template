import { useEffect, useRef, type FC } from 'react'
import { cancelFrame, nextSlowFrame, warmProgram } from '@/utils/frameBudget'
import { Renderer, Camera, Geometry, Program, Mesh } from 'ogl'

interface ParticlesProps {
    particleCount?: number
    particleSpread?: number
    speed?: number
    particleColors?: string[]
    moveParticlesOnHover?: boolean
    particleHoverFactor?: number
    alphaParticles?: boolean
    particleBaseSize?: number
    sizeRandomness?: number
    cameraDistance?: number
    disableRotation?: boolean
    pixelRatio?: number
    lightMode?: boolean
    className?: string
}

const defaultColors: string[] = ['#ffffff', '#ffffff', '#ffffff']

const hexToRgb = (hex: string): [number, number, number] => {
    let normalized = hex.replace(/^#/, '')
    if (normalized.length === 3) {
        normalized = normalized
            .split('')
            .map((c) => c + c)
            .join('')
    }
    const int = parseInt(normalized, 16)
    const r = ((int >> 16) & 255) / 255
    const g = ((int >> 8) & 255) / 255
    const b = (int & 255) / 255
    return [r, g, b]
}

const vertex = /* glsl */ `
  attribute vec3 position;
  attribute vec4 random;
  attribute vec3 color;
  
  uniform mat4 modelMatrix;
  uniform mat4 viewMatrix;
  uniform mat4 projectionMatrix;
  uniform float uTime;
  uniform float uSpread;
  uniform float uBaseSize;
  uniform float uSizeRandomness;
  
  varying vec4 vRandom;
  varying vec3 vColor;
  
  void main() {
    vRandom = random;
    vColor = color;
    
    vec3 pos = position * uSpread;
    pos.z *= 10.0;
    
    vec4 mPos = modelMatrix * vec4(pos, 1.0);
    float t = uTime;
    mPos.x += sin(t * random.z + 6.28 * random.w) * mix(0.1, 1.5, random.x);
    mPos.y += sin(t * random.y + 6.28 * random.x) * mix(0.1, 1.5, random.w);
    mPos.z += sin(t * random.w + 6.28 * random.y) * mix(0.1, 1.5, random.z);
    
    vec4 mvPos = viewMatrix * mPos;

    if (uSizeRandomness == 0.0) {
      gl_PointSize = uBaseSize;
    } else {
      gl_PointSize = (uBaseSize * (1.0 + uSizeRandomness * (random.x - 0.5))) / length(mvPos.xyz);
    }

    // Gentle per-particle "breathing": randomized speed + phase so they desync.
    float sizePulse = 1.0 + 0.35 * sin(uTime * (3.0 + random.w * 6.0) + random.x * 6.2831);
    gl_PointSize *= sizePulse;
    
    gl_Position = projectionMatrix * mvPos;
  }
`

const fragment = /* glsl */ `
  precision highp float;
  
  uniform float uTime;
  uniform float uAlphaParticles;
  uniform float uLightMode;
  varying vec4 vRandom;
  varying vec3 vColor;
  
  void main() {
    vec2 uv = gl_PointCoord.xy;
    float d = length(uv - vec2(0.5));

    // Subtle per-particle color shimmer.
    vec3 shimmer = vColor + 0.2 * sin(uv.yxx + uTime + vRandom.y * 6.28);

    // Per-particle desynced pulse (random speed + phase).
    float pulse = 0.55 + 0.45 * sin(uTime * (4.0 + vRandom.z * 9.0) + vRandom.x * 6.2831);

    if(uAlphaParticles < 0.5) {
      if(d > 0.5) {
        discard;
      }
      gl_FragColor = vec4(shimmer, 1.0);
    } else if (uLightMode > 0.5) {
      // Light background: crisp, saturated dots with a tight edge
      // (wide soft halos read as blur on white).
      if (d > 0.5) {
        discard;
      }
      float disc = 1.0 - smoothstep(0.46, 0.5, d);
      float corePulse = 0.72 + 0.28 * sin(uTime * (4.0 + vRandom.z * 9.0) + vRandom.x * 6.2831);
      vec3 col = vColor * 0.8;
      float alpha = disc * corePulse;
      gl_FragColor = vec4(col, alpha);
    } else {
      // Dark background: glowing particle with bright core + soft pulsing halo.
      float core = smoothstep(0.5, 0.0, d);
      float halo = pow(core, 1.8);
      float bright = smoothstep(0.22, 0.0, d);
      vec3 col = shimmer + bright * 0.6;
      float alpha = clamp(halo * pulse + bright * 0.35, 0.0, 1.0);
      gl_FragColor = vec4(col, alpha);
    }
  }
`

const Particles: FC<ParticlesProps> = ({
    particleCount = 200,
    particleSpread = 10,
    speed = 0.1,
    particleColors,
    moveParticlesOnHover = false,
    particleHoverFactor = 1,
    alphaParticles = false,
    particleBaseSize = 100,
    sizeRandomness = 1,
    cameraDistance = 20,
    disableRotation = false,
    pixelRatio = 1,
    lightMode = false,
    className,
}) => {
    const containerRef = useRef<HTMLDivElement>(null)
    const mouseRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 })

    useEffect(() => {
        const container = containerRef.current
        if (!container) return

        const renderer = new Renderer({ dpr: pixelRatio, depth: false, alpha: true })
        const gl = renderer.gl
        container.appendChild(gl.canvas)
        gl.clearColor(0, 0, 0, 0)

        const camera = new Camera(gl, { fov: 15 })
        camera.position.set(0, 0, cameraDistance)

        const resize = () => {
            const width = container.clientWidth
            const height = container.clientHeight
            renderer.setSize(width, height)
            camera.perspective({ aspect: gl.canvas.width / gl.canvas.height })
        }
        window.addEventListener('resize', resize, false)
        resize()

        const handleMouseMove = (e: MouseEvent) => {
            const rect = container.getBoundingClientRect()
            const x = ((e.clientX - rect.left) / rect.width) * 2 - 1
            const y = -(((e.clientY - rect.top) / rect.height) * 2 - 1)
            mouseRef.current = { x, y }
        }

        if (moveParticlesOnHover) {
            container.addEventListener('mousemove', handleMouseMove)
        }

        const count = particleCount
        const positions = new Float32Array(count * 3)
        const randoms = new Float32Array(count * 4)
        const colors = new Float32Array(count * 3)
        const palette =
            particleColors && particleColors.length > 0 ? particleColors : defaultColors

        for (let i = 0; i < count; i++) {
            let x: number
            let y: number
            let z: number
            let len: number
            do {
                x = Math.random() * 2 - 1
                y = Math.random() * 2 - 1
                z = Math.random() * 2 - 1
                len = x * x + y * y + z * z
            } while (len > 1 || len === 0)
            const r = Math.cbrt(Math.random())
            positions.set([x * r, y * r, z * r], i * 3)
            randoms.set([Math.random(), Math.random(), Math.random(), Math.random()], i * 4)
            const col = hexToRgb(palette[Math.floor(Math.random() * palette.length)])
            colors.set(col, i * 3)
        }

        const geometry = new Geometry(gl, {
            position: { size: 3, data: positions },
            random: { size: 4, data: randoms },
            color: { size: 3, data: colors },
        })

        let program: Program | null = null
        let particles: Mesh | null = null
        const build = () => {
        program = new Program(gl, {
            vertex,
            fragment,
            uniforms: {
                uTime: { value: 0 },
                uSpread: { value: particleSpread },
                uBaseSize: { value: particleBaseSize * pixelRatio },
                uSizeRandomness: { value: sizeRandomness },
                uAlphaParticles: { value: alphaParticles ? 1 : 0 },
                uLightMode: { value: lightMode ? 1 : 0 },
            },
            transparent: true,
            depthTest: false,
        })

        particles = new Mesh(gl, { mode: gl.POINTS, geometry, program })
        lastTime = performance.now()
        frame = requestAnimationFrame(update)
        }

        let frame = 0
        let pending: ReturnType<typeof nextSlowFrame> | null = null
        let lastTime = 0
        let elapsed = 0

        // Skip drawing while scrolled off screen
        let visible = true
        const visibility = new IntersectionObserver(([entry]) => {
            const seen = entry.isIntersecting
            if (seen && !visible && particles) {
                lastTime = performance.now()
                cancelFrame(pending)
                pending = nextSlowFrame(update)
            }
            visible = seen
        })
        visibility.observe(container)

        const update = (t: number) => {
            if (!visible || !program || !particles) return
            pending = nextSlowFrame(update)
            const delta = t - lastTime
            lastTime = t
            elapsed += delta * speed

            program.uniforms.uTime.value = elapsed * 0.001

            if (moveParticlesOnHover) {
                particles.position.x = -mouseRef.current.x * particleHoverFactor
                particles.position.y = -mouseRef.current.y * particleHoverFactor
            } else {
                particles.position.x = 0
                particles.position.y = 0
            }

            if (!disableRotation) {
                particles.rotation.x = Math.sin(elapsed * 0.0002) * 0.1
                particles.rotation.y = Math.cos(elapsed * 0.0005) * 0.15
                particles.rotation.z += 0.01 * speed * (delta / 16.7)
            }

            renderer.render({ scene: particles, camera })
        }

        const cancelBuild = warmProgram(gl, vertex, fragment, build)

        return () => {
            window.removeEventListener('resize', resize)
            if (moveParticlesOnHover) {
                container.removeEventListener('mousemove', handleMouseMove)
            }
            cancelBuild()
            cancelAnimationFrame(frame)
            cancelFrame(pending)
            visibility.disconnect()
            if (container.contains(gl.canvas)) {
                container.removeChild(gl.canvas)
            }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
        particleCount,
        particleSpread,
        speed,
        moveParticlesOnHover,
        particleHoverFactor,
        alphaParticles,
        particleBaseSize,
        sizeRandomness,
        cameraDistance,
        disableRotation,
        pixelRatio,
        lightMode,
        particleColors?.join(','),
    ])

    return (
        <div ref={containerRef} className={`relative h-full w-full ${className ?? ''}`} />
    )
}

export default Particles
