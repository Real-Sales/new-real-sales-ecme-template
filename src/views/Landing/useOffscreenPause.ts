import { useEffect, type RefObject } from 'react'

const endless = (animation: Animation) => animation.effect?.getTiming().iterations === Infinity

/** Holds the endless animations of the page's sections while they are well away from the screen. The browser
 * would otherwise keep working all of them out, on every frame, for nobody to see. They carry on from where they
 * were as the section comes near. The animations are paused one by one and not with a stylesheet rule, which
 * would restyle the whole section just as it scrolls in. `count` is the number of sections, to pick up new ones. */
export default function useOffscreenPause(ref: RefObject<HTMLElement | null>, count: number) {
    useEffect(() => {
        const root = ref.current
        if (!root) return
        const held = new Map<Element, Animation[]>()
        const release = (section: Element) => {
            held.get(section)?.forEach((animation) => {
                // Gone since, if its element was removed
                if (animation.playState === 'paused') animation.play()
            })
            held.delete(section)
        }
        const observer = new IntersectionObserver(
            (entries) => {
                for (const { isIntersecting, target } of entries) {
                    release(target)
                    if (isIntersecting) continue
                    const running = target.getAnimations({ subtree: true }).filter((a) => a.playState === 'running' && endless(a))
                    running.forEach((animation) => animation.pause())
                    held.set(target, running)
                }
            },
            { rootMargin: '200px 0px' },
        )
        for (const section of root.children) if (section.matches('section, footer')) observer.observe(section)
        return () => {
            observer.disconnect()
            ;[...held.keys()].forEach(release)
        }
    }, [ref, count])
}
