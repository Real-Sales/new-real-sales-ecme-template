/* ---------------------------------------------------------------------------------------------------------
 * Glass panes: the liquid glass panels currently on screen.
 *
 * The page backdrop (`ShaderArt`) reads this list on every frame and bends its own glow under each pane's
 * edge, so the glow kinks as it crosses a card like light through a thick glass rim. Doing the bend in the
 * backdrop's shader costs the same for one pane as for thirty. The alternative, an SVG `backdrop-filter` on
 * every card, refilters each card on every frame (the backdrop never stops moving) and took the landing page
 * from about 110 fps to under 60.
 * ------------------------------------------------------------------------------------------------------- */

/** Widest bevel, in CSS px, on a large pane. */
const BEVEL_MAX = 72

/** Width of a pane's bending rim in CSS px: about a fifth of its shorter side. */
export function paneBevel(minSide: number) {
    return Math.max(12, Math.min(BEVEL_MAX, minSide * 0.22))
}

/** How far the very edge reaches into the pane for its image, in bevels. */
export const PANE_REACH = 1.5

/** The most panes the backdrop bends at once; the largest on screen win. */
export const PANE_LIMIT = 24

/** Pane element to its corner radius in CSS px. */
export const glassPanes = new Map<HTMLElement, number>()
const listeners = new Set<() => void>()

/** Adds a pane; the returned function removes it. */
export function addGlassPane(element: HTMLElement, radius: number) {
    glassPanes.set(element, radius)
    for (const listener of listeners) listener()
    return () => {
        glassPanes.delete(element)
        for (const listener of listeners) listener()
    }
}

type Seen = (seen: boolean) => void
const watched = new Map<Element, Seen>()
let observer: IntersectionObserver | null = null

/** Tells `seen` when `element` comes on screen or leaves it. One observer serves every pane: the browser goes
 * through all observers on each frame. */
export function watchPane(element: Element, seen: Seen) {
    observer ??= new IntersectionObserver((entries) => {
        for (const entry of entries) watched.get(entry.target)?.(entry.isIntersecting)
    })
    watched.set(element, seen)
    observer.observe(element)
    return () => {
        watched.delete(element)
        observer?.unobserve(element)
    }
}

/** Calls `listener` when a pane is added or removed; the returned function stops it. */
export function onGlassPanes(listener: () => void) {
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
    }
}
