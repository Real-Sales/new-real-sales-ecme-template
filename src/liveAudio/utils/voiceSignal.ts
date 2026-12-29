/**
 * The voice as it is right now: how loud, and at what pitch.
 *
 * Read from the raw waveform, not from the analyser's frequency bars: those are averaged over time (the
 * analysers here smooth by 0.95, about a third of a second), so they trail behind the syllables.
 */
export type VoiceSignal = {
    /** Loudness of the last few hundredths of a second (root mean square, 0..1). */
    level: number
    /** Pitch in Hz, or 0 when no clear pitch is heard (silence, breath, consonants). */
    pitch: number
}

export const SILENT: VoiceSignal = { level: 0, pitch: 0 }

const buffers = new WeakMap<AnalyserNode, Float32Array<ArrayBuffer>>()

/** Below this loudness nothing is treated as voice. */
const FLOOR = 0.012
/** The range a speaking voice's pitch falls in, Hz. */
const LOWEST = 75
const HIGHEST = 400
/** How much of the wave has to repeat at the found pitch for it to count. */
const CLEAR = 0.45

export function readVoice(analyser: AnalyserNode, sampleRate: number): VoiceSignal {
    let wave = buffers.get(analyser)
    if (!wave || wave.length !== analyser.fftSize) {
        wave = new Float32Array(analyser.fftSize)
        buffers.set(analyser, wave)
    }
    analyser.getFloatTimeDomainData(wave)
    const size = wave.length

    // Loudness: the newest 30 ms or so
    const recent = Math.min(size, Math.round(sampleRate * 0.03))
    let power = 0
    for (let i = size - recent; i < size; i++) power += wave[i] * wave[i]
    const level = Math.sqrt(power / recent)
    if (level < FLOOR) return { level, pitch: 0 }

    // Pitch: the delay at which the wave best matches itself. Every `step`-th sample is enough for a voice.
    const step = Math.max(1, Math.round(sampleRate / 12000))
    const shortest = Math.floor(sampleRate / HIGHEST)
    const longest = Math.min(Math.floor(sampleRate / LOWEST), size >> 1)
    const span = size - longest
    let energy = 0
    for (let i = 0; i < span; i += step) energy += wave[i] * wave[i]
    if (energy <= 0) return { level, pitch: 0 }
    const match: number[] = []
    let best = 0
    for (let lag = shortest; lag <= longest; lag += step) {
        let sum = 0
        for (let i = 0; i < span; i += step) sum += wave[i] * wave[i + lag]
        match.push(sum)
        if (sum > best) best = sum
    }
    if (best / energy <= CLEAR) return { level, pitch: 0 }
    // A wave matches itself just as well two or three periods later: the first strong match is the pitch,
    // a later one would read an octave too low
    for (let i = 1; i < match.length - 1; i++) {
        if (match[i] >= 0.9 * best && match[i] >= match[i - 1] && match[i] >= match[i + 1])
            return { level, pitch: sampleRate / (shortest + i * step) }
    }
    return { level, pitch: 0 }
}
