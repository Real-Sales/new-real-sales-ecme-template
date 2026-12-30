import { startTransition, useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import SalesWanaHero from './components/SalesWanaHero'
import NavigationBar from './components/NavigationBar'
import LandingNavSentinel from './components/LandingNavSentinel'
import ProductTour from './components/ProductTour'
import FeatureGrid from './components/FeatureGrid'
import VideoSection from './components/VideoSection'
import DashboardSection from './components/DashboardSection'
import { LaptopClose, LaptopOpen } from './components/LaptopReveal'
import SocialProof from './components/SocialProof'
import PricingSection from './components/PricingSection'
import FAQSection, { landingFaqs } from './components/FAQSection'
import FinalCTA from './components/FinalCTA'
import LandingFooter from './components/LandingFooter'
import IndustriesTeaser from './components/IndustriesTeaser'
import useDarkMode from '@/utils/hooks/useDarkMode'
import { MODE_DARK, MODE_LIGHT } from '@/constants/theme.constant'
import { LandingThemeProvider } from './LandingThemeProvider'
import { useLandingTheme } from './LandingThemeProvider'
import { useAppDispatch } from '@/store'
import { setSchema } from '@/store/slices/theme/themeSlice'
import { getLandingNavScrollOffset, scrollToLandingSection, startSmoothScroll } from './smoothScroll'
import useOffscreenPause from './useOffscreenPause'
import { watchScrollSpeed } from '@/utils/frameBudget'
import Seo from '@/components/shared/Seo'
import ShaderArt from '@/components/ui/shader-art'
import {
    faqPageJsonLd,
    organizationJsonLd,
    seoPages,
    softwareApplicationJsonLd,
    websiteJsonLd,
} from '@/configs/seo.config'
import type { Mode } from '@/@types/theme'

type LandingContentProps = {
    mode: Mode
    toggleMode: () => void
}

/** Everything under the hero, in order. */
const SECTIONS = [
    LaptopOpen,
    ProductTour,
    FeatureGrid,
    VideoSection,
    IndustriesTeaser,
    DashboardSection,
    SocialProof,
    PricingSection,
    FAQSection,
    LaptopClose,
    FinalCTA,
    LandingFooter,
]

/** How many sections come with the first render: all of them when the address points at one (`/#pricing`). */
const sectionsAtFirst = () => (window.location.hash ? SECTIONS.length : 0)

const LandingContent = ({ mode, toggleMode }: LandingContentProps) => {
    const t = useLandingTheme()
    const mainRef = useRef<HTMLElement>(null)
    const [mounted, setMounted] = useState(sectionsAtFirst)
    const complete = mounted >= SECTIONS.length
    useOffscreenPause(mainRef, mounted)

    // The rest of the page is built a section at a time, whenever the browser has a moment to spare. All at
    // once it blocks a slow device for a second or more, just as the hero makes its entrance
    useEffect(() => {
        if (complete) return
        const add = () => startTransition(() => setMounted((count) => count + 1))
        if (!window.requestIdleCallback) {
            const timer = window.setTimeout(add, 60)
            return () => window.clearTimeout(timer)
        }
        const idle = window.requestIdleCallback(add, { timeout: 400 })
        return () => window.cancelIdleCallback(idle)
    }, [mounted, complete])

    return (
        <main
            ref={mainRef}
            className="relative isolate overflow-x-clip w-full min-h-screen transition-colors duration-300"
            style={{
                backgroundColor: t.bg,
                color: t.text,
                fontFamily:
                    "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
            }}
        >
            {/* Living backdrop for the whole page: fixed to the viewport, behind every section */}
            <ShaderArt
                className="pointer-events-none fixed inset-0 -z-10"
                scrolls
                colors={{ base: t.bg, accent: t.accent, ink: t.text }}
                intensity={t.isLight ? 0.27 : 0.115}
                ambient={t.isLight ? 0.06 : 0.035}
                speed={0.6}
                scale={1.4}
                interactive={false}
            />
            <LandingNavSentinel />
            <NavigationBar mode={mode} toggleMode={toggleMode} />
            <SalesWanaHero />
            {SECTIONS.slice(0, mounted).map((Section, i) => (
                <Section key={i} />
            ))}
            {/* Holds the page's length meanwhile, so a refresh further down returns to the same place */}
            {!complete && <div aria-hidden="true" style={{ height: '1000vh' }} />}
        </main>
    )
}

const Landing = () => {
    const [isDark, setMode] = useDarkMode()
    const mode = isDark ? MODE_DARK : MODE_LIGHT
    const dispatch = useAppDispatch()
    const location = useLocation()

    const toggleMode = () => {
        setMode(mode === MODE_LIGHT ? MODE_DARK : MODE_LIGHT)
    }

    useEffect(() => {
        dispatch(setSchema('green'))
    }, [dispatch])

    useEffect(() => {
        const padding = `${getLandingNavScrollOffset()}px`
        document.documentElement.style.scrollPaddingTop = padding
        return () => {
            document.documentElement.style.scrollPaddingTop = ''
        }
    }, [])

    useEffect(() => {
        if (!location.hash) return

        const id = location.hash.slice(1)
        const scrollToHash = () => {
            const el = document.getElementById(id)
            if (el) scrollToLandingSection(el)
        }

        const timer = window.setTimeout(scrollToHash, 150)
        return () => window.clearTimeout(timer)
    }, [location.pathname, location.hash])

    useEffect(() => {
        const prefersReducedMotion = window.matchMedia(
            '(prefers-reduced-motion: reduce)',
        ).matches
        // Touch screens already scroll smoothly; Lenis there only adds per-frame scroll reads
        const isTouch = window.matchMedia('(pointer: coarse)').matches
        if (prefersReducedMotion || isTouch) return

        return startSmoothScroll()
    }, [])

    useEffect(() => watchScrollSpeed(), [])

    const pageSeo =
        location.pathname === '/' ? seoPages.home : seoPages.landing

    return (
        <LandingThemeProvider mode={mode}>
            <Seo
                {...pageSeo}
                jsonLd={[
                    organizationJsonLd(),
                    websiteJsonLd(),
                    softwareApplicationJsonLd(),
                    faqPageJsonLd(landingFaqs),
                ]}
            />
            <LandingContent mode={mode} toggleMode={toggleMode} />
        </LandingThemeProvider>
    )
}

export default Landing
