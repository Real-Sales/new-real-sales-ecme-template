/* ---------------------------------------------------------------------------------------------------------
 * Frame budget: helpers that keep the decorative animation affordable on slow devices.
 * ------------------------------------------------------------------------------------------------------- */

type FrameHandle = { raf: number; timer: number }

/** Asks for one animation frame, about 1/30 s after the last one. The wait is a timer, not skipped frames:
 * a pending requestAnimationFrame makes the browser run its whole rendering pipeline on every screen refresh,
 * even when the callback then does nothing. Enough for slow, soft motion (smoke, light, drifting dust). */
export function nextSlowFrame(run: (now: number) => void): FrameHandle {
    const handle: FrameHandle = { raf: 0, timer: 0 }
    handle.timer = window.setTimeout(() => {
        handle.raf = requestAnimationFrame(run)
    }, isLite() ? 34 : 20)
    return handle
}

/** A frame at the screen's own rate, or a slow one on a lite device. */
export function nextFrame(run: (now: number) => void): FrameHandle {
    return isLite() ? nextSlowFrame(run) : { raf: requestAnimationFrame(run), timer: 0 }
}

export function cancelFrame(handle: FrameHandle | null) {
    if (!handle) return
    window.clearTimeout(handle.timer)
    cancelAnimationFrame(handle.raf)
}

/* ---------------------------------------------------------------------------------------------------------
 * Lite mode: for devices that cannot keep up. Same look, cheaper means: the few glass panels that bend the
 * page with an SVG filter use the clear blur that phones get, and the backdrops draw fewer pixels.
 * It starts on for a machine with few cores or little memory, or without a working graphics card, and comes
 * on by itself when scrolling is measured to be slow. The measurement is remembered for the session.
 * ------------------------------------------------------------------------------------------------------- */

const KEY = 'sw-lite'
const listeners = new Set<() => void>()

function guess() {
    if (typeof window === 'undefined') return false
    try {
        if (sessionStorage.getItem(KEY) === '1') return true
    } catch {
        /* storage blocked: go by the hardware */
    }
    const { hardwareConcurrency = 8, deviceMemory = 8 } = navigator as Navigator & { deviceMemory?: number }
    return hardwareConcurrency <= 4 || deviceMemory <= 4
}

let lite = guess()

export const isLite = () => lite

export function setLite() {
    if (lite) return
    lite = true
    try {
        sessionStorage.setItem(KEY, '1')
    } catch {
        /* not remembered, that is all */
    }
    listeners.forEach((listener) => listener())
}

export function onLite(listener: () => void) {
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
    }
}

/** True for a WebGL context drawn by the processor instead of a graphics card. */
export function isSoftwareGl(gl: WebGLRenderingContext | WebGL2RenderingContext) {
    const info = gl.getExtension('WEBGL_debug_renderer_info')
    const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
    return /swiftshader|llvmpipe|software|basic render/i.test(name)
}

/** Times the frames while the page scrolls, and turns lite mode on when most of them are slow. */
export function watchScrollSpeed() {
    if (lite) return () => {}
    let raf = 0
    let last = 0
    let until = 0
    let times: number[] = []
    const stop = () => {
        cancelAnimationFrame(raf)
        window.removeEventListener('scroll', onScroll)
    }
    const tick = (now: number) => {
        raf = 0
        if (last) times.push(now - last)
        last = now
        if (times.length >= 40) {
            const median = times.sort((a, b) => a - b)[20]
            times = []
            if (median > 24) {
                setLite()
                stop()
                return
            }
        }
        if (now < until) raf = requestAnimationFrame(tick)
        else last = 0
    }
    function onScroll() {
        until = performance.now() + 120
        if (!raf) raf = requestAnimationFrame(tick)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return stop
}

/* ------------------------------------------------------------------------------------------------------- */

type AnyGl = WebGLRenderingContext | WebGL2RenderingContext

/** Runs `ready` once `programs` have linked. Where the browser can compile shaders in the background, this
 * polls until it is done; asking for the result any earlier would freeze the page for as long as it takes. */
export function whenLinked(gl: AnyGl, programs: (WebGLProgram | null)[], ready: () => void) {
    const background = gl.getExtension('KHR_parallel_shader_compile')
    let timer = 0
    const check = () => {
        const done =
            !background ||
            gl.isContextLost() ||
            programs.every((p) => !p || gl.getProgramParameter(p, background.COMPLETION_STATUS_KHR))
        if (done) ready()
        else timer = window.setTimeout(check, 16)
    }
    timer = window.setTimeout(check, 0)
    return () => window.clearTimeout(timer)
}

/** Compiles a program in the background and throws it away, so that a library which compiles the same source
 * the blocking way straight after gets it from the browser's cache. */
export function warmProgram(gl: AnyGl, vertex: string, fragment: string, ready: () => void) {
    const program = gl.createProgram()
    for (const [kind, source] of [
        [gl.VERTEX_SHADER, vertex],
        [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
        const shader = gl.createShader(kind)
        if (!program || !shader) continue
        gl.shaderSource(shader, source)
        gl.compileShader(shader)
        gl.attachShader(program, shader)
        gl.deleteShader(shader)
    }
    if (program) gl.linkProgram(program)
    return whenLinked(gl, [program], () => {
        gl.deleteProgram(program)
        ready()
    })
}
