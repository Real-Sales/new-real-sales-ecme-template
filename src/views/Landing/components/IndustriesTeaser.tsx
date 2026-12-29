import { useEffect, useRef, useState } from 'react'
import { GlassLayers } from '@/components/ui/liquid-glass'
import SignalOrb from '@/components/reactbits/SignalOrb'
import { useNavigate } from 'react-router-dom'
import { motion, useInView } from 'framer-motion'
import { TbArrowRight, TbToolsKitchen2, TbPlayerPlay, TbPlayerPlayFilled, TbPlayerStopFilled, TbChevronRight } from 'react-icons/tb'
import { useLandingTheme } from '../LandingThemeProvider'
import type { LandingTheme } from '../landingTheme'
import { GLASS_SHADOW, glassCard, glassHairline } from '../landingTheme'
import { SectionBadge, SectionHeading, SectionDesc, ParallaxBlock, useSmoothParallax } from './landingUi'
import personaIntros from '../../../../persona_intros/index.json'

// Stable persona subset for the teaser card
// Personas whose stored photo can't be downloaded; they are left out of the teaser so no avatar falls back to initials
const NO_PHOTO = new Set([
    '697445bb-45de-4648-9a1b-3d05c91a8d2f', // Steve Jefferson
    '93dbb4e7-5729-4919-9b28-e457cf3a153d', // Michela Spices
    'b17417d5-f26c-457c-98ae-355bab7ff8e8', // Ryan Blender
])
// Each persona has its own voice colour: the orb, the selected row and the play button all take it.
// `rgb` is the base colour as channels, for translucent tints.
const VOICE_COLORS = [
    { color: '#2852f5', highlight: '#7ec9ff', rgb: '40,82,245' },   // blue
    { color: '#0c9f58', highlight: '#9af5c6', rgb: '12,175,96' },   // emerald
    { color: '#e0790b', highlight: '#ffdc8a', rgb: '240,140,20' },  // amber
    { color: '#7c3aed', highlight: '#d9b8ff', rgb: '140,82,255' },  // violet
    { color: '#e11d5a', highlight: '#ffb0c4', rgb: '240,60,110' },  // rose
]
const PREVIEW_PERSONAS = personaIntros.personas
    .filter(p => !NO_PHOTO.has(p.persona_id))
    .slice(0, 8)
    .map((p, i) => ({
    voice: VOICE_COLORS[i % VOICE_COLORS.length],
    id: p.persona_id,
    name: p.name,
    role: p.ai_role.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()),
    initials: p.name.split(' ').map(n => n[0]).slice(0, 2).join(''),
    gender: p.gender,
    // Photos are bundled in /public (the personas API needs a login, so the landing page can't fetch them)
    photo: `/img/personas/${p.persona_id}.jpg`,
    audio: `/persona_intros/${p.persona_id}.wav`,
}))

// Persona photo with the initials underneath as a fallback if the image is missing
const PersonaPhoto = ({ src, alt }: { src: string; alt: string }) => {
    const [failed, setFailed] = useState(false)
    if (failed) return null
    return (
        <img
            src={src}
            alt={alt}
            loading="lazy"
            className="absolute inset-0 w-full h-full rounded-full object-cover"
            onError={() => setFailed(true)}
        />
    )
}

// Mini waveform bars — purely decorative, animated when `active`
const MiniWave = ({ active, color = '#0CAF60' }: { active: boolean; color?: string }) => (
    <div className="flex items-center gap-[2px]" style={{ height: 18 }}>
        {[5, 9, 14, 10, 16, 8, 13, 6, 11, 15, 7, 12, 9, 5].map((h, i) => (
            <motion.div
                key={i}
                style={{ width: 2, borderRadius: 2, background: active ? color : 'rgba(12,175,96,0.3)' }}
                animate={active ? {
                    height: [`${h}px`, `${h + 5 + (i % 3) * 3}px`, `${h}px`],
                    opacity: [0.7, 1, 0.7],
                } : { height: `${h}px`, opacity: 0.25 }}
                transition={active ? {
                    duration: 0.55 + i * 0.04,
                    repeat: Infinity,
                    ease: 'easeInOut',
                    delay: i * 0.045,
                } : { duration: 0.3 }}
            />
        ))}
    </div>
)

