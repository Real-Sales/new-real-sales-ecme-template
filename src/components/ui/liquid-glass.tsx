import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { isLite, onLite } from '@/utils/frameBudget'
import { addGlassPane, watchPane } from './glass-panes'

/* ---------------------------------------------------------------------------------------------------------
 * Liquid glass.
 * The page behind a panel is bent at the panel's edges, like light through a thick glass bevel, with a
 * little colour fringing and a soft light rim. The bending is an SVG displacement filter used as a
 * `backdrop-filter`, which only Chromium browsers (Chrome, Edge, Opera, Brave) render. Everywhere else, and
 * on touch devices, the panel falls back to plain frosted glass.
 *
 * The displacement map is neutral in the middle of the panel and only pushes pixels inside the bevel, so
 * the centre stays clean (a noise-based map bands into blotches on a dark, low-contrast backdrop).
 * ------------------------------------------------------------------------------------------------------- */

/** The glass settings, in the units of the liquid-glass.ybouane.com controls. */
export const LIQUID_GLASS = {
    /** 0 = sharp, 1 = maximum blur */
    blurAmount: 0.09,
    /** How strongly the bevel bends the page behind */
    refraction: 0.61,
    /** Colour fringing at the edge */
    chromAberration: 0.06,
    /** Brightness of the rim */
    edgeHighlight: 0.09,
    /** Depth of the bevel, px */
    zRadius: 37,
    /** -1 = greyscale, 0 = unchanged, 1 = vivid */
    saturation: 0.19,
    /** -0.5 to 0.5 */
    brightness: 0.02,
    shadowOpacity: 0.3,
    /** px */
    shadowSpread: 34,
    /** px */
    shadowOffsetY: 1,
} as const

/** Drop shadow for a glass panel, from the settings above. */
export const LIQUID_GLASS_SHADOW = `0 ${LIQUID_GLASS.shadowOffsetY}px ${LIQUID_GLASS.shadowSpread}px rgba(0,0,0,${LIQUID_GLASS.shadowOpacity})`

/** Width of the bevel in px, capped for small panels. */
const BEVEL = LIQUID_GLASS.zRadius
/** Blur radius in px at blurAmount = 1. */
const MAX_BLUR = 20
/** Longest side of the generated map; larger panels stretch it (the map is a smooth gradient). */
const MAP_MAX = 512

/** The SVG filter is for desktop Chromium only: too slow on touch devices, unsupported elsewhere. */
const canRefract =
    typeof window !== 'undefined' &&
    /Chrom(e|ium)\//.test(navigator.userAgent) &&
    !window.matchMedia('(pointer: coarse)').matches

const mapCache = new Map<string, string>()

/** Displacement map for a rounded rectangle: red = horizontal shift, green = vertical shift, 128 = none.
 * Pixels in the bevel are shifted toward the centre, most strongly at the very edge. */
function bevelMap(width: number, height: number, cssRadius: number, bevel: number) {
    // Corners at least as round as the bevel is deep, or the bevel's direction jumps across the corner diagonal
    const radius = Math.min(Math.max(cssRadius, bevel), width / 2, height / 2)
    const key = `${width}x${height}r${radius}b${bevel}`
    const cached = mapCache.get(key)
    if (cached) return cached

    const k = Math.min(1, MAP_MAX / Math.max(width, height))
    const w = Math.max(2, Math.round(width * k))
    const h = Math.max(2, Math.round(height * k))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) return ''
    const img = ctx.createImageData(w, h)
    const halfW = width / 2
    const halfH = height / 2

    for (let py = 0; py < h; py++) {
        for (let px = 0; px < w; px++) {
            // Position from the centre, in real px
            const x = (px + 0.5) / k - halfW
            const y = (py + 0.5) / k - halfH
            const qx = Math.abs(x) - (halfW - radius)
            const qy = Math.abs(y) - (halfH - radius)
            // Distance in from the edge, and the direction pointing out of the panel
            let inside: number
            let nx = 0
            let ny = 0
            if (qx > 0 && qy > 0) {
                const len = Math.hypot(qx, qy) || 1
                inside = radius - len
                nx = (qx / len) * Math.sign(x)
                ny = (qy / len) * Math.sign(y)
            } else if (qx > qy) {
                inside = radius - qx
                nx = Math.sign(x)
            } else {
                inside = radius - qy
                ny = Math.sign(y)
            }
            const t = Math.min(1, Math.max(0, 1 - inside / bevel))
            // Rounded bevel: flat toward the middle, steep at the rim
            const amount = 1 - Math.sqrt(1 - t * t)
            const i = (py * w + px) * 4
            img.data[i] = Math.round(128 - nx * amount * 127)
            img.data[i + 1] = Math.round(128 - ny * amount * 127)
            img.data[i + 2] = 128
            img.data[i + 3] = 255
        }
    }
    ctx.putImageData(img, 0, 0)
    const url = canvas.toDataURL('image/png')
    if (mapCache.size > 60) mapCache.clear()
    mapCache.set(key, url)
    return url
}

