import { useEffect, useRef, type CSSProperties } from 'react'
import { useReducedMotion } from 'framer-motion'
import { useLandingTheme } from '../LandingThemeProvider'
import { useIsNarrow } from './landingUi'

/* ---------------------------------------------------------------------------------------------------------
 * A laptop that the page's scrolling opens and closes. It appears twice: right under the hero, where it opens
 * to show the product, and near the end of the page, where it shuts again.
 *
 * Built from plain elements turned in 3D, not a WebGL scene: scrolling only changes two transforms and a few
 * opacities, which the browser's compositor handles without laying out or repainting anything. A section
 * costs nothing while it is away from the screen, and adds no script to download. The screen is a picture of
 * the real dashboard (`public/img/others/dashboard-laptop.webp`), fetched only as its section comes near.
 * ------------------------------------------------------------------------------------------------------- */

const SCREEN = '/img/others/dashboard-laptop.webp'

const clamp = (value: number) => Math.min(1, Math.max(0, value))
const ease = (from: number, to: number, value: number) => {
    const x = clamp((value - from) / (to - from))
    return x * x * (3 - 2 * x)
}
const mix = (from: number, to: number, amount: number) => from + (to - from) * amount

type Mode = 'open' | 'close'

/** How far open the lid is (0..1) for a scroll position in the section (0..1). */
const openAt = (mode: Mode, progress: number) => (mode === 'open' ? ease(0, 0.68, progress) : 1 - ease(0.06, 0.8, progress))
/** How visible the closing words are: they arrive with the shut lid. */
const wordsAt = (progress: number) => ease(0.56, 0.86, progress)

/** The whole laptop. Shut, it sits low in the frame, smaller and seen almost level, a thin wedge; as it opens
 * the view rises above it and moves in. */
const bodyPose = (open: number) =>
    `translateY(calc(var(--w) * ${mix(0.16, 0, open).toFixed(3)})) rotateX(${mix(-7, -16, open).toFixed(2)}deg) scale(${mix(0.8, 1, open).toFixed(3)})`
/** The lid: almost on the keyboard at 0, leaning a little past upright at 1. */
const lidPose = (open: number) => `rotateX(${(mix(2.2, 101, open) - 90).toFixed(2)}deg)`

/** Shown as the lid shuts, near the end of the page. */
const COPY = {
    title: 'Close the laptop. Keep the skills.',
    text: 'What your team practises here shows up on the next real call.',
}

/** The keyboard's rows: each key's width in key-widths, and its legend where it has a single letter or digit. */
const KEY_ROWS: [number, string][][] = [
    Array.from({ length: 14 }, () => [1, ''] as [number, string]),
    [...'`1234567890-='].map((c) => [1, c] as [number, string]).concat([[1.5, '']]),
    ([[1.5, '']] as [number, string][]).concat([...'QWERTYUIOP[]\\'].map((c) => [1, c] as [number, string])),
    ([[1.8, '']] as [number, string][]).concat([...'ASDFGHJKL;\''].map((c) => [1, c] as [number, string]), [[1.7, '']]),
    ([[2.3, '']] as [number, string][]).concat([...'ZXCVBNM,./'].map((c) => [1, c] as [number, string]), [[2.2, '']]),
    [[1, ''], [1, ''], [1, ''], [1.25, ''], [5.5, ''], [1.25, ''], [1, ''], [1, ''], [1, ''], [1, '']],
]

/** Every key, laid out once in a 1000 x 400 box: a single drawing, so the page gains one element and not eighty. */
const KEYS = (() => {
    const gap = 8
    const heights = [34, 62, 62, 62, 62, 62]
    const keys: { x: number; y: number; w: number; h: number; label: string }[] = []
    let y = 0
    KEY_ROWS.forEach((row, r) => {
        const units = row.reduce((sum, [w]) => sum + w, 0)
        const unit = (1000 - gap * (row.length - 1)) / units
        let x = 0
        for (const [w, label] of row) {
            keys.push({ x, y, w: w * unit, h: heights[r], label })
            x += w * unit + gap
        }
        y += heights[r] + gap
    })
    return keys
})()