// The voice orb: still at rest, rolling while an intro loads, and rippling with the persona's real voice while it plays
const VoiceOrb = ({
    analyser,
    phase,
    label,
    color,
    highlight,
    onToggle,
}: {
    analyser: React.RefObject<AnalyserNode | null>
    color: string
    highlight: string
    phase: 'idle' | 'thinking' | 'speaking'
    label: string
    onToggle: () => void
}) => {
    const [level, setLevel] = useState<number | undefined>(undefined)
    const speaking = phase === 'speaking'

    useEffect(() => {
        const node = analyser.current
        // No analyser (Web Audio unavailable): the orb falls back to its built-in speech rhythm
        if (!speaking || !node) return
        const samples = new Uint8Array(node.fftSize)
        let raf = 0
        let smooth = 0
        const tick = () => {
            node.getByteTimeDomainData(samples)
            let sum = 0
            for (let i = 0; i < samples.length; i++) {
                const v = (samples[i] - 128) / 128
                sum += v * v
            }
            const loudness = Math.min(1, Math.sqrt(sum / samples.length) * 3.5)
            smooth += (loudness - smooth) * 0.5
            // Rounded, so a steady level does not re-render every frame
            setLevel(Math.round(smooth * 50) / 50)
            raf = requestAnimationFrame(tick)
        }
        raf = requestAnimationFrame(tick)
        return () => cancelAnimationFrame(raf)
    }, [speaking, analyser])

    return (
        <SignalOrb
            state={phase}
            level={speaking ? level : undefined}
            size={96}
            // At rest the orb's own motion is almost still, so it is sped up to keep the colours drifting inside it
            speed={phase === 'idle' ? 5 : 1}
            color={color}
            highlight={highlight}
            followPointer={false}
            ariaLabel={label}
            onClick={onToggle}
        />
    )
}