type Box = { w: number; h: number; r: number }

/** Keeps only one colour channel, so the three channels can be bent by slightly different amounts. */
const CHANNEL = {
    r: '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0',
    g: '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0',
    b: '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0',
}

/**
 * The glass layers placed behind a card's content:
 * 1. the page behind, blurred (with `liquid`: left clear, with the bending described under `refract`)
 * 2. a thin tint
 * 3. with `liquid`, a thin light rim (and no white tint: the glass is clear)
 *
 * The parent must be `position: relative` with `isolation: isolate` so the layers sit
 * above its background and below its content.
 */
export function GlassLayers({
    light,
    distort = true,
    tint,
    liquid = false,
    blur = 12,
    rim = true,
    refract: refractProp,
}: {
    /** Light theme: stronger white tint. */
    light: boolean
    /** Blur the page behind. Turn off for elements that move constantly. */
    distort?: boolean
    /** Overrides the tint colour. */
    tint?: string
    /** Liquid glass: clear pane with a light rim; the page backdrop bends under its edge (see `refract`). */
    liquid?: boolean
    /**
     * Liquid glass: how the page behind bends at the edges.
     *
     * `'soft'` (the default) leaves it to the page backdrop, which bends its own glow under the pane's rim.
     * It costs next to nothing, but only the backdrop bends, not text or images passing behind.
     *
     * `true` bends everything behind with an SVG filter. Costly: the filter reruns on every frame in which
     * anything behind the panel changes, and the page backdrop is always moving. With it on every card the
     * landing page scrolled at half the frame rate. Use it only where content passes behind the glass
     * (the nav bar, a few buttons).
     */
    refract?: boolean | 'soft'
    /** Blur radius in px for plain frosted glass (panels without `liquid`). */
    blur?: number
    /** Liquid glass: draw the light rim round the edge. Turn off for full-width strips. */
    rim?: boolean
}) {
    const layer = 'pointer-events-none absolute inset-0 rounded-[inherit]'
    const wrapRef = useRef<HTMLDivElement>(null)
    const filterId = `lg${useId().replace(/[^a-zA-Z0-9]/g, '')}`
    const [box, setBox] = useState<Box | null>(null)
    const wantRefract = refractProp ?? (liquid ? 'soft' : false)
    const lite = useSyncExternalStore(onLite, isLite)
    const refract = liquid && distort && wantRefract === true && canRefract && !lite
    const softBend = liquid && distort && wantRefract === 'soft'

    // While the pane is on screen, the page backdrop bends its glow under this pane's rim
    useEffect(() => {
        const el = wrapRef.current
        if (!softBend || !el) return
        let remove: (() => void) | null = null
        const unwatch = watchPane(el, (seen) => {
            if (seen && !remove) {
                remove = addGlassPane(el, parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0)
            } else if (!seen && remove) {
                remove()
                remove = null
            }
        })
        return () => {
            unwatch()
            remove?.()
        }
    }, [softBend])

    useLayoutEffect(() => {
        const el = wrapRef.current
        if (!refract || !el) return
        const measure = () => {
            const w = Math.round(el.offsetWidth)
            const h = Math.round(el.offsetHeight)
            if (!w || !h) return
            const r = Math.round(Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, w / 2, h / 2))
            setBox((prev) => (prev && prev.w === w && prev.h === h && prev.r === r ? prev : { w, h, r }))
        }
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(el)
        return () => observer.disconnect()
    }, [refract])

    const bevel = box ? Math.max(4, Math.min(BEVEL, Math.min(box.w, box.h) * 0.5)) : BEVEL
    const map = refract && box ? bevelMap(box.w, box.h, box.r, bevel) : ''
    // The deeper the bevel, the further its rim bends the page behind
    const refraction = LIQUID_GLASS.refraction * bevel * 3.2
    const fringe = LIQUID_GLASS.chromAberration * 2.5
    // A faint glint only: a stronger rim reads as a white border
    const rimAlpha = LIQUID_GLASS.edgeHighlight
    // Liquid glass is clear: no white tint in dark mode, none in light mode either, where any tint turns the cards milky and hides the glow
    const frostedTint = liquid ? 'transparent' : light ? 'rgba(255,255,255,0.25)' : 'rgba(255,255,255,0.045)'
    // Where the filter cannot run (touch devices, Safari, Firefox), a `refract` panel keeps the same clear look
    // with the filter's own slight blur, not heavy frosting: the phone nav bar should match the desktop one
    const frosted =
        liquid && wantRefract === true
            ? `blur(${LIQUID_GLASS.blurAmount * MAX_BLUR}px) saturate(${1 + LIQUID_GLASS.saturation})`
            : `blur(${blur}px) saturate(150%)`
    const backdrop = map ? `url(#${filterId})` : frosted

    return (
        <div ref={wrapRef} aria-hidden="true" className={`${layer} -z-10 overflow-hidden`}>
            {map && box && (
                <svg width="0" height="0" className="absolute" focusable="false">
                    <filter
                        id={filterId}
                        x="0"
                        y="0"
                        width="100%"
                        height="100%"
                        colorInterpolationFilters="sRGB"
                    >
                        <feGaussianBlur in="SourceGraphic" stdDeviation={LIQUID_GLASS.blurAmount * MAX_BLUR} result="soft" />
                        <feImage
                            href={map}
                            x="0"
                            y="0"
                            width={box.w}
                            height={box.h}
                            preserveAspectRatio="none"
                            result="map"
                        />
                        {fringe > 0 ? (
                            <>
                                {(['r', 'g', 'b'] as const).flatMap((c, i) => [
                                    <feDisplacementMap
                                        key={`bend-${c}`}
                                        in="soft"
                                        in2="map"
                                        scale={refraction * (1 + fringe * (1 - i))}
                                        xChannelSelector="R"
                                        yChannelSelector="G"
                                        result={`bent-${c}`}
                                    />,
                                    <feColorMatrix
                                        key={`pick-${c}`}
                                        in={`bent-${c}`}
                                        type="matrix"
                                        values={CHANNEL[c]}
                                        result={c}
                                    />,
                                ])}
                                <feBlend in="r" in2="g" mode="screen" result="rg" />
                                <feBlend in="rg" in2="b" mode="screen" result="bent" />
                            </>
                        ) : (
                            <feDisplacementMap
                                in="soft"
                                in2="map"
                                scale={refraction}
                                xChannelSelector="R"
                                yChannelSelector="G"
                                result="bent"
                            />
                        )}
                        <feColorMatrix in="bent" type="saturate" values={String(1 + LIQUID_GLASS.saturation)} result="vivid" />
                        {/* Brightness as a gain, not an offset: an offset lifts black to grey and the glass turns milky */}
                        <feComponentTransfer in="vivid">
                            <feFuncR type="linear" slope={1 + LIQUID_GLASS.brightness * 2} />
                            <feFuncG type="linear" slope={1 + LIQUID_GLASS.brightness * 2} />
                            <feFuncB type="linear" slope={1 + LIQUID_GLASS.brightness * 2} />
                        </feComponentTransfer>
                    </filter>
                </svg>
            )}
            {/* Liquid glass without the filter has no backdrop layer at all: nothing to recompute per frame */}
            {distort && (!liquid || wantRefract === true) && (
                <div className={layer} style={{ backdropFilter: backdrop, WebkitBackdropFilter: backdrop }} />
            )}
            <div
                className={layer}
                style={{ background: tint ?? frostedTint }}
            />
            {liquid && rim && (
                <>
                    {/* Rim: bright where the light hits (top-left), faint on the far side */}
                    <div
                        className={layer}
                        style={{
                            padding: 1,
                            background: light
                                ? 'linear-gradient(135deg, rgba(255,255,255,0.9) 0%, rgba(255,255,255,0.2) 35%, rgba(255,255,255,0.1) 65%, rgba(255,255,255,0.5) 100%)'
                                : `linear-gradient(135deg, rgba(255,255,255,${rimAlpha}) 0%, rgba(255,255,255,0) 35%, rgba(255,255,255,0) 65%, rgba(255,255,255,${rimAlpha / 2}) 100%)`,
                            WebkitMask: 'linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0)',
                            WebkitMaskComposite: 'xor',
                            mask: 'linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0)',
                        }}
                    />
                </>
            )}
        </div>
    )
}
