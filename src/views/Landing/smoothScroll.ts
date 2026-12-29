import Lenis from 'lenis'

let lenisInstance: Lenis | null = null
let wakeLenis: () => void = () => {}

/** Fallback when the nav node is not measurable yet */
export const LANDING_SECTION_SCROLL_MARGIN = 128

export const setLenis = (instance: Lenis | null) => {
    lenisInstance = instance
}

/** The smooth scroller, ready for a `scrollTo`. */
export const getLenis = () => {
    wakeLenis()
    return lenisInstance
}

/** Stops Lenis from adding and removing its state classes on `<html>` at each scroll start and stop. No style here
 * uses them, and the typography plugin's `[class~="not-prose"] *` rules make the browser restyle every element
 * of the page whenever a class on `<html>` changes: a visible hitch on slower devices. */
export function keepRootClasses(lenis: Lenis) {
    ;(lenis as unknown as { updateClassName: () => void }).updateClassName = () => {}
}

/** Smooth wheel scrolling for the page. Its frame loop runs only while there is a scroll to smooth, so a page
 * at rest asks nothing of the browser. Returns the clean-up. */
export function startSmoothScroll() {
    const lenis = new Lenis({
        duration: 1.15,
        easing: (t: number) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
        smoothWheel: true,
        wheelMultiplier: 1,
        touchMultiplier: 1.5,
    })
    keepRootClasses(lenis)
    let frame = 0
    let until = 0
    const run = (time: number) => {
        lenis.raf(time)
        if (lenis.isScrolling === 'smooth') until = time + 200
        frame = time < until ? requestAnimationFrame(run) : 0
    }
    wakeLenis = () => {
        const now = performance.now()
        until = now + 200
        if (frame) return
        // Brings its clock up to now, or the first step would take in all the time spent asleep
        lenis.raf(now)
        frame = requestAnimationFrame(run)
    }
    // Before Lenis's own wheel handler, which starts the scroll
    window.addEventListener('wheel', wakeLenis, { capture: true, passive: true })
    setLenis(lenis)

    return () => {
        window.removeEventListener('wheel', wakeLenis, { capture: true })
        cancelAnimationFrame(frame)
        wakeLenis = () => {}
        setLenis(null)
        lenis.destroy()
    }
}

/** Height of fixed landing nav + breathing room so section headings are not clipped */
export function getLandingNavScrollOffset(): number {
    if (typeof document === 'undefined') {
        return LANDING_SECTION_SCROLL_MARGIN
    }

    const nav = document.querySelector('[data-landing-nav]')
    if (!nav) {
        return LANDING_SECTION_SCROLL_MARGIN
    }

    return Math.ceil(nav.getBoundingClientRect().height + 40)
}

export function scrollToLandingSection(el: HTMLElement) {
    // Lenis `offset` matches CSS scroll-padding-top (positive = room below fixed nav)
    const offset = getLandingNavScrollOffset()
    const lenis = getLenis()

    if (lenis) {
        lenis.scrollTo(el, { offset, duration: 1.4 })
        return
    }

    const top = el.getBoundingClientRect().top + window.scrollY - offset
    window.scrollTo({ top, behavior: 'smooth' })
}

export type { Lenis }