// Rotating persona preview inside the teaser card
const PersonaStack = ({ t }: { t: LandingTheme }) => {
    const [activeIdx, setActiveIdx] = useState(0)
    const [playingIdx, setPlayingIdx] = useState<number | null>(null)
    // Set while a clicked intro is still downloading/buffering, so the row can show a spinner
    const [loadingIdx, setLoadingIdx] = useState<number | null>(null)
    // How far through the intro the voice is (0 to 1), for the line under the voice stage
    const [progress, setProgress] = useState(0)
    const audioRef = useRef<HTMLAudioElement | null>(null)
    const cache = useRef<Record<number, HTMLAudioElement>>({})
    const audioCtxRef = useRef<AudioContext | null>(null)
    const analyserRef = useRef<AnalyserNode | null>(null)
    // Audio elements already routed through the analyser (an element can only be routed once)
    const routed = useRef(new WeakSet<HTMLAudioElement>())

    // Send the voice through an analyser so the orb can move with it.
    // If Web Audio is unavailable the intro still plays directly.
    const route = (audio: HTMLAudioElement) => {
        try {
            const ctx = audioCtxRef.current ?? new AudioContext()
            audioCtxRef.current = ctx
            if (ctx.state === 'suspended') void ctx.resume()
            if (routed.current.has(audio)) return
            let analyser = analyserRef.current
            if (!analyser) {
                analyser = ctx.createAnalyser()
                analyser.fftSize = 256
                analyser.connect(ctx.destination)
                analyserRef.current = analyser
            }
            ctx.createMediaElementSource(audio).connect(analyser)
            routed.current.add(audio)
        } catch {
            /* plays without the analyser */
        }
    }

    // One audio element per persona. Called on hover/touch too, so the file starts
    // downloading before the click and playback begins sooner.
    const prepare = (i: number) => {
        if (!cache.current[i]) {
            const audio = new Audio(PREVIEW_PERSONAS[i].audio)
            audio.preload = 'auto'
            audio.load()
            cache.current[i] = audio
        }
        return cache.current[i]
    }

    const stopAudio = () => {
        audioRef.current?.pause()
        audioRef.current = null
        setPlayingIdx(null)
        setLoadingIdx(null)
        setProgress(0)
    }

    // Click a persona to hear their intro; click the one that is playing (or loading) to stop it.
    const handleSelect = (i: number) => {
        setActiveIdx(i)
        if (playingIdx === i || loadingIdx === i) {
            stopAudio()
            return
        }
        audioRef.current?.pause()
        const audio = prepare(i)
        audioRef.current = audio
        route(audio)
        audio.currentTime = 0
        audio.onended = () => {
            if (audioRef.current === audio) stopAudio()
        }
        audio.ontimeupdate = () => {
            if (audioRef.current === audio && audio.duration) setProgress(audio.currentTime / audio.duration)
        }
        setProgress(0)
        setPlayingIdx(null)
        setLoadingIdx(i)
        audio
            .play()
            .then(() => {
                if (audioRef.current !== audio) return
                setLoadingIdx(null)
                setPlayingIdx(i)
            })
            .catch(() => {
                if (audioRef.current === audio) stopAudio()
            })
    }

    useEffect(() => () => {
        audioRef.current?.pause()
        void audioCtxRef.current?.close()
    }, [])

    const active = PREVIEW_PERSONAS[activeIdx]
    const phase = playingIdx !== null ? 'speaking' : loadingIdx !== null ? 'thinking' : 'idle'
    const busy = phase !== 'idle'
    const voice = active.voice

    return (
        <>
        {/* Voice stage: the orb speaks for whichever persona is selected, in that persona's colour */}
        <div
            className="relative overflow-hidden flex items-center gap-3 sm:gap-4 pl-3 pr-4 py-3 rounded-2xl mb-3"
            style={{
                background: `linear-gradient(100deg, rgba(${voice.rgb},${busy ? 0.16 : 0.09}) 0%, ${t.isLight ? 'rgba(0,0,0,0.025)' : 'rgba(255,255,255,0.025)'} 62%)`,
                border: `1px solid rgba(${voice.rgb},${busy ? 0.42 : 0.2})`,
                transition: 'background 0.4s, border-color 0.4s',
            }}
        >
            {/* The orb, with a glow of its own colour that swells while it speaks */}
            <div className="relative flex-shrink-0 w-[72px] sm:w-[96px]">
                <div
                    aria-hidden="true"
                    className="absolute inset-[6%] rounded-full pointer-events-none"
                    style={{
                        background: voice.color,
                        filter: 'blur(18px)',
                        opacity: phase === 'speaking' ? 0.5 : phase === 'thinking' ? 0.32 : 0.18,
                        transition: 'opacity 0.5s, background 0.4s',
                    }}
                />
                <VoiceOrb
                    analyser={analyserRef}
                    phase={phase}
                    color={voice.color}
                    highlight={voice.highlight}
                    label={busy ? `Stop intro from ${active.name}` : `Play intro from ${active.name}`}
                    onToggle={() => handleSelect(activeIdx)}
                />
            </div>

            <div className="flex-1 min-w-0" aria-live="polite">
                <p
                    className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-widest mb-1.5"
                    style={{ color: busy ? voice.highlight : t.textFaint, ...(t.isLight && busy ? { color: voice.color } : {}) }}
                >
                    <span
                        className={`w-1.5 h-1.5 rounded-full ${busy ? 'animate-pulse' : ''}`}
                        style={{ background: busy ? voice.color : t.textFaint }}
                    />
                    {phase === 'speaking' ? 'Speaking now' : phase === 'thinking' ? 'Connecting…' : 'Voice preview'}
                </p>
                <p className="text-[15px] font-semibold leading-tight truncate" style={{ color: t.text }}>
                    {active.name}
                </p>
                <p className="text-[11px] truncate mt-0.5" style={{ color: t.textMuted }}>
                    {active.role}
                </p>
            </div>

            {/* One clear control: play, or stop while it is loading or speaking */}
            <motion.button
                type="button"
                onClick={() => handleSelect(activeIdx)}
                aria-label={busy ? `Stop intro from ${active.name}` : `Play intro from ${active.name}`}
                className="flex-shrink-0 inline-flex items-center justify-center gap-1.5 h-9 rounded-full text-[11px] font-semibold w-9 sm:w-auto sm:pl-3 sm:pr-3.5"
                style={{
                    background: busy ? `rgba(${voice.rgb},0.16)` : voice.color,
                    border: `1px solid rgba(${voice.rgb},${busy ? 0.5 : 0})`,
                    color: busy ? (t.isLight ? voice.color : voice.highlight) : '#fff',
                    boxShadow: busy ? 'none' : `0 6px 18px rgba(${voice.rgb},0.35)`,
                    transition: 'background 0.3s, color 0.3s, box-shadow 0.3s',
                }}
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.95 }}
            >
                {phase === 'thinking' ? (
                    <span
                        className="block w-3.5 h-3.5 rounded-full border-2 animate-spin"
                        style={{ borderColor: `rgba(${voice.rgb},0.3)`, borderTopColor: voice.color }}
                    />
                ) : phase === 'speaking' ? (
                    <TbPlayerStopFilled size={12} />
                ) : (
                    <TbPlayerPlayFilled size={12} />
                )}
                <span className="hidden sm:inline">{busy ? 'Stop' : 'Play intro'}</span>
            </motion.button>

            {/* Progress through the intro */}
            <div
                aria-hidden="true"
                className="absolute left-0 bottom-0 h-[2px]"
                style={{
                    width: `${progress * 100}%`,
                    background: `linear-gradient(90deg, ${voice.color}, ${voice.highlight})`,
                    opacity: phase === 'speaking' ? 1 : 0,
                    transition: 'width 0.25s linear, opacity 0.3s',
                }}
            />
        </div>
        <div className="space-y-2">
            {PREVIEW_PERSONAS.slice(0, 5).map((p, i) => {
                const isActive = i === activeIdx
                return (
                    <motion.button
                        key={p.id}
                        onClick={() => handleSelect(i)}
                        onPointerEnter={() => prepare(i)}
                        onTouchStart={() => prepare(i)}
                        aria-label={`Play intro from ${p.name}`}
                        aria-busy={loadingIdx === i}
                        className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left transition-all duration-200"
                        style={{
                            background: isActive
                                ? `rgba(${p.voice.rgb},0.1)`
                                : t.isLight ? 'rgba(0,0,0,0.02)' : 'transparent',
                            border: isActive
                                ? `1px solid rgba(${p.voice.rgb},0.3)`
                                : `1px solid ${t.border}`,
                        }}
                        whileHover={{ x: 2 }}
                        transition={{ type: 'spring', stiffness: 400, damping: 30 }}
                    >
                        {/* Avatar */}
                        <div
                            className="relative flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-bold overflow-hidden"
                            style={{
                                background: isActive
                                    ? 'linear-gradient(135deg, rgba(12,175,96,0.25), rgba(12,175,96,0.08))'
                                    : t.surfaceHover,
                                border: isActive
                                    ? `1.5px solid rgba(${p.voice.rgb},0.7)`
                                    : `1px solid ${t.border}`,
                                color: isActive ? '#0CAF60' : t.textFaint,
                            }}
                        >
                            {p.initials}
                            <PersonaPhoto src={p.photo} alt={p.name} />
                        </div>

                        {/* Name + role */}
                        <div className="flex-1 min-w-0">
                            <p
                                className="text-xs font-semibold leading-none mb-0.5 truncate"
                                style={{ color: isActive ? t.text : t.textMuted }}
                            >
                                {p.name}
                            </p>
                            <p
                                className="text-[10px] truncate"
                                style={{ color: t.textFaint }}
                            >
                                {p.role}
                            </p>
                        </div>

                        {/* Right side: spinner while loading, waveform only while the voice plays, play button otherwise */}
                        <span className="flex items-center justify-center flex-shrink-0" style={{ minWidth: 16, height: 18 }}>
                            {loadingIdx === i ? (
                                <span
                                    role="status"
                                    aria-label="Loading intro"
                                    className="block w-4 h-4 rounded-full border-2 animate-spin"
                                    style={{ borderColor: `rgba(${p.voice.rgb},0.25)`, borderTopColor: p.voice.color }}
                                />
                            ) : playingIdx === i ? (
                                <MiniWave active color={t.isLight ? p.voice.color : p.voice.highlight} />
                            ) : (
                                <TbPlayerPlay size={isActive ? 12 : 10} style={{ color: isActive ? (t.isLight ? p.voice.color : p.voice.highlight) : t.textFaint }} />
                            )}
                        </span>
                    </motion.button>
                )
            })}
        </div>
        </>
    )
}

