/** A persona's voice colour: the orb, its glow and its rings all take it. `rgb` is the base colour as channels,
 * for translucent tints. */
export type VoiceColor = { color: string; highlight: string; rgb: string }

export const VOICE_COLORS: VoiceColor[] = [
    { color: '#2852f5', highlight: '#7ec9ff', rgb: '40,82,245' }, // blue
    { color: '#0c9f58', highlight: '#9af5c6', rgb: '12,175,96' }, // emerald
    { color: '#e0790b', highlight: '#ffdc8a', rgb: '240,140,20' }, // amber
    { color: '#7c3aed', highlight: '#d9b8ff', rgb: '140,82,255' }, // violet
    { color: '#e11d5a', highlight: '#ffb0c4', rgb: '240,60,110' }, // rose
]

/** The personas previewed on the landing page, in its order: there each takes the next colour in turn. Listed by
 * name here (and not read from the intro file, which is large) so the signed-in app can give them the same
 * colours; keep it in step with the landing page's preview list. */
const PREVIEW_NAMES = ["Marshall Tate", "London Brewy", "Michael Fischer", "Seth Garbo", "Brian Thomson", "Timothy \"Tim\" Krowning", "Raul Watts", "Patricia \"Trish\" Kowalski"]

const keyOf = (name: string) => name.trim().toLowerCase()
const previewColors = new Map(
    PREVIEW_NAMES.map((name, i) => [keyOf(name), VOICE_COLORS[i % VOICE_COLORS.length]]),
)

/** The colour for a persona by name: the one it has on the landing page if it is previewed there, otherwise
 * one picked from its name, so the same persona always gets the same colour. */
export function voiceColorFor(name: string): VoiceColor {
    const key = keyOf(name)
    const preview = previewColors.get(key)
    if (preview) return preview
    let hash = 0
    for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0
    return VOICE_COLORS[hash % VOICE_COLORS.length]
}