const Keyboard = ({ light }: { light: boolean }) => (
    <svg viewBox="0 0 1000 376" preserveAspectRatio="none" className="absolute inset-0 h-full w-full">
        <defs>
            <linearGradient id="laptop-key" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor={light ? '#2c3035' : '#1b1d20'} />
                <stop offset="1" stopColor={light ? '#1d2024' : '#0e0f11'} />
            </linearGradient>
        </defs>
        {KEYS.map((k, i) => (
            <g key={i}>
                <rect x={k.x} y={k.y} width={k.w} height={k.h} rx="7" fill="url(#laptop-key)" stroke="rgba(255,255,255,0.07)" strokeWidth="1" />
                {k.label && (
                    <text x={k.x + k.w / 2} y={k.y + k.h / 2 + 7} textAnchor="middle" fontSize="20" fontWeight="500" fill="rgba(255,255,255,0.62)" fontFamily="inherit">
                        {k.label}
                    </text>
                )}
            </g>
        ))}
    </svg>
)

const LaptopReveal = ({ mode }: { mode: Mode }) => {
    const t = useLandingTheme()
    const reduced = useReducedMotion()
    const narrow = useIsNarrow()
    // Anyone who asked for less motion gets the laptop already open, with no scroll-driven part
    const still = Boolean(reduced)

    const section = useRef<HTMLElement>(null)
    const body = useRef<HTMLDivElement>(null)
    const lid = useRef<HTMLDivElement>(null)
    const dark = useRef<HTMLDivElement>(null)
    const glow = useRef<HTMLDivElement>(null)
    const halo = useRef<HTMLDivElement>(null)
    const words = useRef<HTMLDivElement>(null)
    const mark = useRef<HTMLDivElement>(null)

    useEffect(() => {
        const el = section.current
        if (!el || still) return
        let frame = 0
        let near = false
        let last = -1
        const apply = () => {
            frame = 0
            const rect = el.getBoundingClientRect()
            const progress = clamp(-rect.top / Math.max(rect.height - window.innerHeight, 1))
            if (progress === last) return
            last = progress
            const open = openAt(mode, progress)
            if (body.current) body.current.style.transform = bodyPose(open)
            if (lid.current) lid.current.style.transform = lidPose(open)
            // The screen lights up a little after the lid starts to lift
            if (dark.current) dark.current.style.opacity = (1 - ease(0.12, 0.6, open)).toFixed(3)
            if (glow.current) glow.current.style.opacity = ease(0.2, 0.9, open).toFixed(3)
            if (halo.current) halo.current.style.opacity = ease(0.3, 1, open).toFixed(3)
            if (mark.current) mark.current.style.opacity = ease(0.06, 0.52, open).toFixed(3)
            if (words.current) words.current.style.opacity = wordsAt(progress).toFixed(3)
        }
        const request = () => {
            if (near && !frame) frame = requestAnimationFrame(apply)
        }
        // Scrolling is only listened to while the section is on or next to the screen
        const watcher = new IntersectionObserver(
            ([entry]) => {
                near = entry?.isIntersecting ?? false
                request()
            },
            { rootMargin: '120px 0px' },
        )
        watcher.observe(el)
        window.addEventListener('scroll', request, { passive: true })
        window.addEventListener('resize', request)
        apply()
        return () => {
            cancelAnimationFrame(frame)
            watcher.disconnect()
            window.removeEventListener('scroll', request)
            window.removeEventListener('resize', request)
        }
    }, [still, mode])

    // Before the first scroll reading: shut for the opening, open for the closing
    const start = still || mode === 'close' ? 1 : 0
    // Brushed aluminium: silver on the light page, graphite on the dark one
    const shell = t.isLight
        ? {
              top: '#eceef1',
              low: '#bfc4ca',
              edge: '#9aa0a7',
              deck: 'linear-gradient(180deg, #c9cdd3 0%, #dfe2e6 22%, #eceef1 100%)',
              sheen: 'linear-gradient(100deg, transparent 20%, rgba(255,255,255,0.55) 46%, transparent 62%)',
              line: 'rgba(255,255,255,0.85)',
              well: '#b4b9c0',
              pad: 'linear-gradient(180deg, rgba(255,255,255,0.5), rgba(255,255,255,0.25))',
              padLine: 'rgba(0,0,0,0.1)',
          }
        : {
              top: '#34373c',
              low: '#191b1d',
              edge: '#0c0d0e',
              deck: 'linear-gradient(180deg, #1a1c1f 0%, #26292d 22%, #2f3237 100%)',
              sheen: 'linear-gradient(100deg, transparent 20%, rgba(255,255,255,0.07) 46%, transparent 62%)',
              line: 'rgba(255,255,255,0.1)',
              well: '#0b0c0d',
              pad: 'linear-gradient(180deg, rgba(255,255,255,0.05), rgba(255,255,255,0.02))',
              padLine: 'rgba(255,255,255,0.08)',
          }
    const face: CSSProperties = { backfaceVisibility: 'hidden', WebkitBackfaceVisibility: 'hidden' }

    const laptop = (
        <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{ perspective: 'calc(var(--w) * 2.4)', perspectiveOrigin: '50% 42%' }}
        >
            {/* The hinge line: the lid stands above it, the keyboard half lies in front of it */}
            <div
                ref={body}
                className="absolute left-1/2 will-change-transform"
                style={{ top: still ? '66%' : narrow ? '58%' : '67%', width: 0, height: 0, transformStyle: 'preserve-3d', transform: bodyPose(start) }}
            >
                {/* The name standing behind the laptop: the lid hides it until it lifts, then it shows above the screen */}
                <div
                    ref={mark}
                    className="absolute flex items-start justify-center whitespace-nowrap font-semibold leading-none tracking-[-0.045em]"
                    style={{
                        left: 'calc(var(--w) * -1)',
                        bottom: 0,
                        width: 'calc(var(--w) * 2)',
                        height: 'calc(var(--w) * 0.8)',
                        fontSize: 'calc(var(--w) * 0.18)',
                        transform: 'translateZ(calc(var(--w) * -0.3))',
                        opacity: start,
                        color: 'transparent',
                        backgroundImage: `linear-gradient(180deg, color-mix(in srgb, ${t.text} ${t.isLight ? 26 : 34}%, transparent), color-mix(in srgb, ${t.text} 4%, transparent))`,
                        backgroundClip: 'text',
                        WebkitBackgroundClip: 'text',
                    }}
                >
                    SalesWana
                </div>
                {/* The screen's glow in the air behind the lid */}
                <div
                    ref={halo}
                    className="absolute"
                    style={{
                        left: 'calc(var(--w) * -0.9)',
                        bottom: 'calc(var(--w) * -0.15)',
                        width: 'calc(var(--w) * 1.8)',
                        height: 'calc(var(--w) * 1.1)',
                        transform: 'translateZ(calc(var(--w) * -0.12))',
                        opacity: start,
                        background: `radial-gradient(closest-side, color-mix(in srgb, ${t.accent} ${t.isLight ? 22 : 30}%, transparent) 0%, color-mix(in srgb, ${t.accent} 9%, transparent) 50%, transparent 100%)`,
                    }}
                />
                {/* On the floor: a wide soft shadow, and a darker one right under the body */}
                <div
                    className="absolute"
                    style={{
                        left: 'calc(var(--w) * -0.72)',
                        top: 'calc(var(--w) * -0.14)',
                        width: 'calc(var(--w) * 1.44)',
                        height: 'calc(var(--w) * 1.04)',
                        transformOrigin: '50% calc(var(--w) * 0.14)',
                        transform: 'rotateX(90deg) translateZ(calc(var(--w) * -0.02))',
                        background: `radial-gradient(closest-side, rgba(0,0,0,${t.isLight ? 0.3 : 0.7}) 0%, rgba(0,0,0,${t.isLight ? 0.16 : 0.45}) 48%, rgba(0,0,0,${t.isLight ? 0.05 : 0.14}) 74%, transparent 100%)`,
                    }}
                />
                {/* Keyboard half */}
                <div
                    className="absolute"
                    style={{
                        left: 'calc(var(--w) * -0.5)',
                        top: 0,
                        width: 'var(--w)',
                        height: 'calc(var(--w) * 0.648)',
                        transformOrigin: '50% 0',
                        transform: 'rotateX(90deg)',
                        transformStyle: 'preserve-3d',
                        borderRadius: 'calc(var(--w) * 0.014) calc(var(--w) * 0.014) calc(var(--w) * 0.034) calc(var(--w) * 0.034)',
                        background: shell.deck,
                        boxShadow: `inset 0 0 0 1px ${shell.line}, inset 0 calc(var(--w) * -0.004) calc(var(--w) * 0.01) rgba(0,0,0,0.18)`,
                    }}
                >
                    {/* A band of light across the metal */}
                    <div className="absolute inset-0" style={{ borderRadius: 'inherit', background: shell.sheen }} />
                    {/* Hinge bar along the back */}
                    <div
                        className="absolute left-[9%] right-[9%] top-0"
                        style={{
                            height: '3.4%',
                            borderRadius: '0 0 calc(var(--w) * 0.008) calc(var(--w) * 0.008)',
                            background: `linear-gradient(180deg, ${shell.edge}, ${t.isLight ? '#868c93' : '#050505'})`,
                        }}
                    />
                    {/* Speaker grilles either side of the keys */}
                    {['left-[2.4%]', 'right-[2.4%]'].map((side) => (
                        <div
                            key={side}
                            className={`absolute ${side}`}
                            style={{
                                top: '11%',
                                width: '5.6%',
                                height: '44%',
                                opacity: t.isLight ? 0.5 : 0.75,
                                backgroundImage: `radial-gradient(circle, ${t.isLight ? '#6d737b' : '#000'} 34%, transparent 38%)`,
                                backgroundSize: 'calc(var(--w) * 0.0075) calc(var(--w) * 0.0075)',
                            }}
                        />
                    ))}
                    {/* Keys, in a well sunk into the deck */}
                    <div
                        className="absolute"
                        style={{
                            left: '9.4%',
                            right: '9.4%',
                            top: '8.6%',
                            height: '48%',
                            padding: 'calc(var(--w) * 0.006)',
                            borderRadius: 'calc(var(--w) * 0.012)',
                            background: shell.well,
                            boxShadow: 'inset 0 1px 2px rgba(0,0,0,0.5)',
                        }}
                    >
                        <div className="relative h-full w-full">
                            <Keyboard light={t.isLight} />
                        </div>
                    </div>
                    {/* Trackpad */}
                    <div
                        className="absolute left-1/2 -translate-x-1/2"
                        style={{
                            top: '61.5%',
                            width: '40%',
                            height: '33%',
                            borderRadius: 'calc(var(--w) * 0.014)',
                            background: shell.pad,
                            boxShadow: `inset 0 0 0 1px ${shell.padLine}`,
                        }}
                    />
                    {/* The groove at the front for lifting the lid */}
                    <div
                        className="absolute bottom-0 left-1/2 -translate-x-1/2"
                        style={{
                            width: '15%',
                            height: '1.5%',
                            borderRadius: 'calc(var(--w) * 0.01) calc(var(--w) * 0.01) 0 0',
                            background: `linear-gradient(180deg, ${shell.edge}, ${shell.low})`,
                        }}
                    />
                    {/* The screen's light falling on the keys */}
                    <div
                        ref={glow}
                        className="absolute inset-0"
                        style={{
                            borderRadius: 'inherit',
                            opacity: start,
                            background: `linear-gradient(180deg, color-mix(in srgb, ${t.accent} 24%, transparent) 0%, color-mix(in srgb, ${t.accent} 7%, transparent) 36%, transparent 68%)`,
                        }}
                    />
                    {/* Front edge, which gives the half its thickness */}
                    <div
                        className="absolute inset-x-0 top-full"
                        style={{
                            height: 'calc(var(--w) * 0.02)',
                            transformOrigin: '50% 0',
                            transform: 'rotateX(-90deg)',
                            borderRadius: '0 0 calc(var(--w) * 0.03) calc(var(--w) * 0.03) / 0 0 calc(var(--w) * 0.02) calc(var(--w) * 0.02)',
                            background: `linear-gradient(180deg, ${shell.top} 0%, ${shell.low} 30%, ${shell.edge} 100%)`,
                        }}
                    />
                </div>
                {/* Lid */}
                <div
                    ref={lid}
                    className="absolute will-change-transform"
                    style={{
                        left: 'calc(var(--w) * -0.5)',
                        bottom: 0,
                        width: 'var(--w)',
                        height: 'calc(var(--w) * 0.64)',
                        fontSize: 'calc(var(--w) / 62)',
                        transformOrigin: '50% 100%',
                        transformStyle: 'preserve-3d',
                        transform: lidPose(start),
                    }}
                >
                    {/* Inside: a metal rim, the black glass, the camera and the screen */}
                    <div
                        className="absolute inset-0 overflow-hidden"
                        style={{
                            ...face,
                            borderRadius: 'calc(var(--w) * 0.026) calc(var(--w) * 0.026) calc(var(--w) * 0.01) calc(var(--w) * 0.01)',
                            background: '#030404',
                            padding: 'calc(var(--w) * 0.02) calc(var(--w) * 0.012) calc(var(--w) * 0.022)',
                            boxShadow: `inset 0 0 0 calc(var(--w) * 0.0022) ${shell.low}, inset 0 0 0 calc(var(--w) * 0.0036) rgba(255,255,255,0.06)`,
                        }}
                    >
                        {/* Camera */}
                        <div
                            className="absolute left-1/2 -translate-x-1/2 rounded-full"
                            style={{
                                top: 'calc(var(--w) * 0.0075)',
                                width: 'calc(var(--w) * 0.007)',
                                height: 'calc(var(--w) * 0.007)',
                                background: 'radial-gradient(circle at 35% 35%, #3b4a5e 0%, #10151c 55%, #000 100%)',
                                boxShadow: '0 0 0 1px rgba(255,255,255,0.06)',
                            }}
                        />
                        <div className="relative h-full w-full overflow-hidden" style={{ borderRadius: 'calc(var(--w) * 0.008)' }}>
                            <img src={SCREEN} alt="" loading="lazy" decoding="async" draggable={false} className="absolute inset-0 h-full w-full object-cover object-top" />
                            <div ref={dark} className="absolute inset-0 bg-black" style={{ opacity: 1 - start }} />
                            {/* Reflections on the glass: a soft diagonal band and a brighter top edge */}
                            <div
                                className="absolute inset-0"
                                style={{
                                    background:
                                        'linear-gradient(112deg, rgba(255,255,255,0.09) 0%, rgba(255,255,255,0.03) 22%, transparent 36%), linear-gradient(180deg, rgba(255,255,255,0.06) 0%, transparent 14%)',
                                }}
                            />
                        </div>
                    </div>
                    {/* The lid's free edge: without it the lid would vanish for a moment when seen exactly edge-on */}
                    <div
                        className="absolute inset-x-0 top-0"
                        style={{
                            height: 'calc(var(--w) * 0.012)',
                            transformOrigin: '50% 0',
                            transform: 'rotateX(-90deg)',
                            borderRadius: 'calc(var(--w) * 0.006)',
                            background: `linear-gradient(180deg, ${shell.low}, ${shell.top})`,
                        }}
                    />
                    {/* Outside: the shell seen while the laptop is shut */}
                    <div
                        className="absolute inset-0 flex items-center justify-center"
                        style={{
                            ...face,
                            transform: 'rotateY(180deg) translateZ(calc(var(--w) * 0.012))',
                            borderRadius: 'calc(var(--w) * 0.026) calc(var(--w) * 0.026) calc(var(--w) * 0.008) calc(var(--w) * 0.008)',
                            background: `linear-gradient(160deg, ${shell.top} 0%, ${shell.low} 100%)`,
                            boxShadow: `inset 0 0 0 1px ${t.isLight ? 'rgba(255,255,255,0.8)' : 'rgba(255,255,255,0.08)'}`,
                        }}
                    >
                        {/* A band of light across the metal, and the mark */}
                        <div className="absolute inset-0" style={{ borderRadius: 'inherit', background: shell.sheen }} />
                        <img
                            src="/img/logo/saleswana-icon-sm.png"
                            alt=""
                            loading="lazy"
                            decoding="async"
                            draggable={false}
                            className="relative rotate-180"
                            style={{ width: 'calc(var(--w) * 0.085)', height: 'auto', opacity: t.isLight ? 0.75 : 0.6 }}
                        />
                    </div>
                </div>
            </div>
        </div>
    )

    if (still) {
        // One open laptop is enough where nothing moves: the closing section is left out
        if (mode === 'close') return null
        return (
            <section ref={section} className="py-12 md:py-20">
                <div className="relative mx-auto" style={{ '--w': 'min(72vw, 560px)', height: 'calc(var(--w) * 1.02)' } as CSSProperties}>
                    {laptop}
                </div>
            </section>
        )
    }

    return (
        // A phone gets the same scroll-driven laptop, sized to its width, over a shorter stretch of scrolling
        <section ref={section} className="relative" style={{ height: narrow ? (mode === 'open' ? '190svh' : '175svh') : mode === 'open' ? '220svh' : '200svh' }}>
            <div
                className="sticky top-0 h-svh min-h-[480px] overflow-hidden"
                style={{ '--w': narrow ? 'min(76vw, 62svh)' : 'min(76vw, 800px, 70svh)' } as CSSProperties}
            >
                {laptop}
                {/* Only the closing has words: the opening lets the product speak */}
                {mode === 'close' && (
                    <div ref={words} className="pointer-events-none absolute inset-x-0 top-[13svh] px-4 text-center will-change-[opacity]" style={{ opacity: 0 }}>
                        <h2 className="text-3xl md:text-5xl font-bold tracking-[-0.02em] leading-tight" style={{ color: t.text }}>
                            {COPY.title}
                        </h2>
                        <p className="mx-auto mt-4 max-w-xl text-base leading-relaxed" style={{ color: t.textFaint }}>
                            {COPY.text}
                        </p>
                    </div>
                )}
            </div>
        </section>
    )
}

/** Under the hero: the laptop opens. */
export const LaptopOpen = () => <LaptopReveal mode="open" />
/** Near the end of the page: it shuts again. */
export const LaptopClose = () => <LaptopReveal mode="close" />