// The industry preview card (right side) — fully theme-aware
const IndustryCard = ({ navigate, t }: { navigate: (path: string) => void; t: LandingTheme }) => {
    const [hovered, setHovered] = useState(false)
    const { ref: parallaxRef, y: parallaxY } = useSmoothParallax(55)

    const cardBorder = hovered
        ? 'rgba(12,175,96,0.32)'
        : glassHairline(t)

    const cardShadow = hovered
        ? `0 0 60px rgba(12,175,96,0.1), 0 40px 80px ${t.isLight ? 'rgba(0,0,0,0.12)' : 'rgba(0,0,0,0.7)'}`
        : t.isLight
          ? '0 20px 60px rgba(0,0,0,0.08)'
          : GLASS_SHADOW

    const statsBg = t.isLight ? 'rgba(0,0,0,0.03)' : 'rgba(255,255,255,0.03)'
    const statsBorder = t.isLight ? 'rgba(0,0,0,0.07)' : 'rgba(255,255,255,0.05)'
    const statsLabelColor = t.textFaint
    const footerBorder = t.isLight ? 'rgba(0,0,0,0.07)' : 'rgba(255,255,255,0.05)'
    const avatarBorder = t.isLight ? 'rgba(255,255,255,0.9)' : 'rgba(8,8,8,0.9)'

    return (
        <motion.div
            ref={parallaxRef}
            initial={{ opacity: 0, x: 40 }}
            whileInView={{ opacity: 1, x: 0 }}
            viewport={{ once: true, margin: '-80px' }}
            transition={{ duration: 0.8, delay: 0.3, ease: [0.16, 1, 0.3, 1] }}
            className="relative lg:mt-10 will-change-transform"
            style={parallaxY ? { y: parallaxY } : undefined}
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
        >
            {/* Ambient outer glow */}
            <motion.div
                className="absolute inset-0 rounded-3xl pointer-events-none"
                animate={{ opacity: hovered ? 1 : 0.5 }}
                transition={{ duration: 0.5 }}
                style={{
                    background: 'radial-gradient(ellipse at 50% 0%, rgba(12,175,96,0.14) 0%, transparent 65%)',
                    filter: 'blur(20px)',
                    inset: '-20px',
                }}
            />

            <div
                className="relative rounded-3xl overflow-hidden"
                style={{
                    ...glassCard(t),
                    border: `1px solid ${cardBorder}`,
                    boxShadow: cardShadow,
                    transition: 'border 0.4s, box-shadow 0.4s',
                }}
            >
                <GlassLayers liquid light={t.isLight} />
                {/* Top shimmer line */}
                <motion.div
                    className="absolute top-0 left-0 right-0 h-px"
                    animate={{ opacity: hovered ? 1 : 0.4 }}
                    transition={{ duration: 0.4 }}
                    style={{ background: 'linear-gradient(90deg, transparent, rgba(12,175,96,0.7) 30%, rgba(52,199,121,1) 50%, rgba(12,175,96,0.7) 70%, transparent)' }}
                />

                <div className="p-4 sm:p-6">
                    {/* Card header */}
                    <div className="flex items-center justify-between mb-5">
                        <div className="flex items-center gap-3">
                            <div
                                className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0"
                                style={{ background: 'rgba(12,175,96,0.12)', border: '1px solid rgba(12,175,96,0.22)', color: '#0CAF60' }}
                            >
                                <TbToolsKitchen2 size={16} />
                            </div>
                            <div>
                                <p className="text-sm font-semibold" style={{ color: t.text }}>Food & Beverages</p>
                                <p className="text-[10px] uppercase tracking-widest" style={{ color: t.textFaint }}>Industry module</p>
                            </div>
                        </div>
                        <div
                            className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-semibold"
                            style={{ background: 'rgba(12,175,96,0.1)', border: '1px solid rgba(12,175,96,0.2)', color: '#0CAF60' }}
                        >
                            <motion.span
                                className="w-1.5 h-1.5 rounded-full"
                                style={{ background: '#0CAF60' }}
                                animate={{ opacity: [1, 0.3, 1] }}
                                transition={{ duration: 2, repeat: Infinity }}
                            />
                            Live
                        </div>
                    </div>

                    {/* Stats row */}
                    <div
                        className="flex items-center gap-4 px-4 py-3 rounded-2xl mb-5"
                        style={{ background: statsBg, border: `1px solid ${statsBorder}` }}
                    >
                        {[['20+', 'AI Personas'], ['6+', 'Roles'], ['3', 'Company Sizes']].map(([val, label]) => (
                            <div key={label} className="flex-1 text-center">
                                <p className="text-lg font-bold tracking-tight" style={{ color: '#0CAF60' }}>{val}</p>
                                <p className="text-[10px]" style={{ color: statsLabelColor }}>{label}</p>
                            </div>
                        ))}
                    </div>

                    {/* Persona list */}
                    <PersonaStack t={t} />

                    {/* Avatar overflow row */}
                    <div className="flex items-center gap-3 mt-4 pt-4" style={{ borderTop: `1px solid ${footerBorder}` }}>
                        <div className="flex -space-x-2">
                            {PREVIEW_PERSONAS.slice(5, 8).map((p) => (
                                <div
                                    key={p.id}
                                    className="relative overflow-hidden w-6 h-6 rounded-full flex items-center justify-center text-[9px] font-bold flex-shrink-0"
                                    style={{
                                        background: 'linear-gradient(135deg, rgba(12,175,96,0.2), rgba(12,175,96,0.06))',
                                        border: `1.5px solid ${avatarBorder}`,
                                        color: t.textMuted,
                                    }}
                                >
                                    {p.initials}
                                    <PersonaPhoto src={p.photo} alt={p.name} />
                                </div>
                            ))}
                            <div
                                className="w-6 h-6 rounded-full flex items-center justify-center text-[8px] font-bold flex-shrink-0"
                                style={{ background: t.surfaceHover, border: `1.5px solid ${avatarBorder}`, color: t.textFaint }}
                            >
                                +13
                            </div>
                        </div>
                        <span className="text-[10px]" style={{ color: t.textFaint }}>more personas available</span>
                        <motion.button
                            onClick={() => navigate('/industries/food-and-beverages')}
                            className="ml-auto flex items-center gap-1 text-[11px] font-semibold"
                            style={{ color: '#0CAF60' }}
                            whileHover={{ x: 2 }}
                            transition={{ type: 'spring', stiffness: 400, damping: 30 }}
                        >
                            View all <TbChevronRight size={12} />
                        </motion.button>
                    </div>
                </div>
            </div>
        </motion.div>
    )
}

