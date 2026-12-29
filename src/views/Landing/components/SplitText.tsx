import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'

interface SplitTextProps {
    text: string
    className?: string
    /** Time between two letters, ms. */
    delay?: number
    /** Time each letter takes, seconds. 0 shows the text at once. */
    duration?: number
    /** How far below its place each letter starts, px. */
    distance?: number
    textAlign?: CSSProperties['textAlign']
    style?: CSSProperties
}

/** GSAP's `power3.out` as a CSS curve. */
const EASE = 'cubic-bezier(0.165, 0.84, 0.44, 1)'
/** Longest wait for the web font, ms: after that the headline starts in the fallback font. */
const FONT_WAIT = 700

/** A headline whose letters rise into place one after another.
 * The letters move with the Web Animations API on transform and opacity only, so the browser runs them apart
 * from the page's scripts: they stay smooth while the rest of the page is still loading. */
const SplitText = ({
    text,
    className = '',
    delay = 50,
    duration = 1.25,
    distance = 40,
    textAlign = 'center',
    style,
}: SplitTextProps) => {
    const ref = useRef<HTMLDivElement>(null)
    const [ready, setReady] = useState(() => document.fonts.status === 'loaded')

    useEffect(() => {
        if (ready) return
        let alive = true
        const start = () => {
            if (alive) setReady(true)
        }
        document.fonts.ready.then(start)
        const timer = window.setTimeout(start, FONT_WAIT)
        return () => {
            alive = false
            window.clearTimeout(timer)
        }
    }, [ready])

    useLayoutEffect(() => {
        const root = ref.current
        if (!root || !ready || !duration) return
        const letters = [...root.querySelectorAll<HTMLElement>('[data-letter]')]
        const animations = letters.map((letter, i) =>
            letter.animate(
                [
                    { opacity: 0, transform: `translate3d(0, ${distance}px, 0)` },
                    { opacity: 1, transform: 'translate3d(0, 0, 0)' },
                ],
                { delay: i * delay, duration: duration * 1000, easing: EASE, fill: 'backwards' },
            ),
        )
        return () => animations.forEach((animation) => animation.cancel())
    }, [ready, text, delay, duration, distance])

    let index = 0
    return (
        <div
            ref={ref}
            className={`split-parent ${className}`}
            style={{
                textAlign,
                overflow: 'hidden',
                display: 'inline-block',
                whiteSpace: 'normal',
                wordWrap: 'break-word',
                ...style,
                // Not shown before its entrance, or it would flash up, vanish and then animate in
                visibility: ready || !duration ? undefined : 'hidden',
            }}
        >
            <span className="sr-only">{text}</span>
            {text.split(' ').map((word, w) => (
                <span key={w} aria-hidden="true">
                    {w > 0 && ' '}
                    <span className="inline-block whitespace-nowrap">
                        {[...word].map((letter) => (
                            <span key={index++} data-letter className="inline-block">
                                {letter}
                            </span>
                        ))}
                    </span>
                </span>
            ))}
        </div>
    )
}

export default SplitText