// ─── Main Section ─────────────────────────────────────────────────────────────

const IndustriesTeaser = () => {
    const t = useLandingTheme()
    const navigate = useNavigate()
    const sectionRef = useRef<HTMLDivElement>(null)
    const inView = useInView(sectionRef, { once: true, margin: '-100px' })

    const industries = [
        { label: 'Food & Beverages', href: '/industries/food-and-beverages', icon: TbToolsKitchen2, count: '20+', active: true },
        { label: 'Manufacturing', href: '#', icon: null, count: 'Soon', active: false },
        { label: 'Healthcare', href: '#', icon: null, count: 'Soon', active: false },
        { label: 'Financial Services', href: '#', icon: null, count: 'Soon', active: false },
    ]

    return (
        <section
            ref={sectionRef}
            className="py-24 md:py-32 overflow-hidden"
            id="industries"
        >
            <div className="max-w-7xl mx-auto px-4">
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-12 lg:gap-20 items-center">

                    {/* ── Left: text column ── */}
                    <div>
                        <SectionBadge t={t} label="Industry coverage" />

                        <SectionHeading
                            t={t}
                            text="Train against buyers from your exact industry"
                            className="text-3xl md:text-4xl font-bold tracking-[-0.015em] leading-tight max-w-[460px] mb-5"
                        />

                        <SectionDesc
                            t={t}
                            text="Generic sales training doesn't cut it. Our AI personas are built for specific industries — they know your buyer's pain points, procurement cycles, and objections cold."
                            className="text-base leading-relaxed max-w-[420px] mb-8"
                        />

                        {/* Phones and tablets: industry switcher above the preview card. Swipes sideways;
                            the live industry is highlighted, the rest are marked Soon. */}
                        <div
                            className="lg:hidden -mx-4 mb-4 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                            style={{
                                maskImage: 'linear-gradient(90deg, #000 85%, transparent)',
                                WebkitMaskImage: 'linear-gradient(90deg, #000 85%, transparent)',
                            }}
                        >
                            <div className="flex w-max gap-2 px-4 pr-10">
                                {industries.map((ind) => {
                                    const Icon = ind.icon
                                    return (
                                        <button
                                            key={ind.label}
                                            type="button"
                                            disabled={!ind.active}
                                            onClick={() => ind.active && navigate(ind.href)}
                                            className="inline-flex items-center gap-2 h-10 pl-2 pr-3 rounded-full text-[13px] font-medium whitespace-nowrap"
                                            style={{
                                                background: ind.active ? 'rgba(12,175,96,0.12)' : t.surface,
                                                border: `1px solid ${ind.active ? 'rgba(12,175,96,0.35)' : t.border}`,
                                                color: ind.active ? t.text : t.textFaint,
                                                boxShadow: ind.active ? '0 0 18px rgba(12,175,96,0.15)' : undefined,
                                            }}
                                        >
                                            <span
                                                className="w-6 h-6 rounded-full flex items-center justify-center"
                                                style={{
                                                    background: ind.active ? '#0CAF60' : t.surfaceHover,
                                                    color: ind.active ? '#fff' : t.textFaint,
                                                }}
                                            >
                                                {Icon ? <Icon size={13} /> : <span className="w-1.5 h-1.5 rounded-full" style={{ background: t.textFaint }} />}
                                            </span>
                                            {ind.label}
                                            <span
                                                className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full"
                                                style={{
                                                    background: ind.active ? 'rgba(12,175,96,0.18)' : t.surfaceHover,
                                                    color: ind.active ? '#0CAF60' : t.textDim,
                                                }}
                                            >
                                                {ind.count}
                                            </span>
                                        </button>
                                    )
                                })}
                            </div>
                        </div>

                        {/* Phones and tablets: the preview card sits right under the intro text */}
                        <div className="lg:hidden mb-8">
                            <IndustryCard navigate={navigate} t={t} />
                        </div>

                        {/* Industry pill list (desktop) */}
                        <motion.div
                            className="hidden lg:flex flex-col gap-2 mb-10"
                            initial={{ opacity: 0 }}
                            animate={inView ? { opacity: 1 } : {}}
                            transition={{ delay: 1.4, duration: 0.5 }}
                        >
                            {industries.map((ind, i) => {
                                const Icon = ind.icon
                                return (
                                    <motion.button
                                        key={ind.label}
                                        onClick={() => ind.active && navigate(ind.href)}
                                        className="flex items-center gap-3 px-4 py-3 rounded-xl text-left transition-all duration-200 group"
                                        style={{
                                            background: ind.active ? 'rgba(12,175,96,0.06)' : t.surface,
                                            border: ind.active ? `1px solid rgba(12,175,96,0.2)` : `1px solid ${t.border}`,
                                            cursor: ind.active ? 'pointer' : 'default',
                                            opacity: ind.active ? 1 : 0.5,
                                        }}
                                        initial={{ opacity: 0, x: -16 }}
                                        animate={inView ? { opacity: ind.active ? 1 : 0.5, x: 0 } : {}}
                                        transition={{ delay: 1.5 + i * 0.08, duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
                                        whileHover={ind.active ? { x: 4 } : {}}
                                    >
                                        <div
                                            className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0"
                                            style={{
                                                background: ind.active ? 'rgba(12,175,96,0.12)' : t.surfaceHover,
                                                border: ind.active ? '1px solid rgba(12,175,96,0.2)' : `1px solid ${t.border}`,
                                                color: ind.active ? '#0CAF60' : t.textFaint,
                                            }}
                                        >
                                            {Icon ? <Icon size={14} /> : (
                                                <div style={{ width: 8, height: 8, borderRadius: '50%', background: t.textFaint, opacity: 0.4 }} />
                                            )}
                                        </div>
                                        <div className="flex-1 min-w-0">
                                            <span className="text-sm font-medium" style={{ color: ind.active ? t.text : t.textMuted }}>
                                                {ind.label}
                                            </span>
                                        </div>
                                        <span
                                            className="text-[10px] font-semibold px-2 py-0.5 rounded-full flex-shrink-0"
                                            style={{
                                                background: ind.active ? 'rgba(12,175,96,0.1)' : t.surfaceHover,
                                                border: ind.active ? '1px solid rgba(12,175,96,0.2)' : `1px solid ${t.border}`,
                                                color: ind.active ? '#0CAF60' : t.textFaint,
                                            }}
                                        >
                                            {ind.count}
                                        </span>
                                        {ind.active && (
                                            <TbArrowRight
                                                size={14}
                                                style={{ color: '#0CAF60', flexShrink: 0 }}
                                                className="opacity-0 group-hover:opacity-100 transition-opacity duration-200"
                                            />
                                        )}
                                    </motion.button>
                                )
                            })}
                        </motion.div>

                        {/* Primary CTA */}
                        <ParallaxBlock exact distance={14}>
                        <motion.div
                            initial={{ opacity: 0, y: 12 }}
                            animate={inView ? { opacity: 1, y: 0 } : {}}
                            transition={{ delay: 1.9, duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
                        >
                            <motion.button
                                onClick={() => navigate('/industries/food-and-beverages')}
                                whileHover={{ scale: 1.02 }}
                                whileTap={{ scale: 0.97 }}
                                transition={{ type: 'spring', stiffness: 400, damping: 20 }}
                                className="group inline-flex items-center justify-center gap-2.5 px-7 py-3.5 text-sm font-semibold rounded-full transition-colors duration-200"
                                style={{
                                    backgroundColor: t.primaryBtnBg,
                                    color: t.primaryBtnText,
                                }}
                            >
                                Explore Personas
                                <TbArrowRight
                                    size={16}
                                    className="group-hover:translate-x-0.5 transition-transform duration-200"
                                />
                            </motion.button>
                        </motion.div>
                        </ParallaxBlock>
                    </div>

                    {/* ── Right: industry card (desktop) ── */}
                    <div className="hidden lg:block">
                        <IndustryCard navigate={navigate} t={t} />
                    </div>
                </div>
            </div>
        </section>
    )
}

export default IndustriesTeaser
