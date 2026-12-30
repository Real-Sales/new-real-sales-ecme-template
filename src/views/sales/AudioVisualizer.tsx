import React, { useRef, useState, useEffect, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import AppPremium from '@/components/layouts/PostLoginLayout/components/AppPremium';
import SignalOrb from '@/components/reactbits/SignalOrb';

import { voiceColorFor } from '@/utils/personaVoice';
import { motion, AnimatePresence } from 'framer-motion';
import { useLocation, useParams, useNavigate } from 'react-router-dom';
import { HiStop, HiPaperAirplane, HiPaperClip, HiLightBulb, HiChevronLeft, HiChevronRight, HiChatBubbleLeftRight, HiChevronDown } from 'react-icons/hi2';
import '@/liveAudio/GdmLiveAudio';
import { getRangeVolumeFromAnalyser } from '@/liveAudio/utils/frequencyRange';
import { readVoice, SILENT, type VoiceSignal } from '@/liveAudio/utils/voiceSignal';
import {
  apiStoreSessionMessagesBatch,
  flushSessionMessagesBatchKeepalive,
} from '@/services/SessionService';
import { apiGetGeminiEphemeralToken } from '@/services/GeminiService';
import type { ChatHistoryItem } from '@/services/GeminiService';
import type { AudioVizSessionState } from '@/utils/audioVizSessionState';
import ConfirmDialog from '@/components/shared/ConfirmDialog';
import Loading from '@/components/shared/Loading';
import ScrollBar from '@/components/ui/ScrollBar';
import useResponsive from '@/utils/hooks/useResponsive';
import { toast, Notification, Tooltip } from '@/components/ui';
import { useAppSelector, useAppDispatch } from '@/store/hook';
import { invalidateSalesRepDashboard } from '@/views/sales/ScenarioList/store/scenarioLibrarySlice';
import { invalidatePerformanceData } from '@/store/slices/performance';
import { invalidateLeaderboard } from '@/views/sales/Leaderboard/store/leaderboardSlice';
import { invalidateTeamScenariosDashboardCache } from '@/services/TeamService';
import { getApiErrorMessage } from '@/utils/getApiErrorMessage';

// --- 1. Audio Analyzer Hook ---
const useAudioAnalyzer = () => {
  const [context, setContext] = useState<{ ctx: AudioContext, source: MediaStreamAudioSourceNode, stream: MediaStream } | null>(null);
  const analyzerRef = useRef<AnalyserNode | null>(null);
  const dataArrayRef = useRef<Uint8Array | null>(null);

  const startAudio = async () => {
    if (context) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      const AudioContext = window.AudioContext || (window as any).webkitAudioContext;
      const ctx = new AudioContext();
      const analyzer = ctx.createAnalyser();
      const source = ctx.createMediaStreamSource(stream);

      analyzer.fftSize = 2048;
      analyzer.smoothingTimeConstant = 0.95;
      
      source.connect(analyzer);
      
      const bufferLength = analyzer.frequencyBinCount;
      const dataArray = new Uint8Array(bufferLength);

      analyzerRef.current = analyzer;
      dataArrayRef.current = dataArray;
      setContext({ ctx, source, stream });
    } catch (err) {
      console.error("Audio Init Failed:", err);
    }
  };

  const stopAudio = useCallback(() => {
    if (!context) return;
    try { context.source.disconnect(); } catch { /* ignore */ }
    context.stream.getTracks().forEach(t => t.stop());
    try { context.ctx.close(); } catch { /* ignore */ }
    analyzerRef.current = null;
    dataArrayRef.current = null;
    setContext(null);
  }, [context]);

  const getMicRangeVolume = useCallback(
    (minHz: number, maxHz: number) => {
      if (!analyzerRef.current || !dataArrayRef.current || !context) return 0;
      return getRangeVolumeFromAnalyser(
        analyzerRef.current,
        dataArrayRef.current,
        context.ctx.sampleRate,
        minHz,
        maxHz,
      );
    },
    [context],
  );

  const getMicVoice = useCallback(
    (): VoiceSignal => (analyzerRef.current && context ? readVoice(analyzerRef.current, context.ctx.sampleRate) : SILENT),
    [context],
  );

  return { startAudio, stopAudio, getMicRangeVolume, getMicVoice, isReady: !!context };
};

// --- 2. Voice orb visualizer ---
// The voice level above which the persona counts as speaking, the one below which it stops, and how long (ms)
// a quiet gap has to last before it does
const ORB_LOUD = 0.14;
const ORB_QUIET = 0.06;
const ORB_HOLD = 320;
// Raw loudness below which the line counts as silent, and the least the 'recent loudest' may fall to
const ORB_GATE = 0.015;
const ORB_PEAK_FLOOR = 0.07;

/** The landing page's orb in place of a portrait: rolling while the AI thinks, rippling with the live audio
 * (microphone and AI voice together) while anyone speaks, listening while the microphone is open, still at rest. */
const CircularAvatarVisualizer = ({
  analyzer,
  isMicActive,
  isAiThinking = false,
  name,
  role,
}: {
  analyzer?: { getRangeVolume: (min: number, max: number) => number, getVoice?: () => VoiceSignal },
  isMicActive: boolean,
  isAiThinking?: boolean,
  avatar?: string,
  name: string,
  role: string
}) => {
  // Each persona has its own colour, the same one as on the landing page; the rings and the glow take it too
  const ORB = useMemo(() => voiceColorFor(name), [name]);
  const [phase, setPhase] = useState<'idle' | 'listening' | 'thinking' | 'speaking'>('idle');
  const glow = useRef<HTMLDivElement>(null);
  // The loop below reads these, so the voice moves the orb and its glow on every frame without re-rendering
  const live = useRef({ analyzer, isMicActive, isAiThinking, level: 0, loud: false, pace: 1 });
  live.current.analyzer = analyzer;
  live.current.isMicActive = isMicActive;
  live.current.isAiThinking = isAiThinking;
  const levelSource = useCallback(() => (live.current.loud ? live.current.level : undefined), []);
  const paceSource = useCallback(() => live.current.pace, []);

  useEffect(() => {
    let raf = 0;
    let smooth = 0;
    let shine = 0.25;
    let heard = 0;
    let previous = 0;
    let peak = ORB_PEAK_FLOOR;
    let usual = 0;
    let tone = 1;
    const tick = (now: number) => {
      const state = live.current;
      // Per-second rates, so the motion is the same on a 60 Hz and a 144 Hz screen
      const dt = previous ? Math.min(0.05, (now - previous) / 1000) : 0.016;
      previous = now;
      const voice = state.analyzer?.getVoice?.() ?? SILENT;
      // Loudness is measured against the loudest this voice has recently been, so a quiet and a loud speaker
      // both use the orb's whole range; the peak fades slowly and never drops into the room's noise
      peak = Math.max(voice.level, peak * Math.exp(-dt * 0.3), ORB_PEAK_FLOOR);
      const raw = voice.level > ORB_GATE ? Math.min(1, Math.pow(voice.level / peak, 0.75)) : 0;
      // Follows the rise and fall of words and phrases, not each syllable: quicker than that reads as jitter
      smooth += (raw - smooth) * (1 - Math.exp(-dt * (raw > smooth ? 14 : 5)));
      // Pitch against this voice's own usual pitch: a rising voice quickens the orb, a falling one slows it
      if (voice.pitch) {
        usual = usual ? usual + (voice.pitch - usual) * (1 - Math.exp(-dt * 0.6)) : voice.pitch;
        // A jump of an octave or more is a mis-reading, not the voice
        const ratio = voice.pitch / usual;
        if (ratio > 0.55 && ratio < 1.8) tone += (ratio - tone) * (1 - Math.exp(-dt * 5));
      } else tone += (1 - tone) * (1 - Math.exp(-dt * 4));
      const lift = Math.min(1.45, Math.max(0.75, 1 + (tone - 1) * 1.5));
      // The pace itself eases towards its target, so the motion speeds up and slows down without a jerk
      state.pace += ((state.loud ? lift * (0.85 + 0.55 * smooth) : 1) - state.pace) * (1 - Math.exp(-dt * 4));
      state.level = smooth;
      // Speaking starts above one level and ends below a lower one, after a short hold: the gaps between words
      // no longer flip the orb between its speaking and thinking motions
      if (smooth > ORB_LOUD) {
        state.loud = true;
        heard = now;
      } else if (smooth < ORB_QUIET && now - heard > ORB_HOLD) state.loud = false;
      const next = state.loud ? 'speaking' : state.isAiThinking ? 'thinking' : state.isMicActive ? 'listening' : 'idle';
      setPhase(next);
      // The glow: steady and breathing a little while listening, swelling with the voice while speaking
      const target =
        next === 'speaking' ? 0.6 + smooth * 0.4
        : next === 'listening' ? 0.58 + 0.08 * Math.sin(now / 520)
        : next === 'thinking' ? 0.42
        : 0.25;
      shine += (target - shine) * (1 - Math.exp(-dt * 9));
      if (glow.current) {
        glow.current.style.opacity = shine.toFixed(3);
        glow.current.style.transform = `scale(${(1 + smooth * 0.1).toFixed(3)})`;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div className="relative w-full h-full flex items-center justify-center overflow-hidden">
      {/* Ripples + orb + labels shift up together so the rings stay locked to the orb */}
      <div className="absolute inset-0 flex items-center justify-center -translate-y-[15px]">
        {/* Rings spreading out from the orb's edge (the orb fills 84% of its 260px box), in the orb's own colour */}
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-0">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={`bg-ripple-${i}`}
              className="animate-orb-ripple absolute w-[218px] h-[218px] rounded-full border"
              style={{ borderColor: `rgba(${ORB.rgb},0.4)`, animationDelay: `${i * 2}s` }}
            />
          ))}
        </div>

        {/* The orb stays visually centred; name and role sit above with extra breathing room */}
        <div className="relative z-10 flex items-center justify-center">
          <div className="absolute left-1/2 -translate-x-1/2 bottom-[calc(100%+2.75rem)] flex w-full max-w-lg flex-col items-center px-4 text-center">
            <h2 className="text-[28px] font-extrabold text-gray-900 dark:text-gray-50 tracking-tight">{name}</h2>
            <p className="text-[15px] font-medium text-gray-600 dark:text-gray-400 mt-1 whitespace-nowrap text-center">{role}</p>
          </div>

          <div className="relative flex items-center justify-center">
            {/* A soft glow of the orb's colour that swells with the voice (a gradient: no live blur) */}
            <div
              aria-hidden="true"
              ref={glow}
              className="pointer-events-none absolute h-[460px] w-[460px] rounded-full will-change-[opacity,transform]"
              style={{
                // Brightest just outside the orb's edge (47% of the way out), fading to nothing
                background: `radial-gradient(circle closest-side, rgba(${ORB.rgb},0.5) 0%, rgba(${ORB.rgb},0.46) 44%, rgba(${ORB.rgb},0.24) 58%, rgba(${ORB.rgb},0.08) 78%, transparent 100%)`,
                opacity: 0.25,
              }}
            />
            <SignalOrb
              state={phase}
              levelSource={levelSource}
              paceSource={paceSource}
              smooth
              size={260}
              // At rest the orb's own motion is almost still, so it is sped up to keep the colours drifting inside it
              speed={phase === 'idle' ? 5 : 1.3}
              color={ORB.color}
              highlight={ORB.highlight}
              followPointer={false}
              ariaLabel={`${name}, ${phase}`}
              className="relative z-10"
            />
          </div>
        </div>
      </div>

    </div>
  );
};

// --- 3. Types for Chat Interface ---
interface Message {
  id: string
  role: 'user' | 'assistant'
  content: string
  timestamp: Date
  finished?: boolean
  synced?: boolean
}

interface Hint {
  id: number
  category: 'what' | 'how'
  title: string
  suggestion: string
}

const AVAILABLE_HINTS: Hint[] = [
  { id: 1, category: 'what', title: 'Opening Questions', suggestion: 'Start with: "Can you walk me through your current sales process?" This helps establish context and builds rapport.' },
  { id: 2, category: 'how', title: 'Active Listening', suggestion: 'Pause after they speak, then say: "So if I understand correctly..." This shows engagement and ensures clarity.' },
  { id: 3, category: 'what', title: 'Pain Point Discovery', suggestion: 'Ask: "What challenges are you facing with your current solution?" Focus on their problems, not your product.' },
];

const SESSION_DURATION = 1800;

/** Minimum finished user/assistant lines in the transcript before POST /performance-reports/ can succeed meaningfully. */
const MIN_TRANSCRIPT_MESSAGES_FOR_REPORT = 5;

function countFinishedTranscriptMessages(msgs: Message[]): number {
  return msgs.filter((m) => m.finished === true && m.content.trim().length > 0).length;
}

/** Track sizes for the main / side column split (`gridTemplateColumns`). */
const CHAT_PANEL_VIS_FR = 13;
const CHAT_PANEL_SIDE_FR = 7;
let _msgIdCounter = 0;
const nextMsgId = () => `${Date.now()}_${++_msgIdCounter}`;

const audioVizSessionMetaKey = (sessionId: string) => `audio_viz_meta_${sessionId}`;

function formatMessageContentHtml(content: string) {
  let formatted = content.replace(
    /\*\*(.*?)\*\*/g,
    '<strong class="font-semibold text-gray-900 dark:text-white">$1</strong>',
  );
  formatted = formatted.replace(
    /`(.*?)`/g,
    '<code class="px-2 py-0.5 rounded-lg bg-gray-200/90 dark:bg-gray-800/80 text-primary font-mono text-sm">$1</code>',
  );
  return formatted;
}

// --- 4. Main Component with Chat Interface ---
export default function InteractiveVisualizerSession() {
  const location = useLocation();
  const { sessionId } = useParams<{ sessionId: string }>();
  const navigateTo = useNavigate();
  const dispatch = useAppDispatch();
  const direction = useAppSelector((state) => state.theme.direction);

  const sessionData = useMemo(() => {
    const fromState = location.state as Record<string, unknown> | null | undefined;
    let resolved: AudioVizSessionState | null = null;
    if (fromState && typeof fromState === 'object' && (fromState as { persona?: unknown }).persona) {
      resolved = fromState as AudioVizSessionState;
    } else if (sessionId) {
      try {
        const raw = sessionStorage.getItem(audioVizSessionMetaKey(sessionId));
        if (raw) {
          const parsed = JSON.parse(raw) as AudioVizSessionState;
          if (parsed?.persona) resolved = parsed;
        }
      } catch {
        /* ignore */
      }
    }
    if (!resolved && fromState && typeof fromState === 'object') {
      resolved = fromState as AudioVizSessionState;
    }
    return resolved;
  }, [location.state, sessionId]);

  useEffect(() => {
    if (!sessionId || !sessionData?.persona) return;
    try {
      sessionStorage.setItem(audioVizSessionMetaKey(sessionId), JSON.stringify(sessionData));
    } catch {
      /* ignore */
    }
  }, [sessionId, sessionData]);

  const { startAudio, stopAudio, getMicRangeVolume, getMicVoice, isReady } = useAudioAnalyzer();
  const liveAudioRef = useRef<any>(null);

  // --- Live audio analyser bridge (mic + Gemini output) so the swirl can react ---
  const geminiAnalyserRef = useRef<AnalyserNode | null>(null);
  const geminiDataArrayRef = useRef<Uint8Array | null>(null);
  const geminiSampleRateRef = useRef(24000);

  const syncGeminiAnalyserFromElement = useCallback(() => {
    const el = liveAudioRef.current;
    const got = el?.getGeminiOutputAnalyser?.();
    if (got?.analyser && got.analyser.context.state !== 'closed') {
      if (geminiAnalyserRef.current !== got.analyser) {
        geminiAnalyserRef.current = got.analyser;
        geminiDataArrayRef.current = new Uint8Array(got.analyser.frequencyBinCount);
      }
      geminiSampleRateRef.current = got.sampleRate;
    }
  }, []);

  useEffect(() => {
    syncGeminiAnalyserFromElement();
    const onSessionOpened = () => syncGeminiAnalyserFromElement();
    window.addEventListener('liveAudioSessionOpened', onSessionOpened);
    return () => window.removeEventListener('liveAudioSessionOpened', onSessionOpened);
  }, [syncGeminiAnalyserFromElement]);

  useEffect(() => {
    const clear = () => {
      geminiAnalyserRef.current = null;
      geminiDataArrayRef.current = null;
    };
    window.addEventListener('liveAudioGeminiAnalyserEnded', clear);
    return () => window.removeEventListener('liveAudioGeminiAnalyserEnded', clear);
  }, []);

  /** Returns max(mic, gemini-output) so the swirl reacts to both speakers. */
  const getRangeVolume = useCallback(
    (minHz: number, maxHz: number) => {
      const micLevel = getMicRangeVolume(minHz, maxHz);

      let geminiLevel = 0;
      let g = geminiAnalyserRef.current;
      let buf = geminiDataArrayRef.current;
      if (!g || !buf || g.context.state === 'closed') {
        syncGeminiAnalyserFromElement();
      }
      g = geminiAnalyserRef.current;
      buf = geminiDataArrayRef.current;
      if (g && buf && g.context.state !== 'closed') {
        try {
          geminiLevel = getRangeVolumeFromAnalyser(g, buf, geminiSampleRateRef.current, minHz, maxHz);
        } catch {
          /* ignore */
        }
      }
      return Math.max(micLevel, geminiLevel);
    },
    [getMicRangeVolume, syncGeminiAnalyserFromElement],
  );

  /** Loudness and pitch of whoever is speaking right now (the louder of the mic and the persona's voice). */
  const getVoice = useCallback((): VoiceSignal => {
    const mic = getMicVoice();
    let g = geminiAnalyserRef.current;
    if (!g || g.context.state === 'closed') {
      syncGeminiAnalyserFromElement();
      g = geminiAnalyserRef.current;
    }
    if (!g || g.context.state === 'closed') return mic;
    try {
      const persona = readVoice(g, geminiSampleRateRef.current);
      return persona.level >= mic.level ? persona : mic;
    } catch {
      return mic;
    }
  }, [getMicVoice, syncGeminiAnalyserFromElement]);

  const orbAnalyzer = useMemo(() => ({ getRangeVolume, getVoice }), [getRangeVolume, getVoice]);

  const storageKey = (base: string) => sessionId ? `${base}_${sessionId}` : base;

  const [isMicActive, setIsMicActive] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [inputValue, setInputValue] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  // Phones: the orb gets the whole screen and the chat opens over it as a sheet, so it starts closed
  const isPhone = useResponsive().smaller.md;
  const [isChatPanelOpen, setIsChatPanelOpen] = useState(
    () => typeof window === 'undefined' || window.matchMedia('(min-width: 768px)').matches,
  );
  const [tokenReady, setTokenReady] = useState(false);
  const [hasBackendHistory, setHasBackendHistory] = useState(false);
  const personaMode = useMemo(() => {
    const m = sessionData?.mode;
    return typeof m === 'string' && m
      ? m.charAt(0).toUpperCase() + m.slice(1)
      : 'Discovering';
  }, [sessionData?.mode]);
  
  const [timeLeft, setTimeLeft] = useState(() => {
    const stored = sessionStorage.getItem(storageKey('session_start_timestamp'));
    if (stored) {
      const elapsed = Math.floor((Date.now() - Number(stored)) / 1000);
      return Math.max(0, SESSION_DURATION - elapsed);
    }
    return SESSION_DURATION;
  });
  
  const userName = sessionData?.persona?.name || '—';
  const userRole = sessionData?.persona?.role || '—';
  const userAvatar = sessionData?.persona?.avatar;

  const [hints, setHints] = useState<Hint[]>(AVAILABLE_HINTS);
  const [currentHintIndex, setCurrentHintIndex] = useState(0);
  const [viewedHints, setViewedHints] = useState<number[]>([]);
  const [showHints, setShowHints] = useState(false);
  const [sessionStarted, setSessionStarted] = useState(false);
  const [showLeaveConfirm, setShowLeaveConfirm] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const historyPushedRef = useRef(false);
  const syncingPairKeyRef = useRef<string | null>(null);
  const messagesRef = useRef<Message[]>([]);
  const sessionIdRef = useRef<string | undefined>(sessionId);

  useEffect(() => { messagesRef.current = messages; }, [messages]);
  useEffect(() => { sessionIdRef.current = sessionId; }, [sessionId]);

  // Persist in-progress assistant reply
  useEffect(() => {
    const onPageHide = () => {
      const sid = sessionIdRef.current;
      if (!sid) return;
      const msgs = messagesRef.current;
      for (let i = 0; i < msgs.length - 1; i++) {
        const a = msgs[i];
        const b = msgs[i + 1];
        if (a.role === 'user' && a.finished && !a.synced && b.role === 'assistant' && !b.synced && b.content.trim()) {
          flushSessionMessagesBatchKeepalive(sid, [
            { role: 'human', content: a.content },
            { role: 'assistant', content: b.content },
          ]);
          return;
        }
      }
    };
    window.addEventListener('pagehide', onPageHide, { capture: true });
    return () => window.removeEventListener('pagehide', onPageHide, true);
  }, []);

  // Fetch token
  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await apiGetGeminiEphemeralToken(sessionId);
        if (cancelled) return;
        if (res.chat_history?.length) {
          setHasBackendHistory(true);
          const restored: Message[] = res.chat_history.map((m: ChatHistoryItem, i: number) => ({
            id: `history_${i}`,
            role: m.role === 'human' ? 'user' as const : 'assistant' as const,
            content: m.content,
            timestamp: new Date(),
            finished: true,
            synced: true,
          }));
          setMessages(restored);
        }
        if (!cancelled) setTokenReady(true);
      } catch (err) {
        console.error('Failed to prefetch ephemeral token:', err);
        if (cancelled) return;
        const message = getApiErrorMessage(err, 'Failed to start session.');
        const isCreditsError = /credit/i.test(message);
        toast.push(
          <Notification
            title={isCreditsError ? 'No credits remaining' : 'Error'}
            type={isCreditsError ? 'warning' : 'danger'}
          >
            {message}
          </Notification>,
        );
        if (isCreditsError) {
          navigateTo('/assigned-scenarios');
          return;
        }
        if (!cancelled) setTokenReady(true);
      }
    })();
    return () => { cancelled = true; };
  }, [sessionId]);

  // Timer
  useEffect(() => {
    if (!sessionStarted) return;
    const startTs = sessionStorage.getItem(storageKey('session_start_timestamp'));
    if (!startTs) return;
    const origin = Number(startTs);
    const timer = setInterval(() => {
      const elapsed = Math.floor((Date.now() - origin) / 1000);
      const remaining = Math.max(0, SESSION_DURATION - elapsed);
      setTimeLeft(remaining);
      if (remaining <= 0) {
        clearInterval(timer);
        finishSession({ timerExpired: true });
      }
    }, 1000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionStarted]);

  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };
  useEffect(() => { scrollToBottom(); }, [messages]);

  useEffect(() => {
    sessionStorage.setItem(storageKey('session_started'), String(sessionStarted));
  }, [sessionStarted]);

  // Transcripts
  useEffect(() => {
    const handleOutput = (e: Event) => {
      const { text, finished } = (e as CustomEvent<{ text: string; finished: boolean }>).detail;
      if (!text) return;
      // First chunk of assistant output -> AI started speaking, exit "thinking" state.
      setIsGenerating(false);
      setMessages(prev => {
        const last = prev[prev.length - 1];
        if (last?.role === 'assistant' && !last.finished) {
          return [...prev.slice(0, -1), { ...last, content: last.content + text, finished }];
        }
        return [...prev, { id: nextMsgId(), role: 'assistant', content: text, timestamp: new Date(), finished }];
      });
    };

    const handleInput = (e: Event) => {
      const { text, finished } = (e as CustomEvent<{ text: string; finished: boolean }>).detail;
      if (!text) return;
      // User just finished speaking (mic) -> AI is about to think.
      if (finished) setIsGenerating(true);
      setMessages(prev => {
        const last = prev[prev.length - 1];
        if (last?.role === 'user' && !last.finished) {
          return [...prev.slice(0, -1), { ...last, content: last.content + text, finished }];
        }
        return [...prev, { id: nextMsgId(), role: 'user', content: text, timestamp: new Date(), finished }];
      });
    };

    window.addEventListener('liveAudioOutputTranscript', handleOutput);
    window.addEventListener('liveAudioInputTranscript', handleInput);
    return () => {
      window.removeEventListener('liveAudioOutputTranscript', handleOutput);
      window.removeEventListener('liveAudioInputTranscript', handleInput);
    };
  }, []);

  useEffect(() => {
    const handler = () => {
      // AI was interrupted before/while speaking - drop "thinking" state.
      setIsGenerating(false);
      setMessages(prev => {
        const last = prev[prev.length - 1];
        if (last?.role === 'assistant' && !last.finished) {
          return [...prev.slice(0, -1), { ...last, finished: true }];
        }
        return prev;
      });
    };
    window.addEventListener('liveAudioInterrupted', handler);
    return () => window.removeEventListener('liveAudioInterrupted', handler);
  }, []);

  useEffect(() => {
    const handler = () => {
      // Turn complete - AI is done; clear "thinking" as a safety net.
      setIsGenerating(false);
      setMessages(prev => {
        let changed = false;
        const updated = prev.map(m => {
          if (!m.finished) {
            changed = true;
            return { ...m, finished: true };
          }
          return m;
        });
        return changed ? updated : prev;
      });
    };
    window.addEventListener('liveAudioTurnComplete', handler);
    return () => window.removeEventListener('liveAudioTurnComplete', handler);
  }, []);

  useEffect(() => {
    if (!sessionId) return;
    let idx = -1;
    for (let i = 0; i < messages.length - 1; i++) {
      const a = messages[i];
      const b = messages[i + 1];
      if (a.role === 'user' && a.finished && !a.synced && b.role === 'assistant' && b.finished && !b.synced) {
        idx = i; break;
      }
    }
    if (idx === -1) return;

    const userMsg = messages[idx];
    const asstMsg = messages[idx + 1];
    const pairKey = `${userMsg.id}:${asstMsg.id}`;
    if (syncingPairKeyRef.current === pairKey) return;

    syncingPairKeyRef.current = pairKey;
    let cancelled = false;

    (async () => {
      try {
        await apiStoreSessionMessagesBatch(sessionId, {
          messages: [
            { role: 'human', content: userMsg.content },
            { role: 'assistant', content: asstMsg.content },
          ],
        });
      } catch (e) {
        syncingPairKeyRef.current = null;
        return;
      }
      if (cancelled) { syncingPairKeyRef.current = null; return; }
      
      const uid = userMsg.id;
      const aid = asstMsg.id;
      setMessages(prev => prev.map(m => m.id === uid || m.id === aid ? { ...m, synced: true } : m));
      syncingPairKeyRef.current = null;
    })();

    return () => { cancelled = true; };
  }, [messages, sessionId]);

  useEffect(() => {
    if (!sessionStarted) return;
    const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [sessionStarted]);

  useEffect(() => {
    if (!sessionStarted) { historyPushedRef.current = false; return; }
    if (historyPushedRef.current) return;
    historyPushedRef.current = true;
    window.history.pushState(null, '', window.location.href);
    const handlePopState = () => {
      window.history.pushState(null, '', window.location.href);
      setShowLeaveConfirm(true);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [sessionStarted]);

  const handleConfirmLeave = () => {
    setShowLeaveConfirm(false);
    endSession('/overview');
  };

  const handleSendMessage = () => {
    const text = inputValue.trim();
    if (!text || isGenerating) return;

    setMessages(prev => [...prev, {
      id: nextMsgId(),
      role: 'user',
      content: text,
      timestamp: new Date(),
      finished: true,
      synced: false,
    }]);
    setInputValue('');

    document.dispatchEvent(new CustomEvent('sendLiveText', { detail: { text } }));
    // Enter "AI is thinking" - visualizer shell will swirl until first AI output chunk.
    setIsGenerating(true);
  };

  const toggleMic = async () => {
    if (isMicActive) {
      document.dispatchEvent(new CustomEvent('liveAudioStopMic'));
      stopAudio();
      setIsMicActive(false);
    } else {
      if (!isReady) await startAudio();
      await liveAudioRef.current?.resumeOutputAudio?.();
      document.dispatchEvent(new CustomEvent('liveAudioStartMic'));
      setIsMicActive(true);
    }
  };

  const finishingRef = useRef(false);

  const endSession = (destination: string = '/overview') => {
    document.dispatchEvent(new CustomEvent('liveAudioStopMic'));
    stopAudio();
    setMessages([]);
    setIsMicActive(false);
    setSessionStarted(false);
    setTimeLeft(SESSION_DURATION);
    setViewedHints([]);
    setCurrentHintIndex(0);
    sessionStorage.removeItem(storageKey('session_started'));
    sessionStorage.removeItem(storageKey('session_start_timestamp'));
    if (destination.includes('/report')) {
      dispatch(invalidateSalesRepDashboard());
      dispatch(invalidatePerformanceData());
      dispatch(invalidateLeaderboard());
      invalidateTeamScenariosDashboardCache();
    }
    navigateTo(destination);
  };

  /** Flush any unsynced finished pair (best-effort) before redirecting to the report page. */
  const finishSession = (options?: { timerExpired?: boolean }) => {
    if (finishingRef.current) return;

    const msgs = messagesRef.current;
    const transcriptCount = countFinishedTranscriptMessages(msgs);
    if (transcriptCount < MIN_TRANSCRIPT_MESSAGES_FOR_REPORT) {
      toast.push(
        <Notification type="warning" title="Not enough conversation">
          A performance report needs at least {MIN_TRANSCRIPT_MESSAGES_FOR_REPORT} finished messages in this
          session (user and assistant). You have {transcriptCount}.
          {options?.timerExpired
            ? ' The session timer has ended; returning to overview.'
            : ' Continue the conversation, then end the session again.'}
        </Notification>,
      );
      if (options?.timerExpired) {
        finishingRef.current = true;
        endSession('/overview');
      }
      return;
    }

    finishingRef.current = true;

    const sid = sessionIdRef.current;
    if (sid) {
      const toFlush: { role: 'human' | 'assistant'; content: string }[] = [];
      for (let i = 0; i < msgs.length - 1; i++) {
        const a = msgs[i];
        const b = msgs[i + 1];
        if (a.role === 'user' && a.finished && !a.synced && b.role === 'assistant' && b.finished && !b.synced && b.content.trim()) {
          toFlush.push({ role: 'human', content: a.content });
          toFlush.push({ role: 'assistant', content: b.content });
        }
      }
      if (toFlush.length) {
        flushSessionMessagesBatchKeepalive(sid, toFlush);
      }
    }

    endSession(sid ? `/sessions/${sid}/report` : '/overview');
  };

  const handleStartSession = async () => {
    await startAudio();
    await liveAudioRef.current?.resumeOutputAudio?.();
    document.dispatchEvent(new CustomEvent('liveAudioStartMic'));
    setIsMicActive(true);
    setSessionStarted(true);
    if (!sessionStorage.getItem(storageKey('session_start_timestamp'))) {
      sessionStorage.setItem(storageKey('session_start_timestamp'), String(Date.now()));
    }
  };

  const handleNextHint = () => {
    const currentHint = hints[currentHintIndex];
    if (!viewedHints.includes(currentHint.id)) setViewedHints([...viewedHints, currentHint.id]);
    if (currentHintIndex < hints.length - 1) setCurrentHintIndex(currentHintIndex + 1);
    else setShowHints(false);
  };

  const handlePreviousHint = () => {
    if (currentHintIndex > 0) setCurrentHintIndex(currentHintIndex - 1);
  };

  // Close hint and mark current as viewed so the count decreases
  const handleCloseHint = () => {
    const currentHint = hints[currentHintIndex];
    if (!viewedHints.includes(currentHint.id)) setViewedHints([...viewedHints, currentHint.id]);
    if (currentHintIndex < hints.length - 1) setCurrentHintIndex(currentHintIndex + 1);
    setShowHints(false);
  };

  const floatingAiCaption = useMemo(() => {
    if (isChatPanelOpen || !sessionStarted) {
      return { show: false, html: '', thinking: false, plain: '' };
    }
    const last = messages[messages.length - 1];
    const assistantStreaming =
      last?.role === 'assistant' &&
      last.content.trim().length > 0 &&
      last.finished !== true;
    if (assistantStreaming) {
      return {
        show: true,
        html: formatMessageContentHtml(last.content),
        thinking: false,
        plain: last.content,
      };
    }
    if (isGenerating) {
      return { show: true, html: '', thinking: true, plain: '' };
    }
    return { show: false, html: '', thinking: false, plain: '' };
  }, [isChatPanelOpen, sessionStarted, messages, isGenerating]);

  if (!tokenReady) {
    return (
      <div className="flex h-screen w-screen bg-gray-100 dark:bg-gray-900 overflow-hidden fixed inset-0">
        <Loading loading={true} className="w-full h-full bg-gray-100 dark:bg-gray-900" spinnerClass="text-primary" />
      </div>
    );
  }

  return (
    <div className="app-premium app-glass-scope isolate flex h-dvh w-screen flex-col bg-white dark:bg-[#050505] overflow-hidden fixed inset-0">
      {/* Same aurora backdrop and glass styles as the rest of the app */}
      <AppPremium />
      <div className="pointer-events-none absolute overflow-hidden w-px h-px opacity-0 -z-10" aria-hidden>
        {React.createElement('gdm-live-audio', {
          ref: liveAudioRef,
          'hide-built-in-visuals': true,
          'session-id': sessionId || '',
        })}
      </div>

      <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
        <div
          className="grid h-full min-h-0 min-w-0 overflow-hidden"
          style={{
            gridTemplateColumns: isChatPanelOpen && !isPhone
              ? `minmax(0,${CHAT_PANEL_VIS_FR}fr) minmax(0,${CHAT_PANEL_SIDE_FR}fr)`
              : 'minmax(0,1fr) minmax(0,0fr)',
            transition: `grid-template-columns 300ms cubic-bezier(0.4, 0, 0.2, 1) ${isChatPanelOpen ? '200ms' : '0ms'}`,
          }}
        >
        {/* LEFT: Enhanced Liquid Glass Visualizer */}
        <div className="relative z-10 min-h-0 min-w-0 overflow-visible border-r border-gray-200/90 dark:border-gray-700">
        {isPhone ? (
          <button
            type="button"
            onClick={() => setIsChatPanelOpen(true)}
            className="absolute right-4 top-4 z-[120] flex h-9 items-center gap-1.5 rounded-full border border-gray-300 bg-white/90 px-3 text-xs font-semibold text-gray-700 shadow-md backdrop-blur-sm dark:border-gray-600 dark:bg-gray-800/95 dark:text-gray-100"
            aria-expanded={isChatPanelOpen}
            aria-label="Open chat"
          >
            <HiChatBubbleLeftRight className="h-4 w-4 shrink-0" />
            Chat
            {messages.length > 0 && (
              <span className="rounded-full bg-primary/15 px-1.5 text-[10px] font-bold text-primary">{messages.length}</span>
            )}
          </button>
        ) : (
        <button
          type="button"
          onClick={() => setIsChatPanelOpen((open) => !open)}
          className={`absolute top-[1.375rem] z-[120] flex items-center backdrop-blur-sm transition-colors ${
            isChatPanelOpen
              ? 'left-full h-8 w-8 -translate-x-1/2 justify-center rounded-full border border-gray-300 bg-white/90 text-gray-700 shadow-md hover:bg-white dark:border-gray-600 dark:bg-gray-800/95 dark:text-gray-100 dark:hover:bg-gray-800'
              : 'right-0 h-8 w-4 translate-x-0 justify-start rounded-l-full border-y border-l border-r-0 border-gray-400/90 bg-gray-900 pl-1 text-white shadow-lg shadow-black/20 ring-2 ring-black/10 hover:bg-gray-800 dark:border-slate-400/80 dark:bg-slate-200 dark:text-slate-900 dark:shadow-black/50 dark:ring-white/20 dark:hover:bg-white'
          }`}
          aria-expanded={isChatPanelOpen}
          aria-label={isChatPanelOpen ? 'Collapse chat panel' : 'Open chat panel'}
        >
          {isChatPanelOpen ? (
            <HiChevronRight className="h-4 w-4 shrink-0" />
          ) : (
            <HiChevronLeft className="h-3 w-3 shrink-0" />
          )}
        </button>
        )}

        <CircularAvatarVisualizer 
          analyzer={orbAnalyzer}
          isMicActive={isMicActive}
          isAiThinking={isGenerating}
          avatar={userAvatar}
          name={userName}
          role={userRole}
        />

        {/* Live AI transcript (voice / stream) below avatar — only when chat panel is collapsed */}
        <AnimatePresence>
          {floatingAiCaption.show && (
            <motion.div
              key="floating-ai-transcript"
              role="status"
              aria-live="polite"
              aria-label={floatingAiCaption.thinking ? 'AI is preparing a reply' : 'AI speaking'}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0, transition: { delay: 0.3, duration: 0.4, ease: [0.25, 0.1, 0.25, 1] } }}
              exit={{ opacity: 0, y: 8, transition: { delay: 0, duration: 0.18, ease: 'easeIn' } }}
              className="pointer-events-auto absolute left-1/2 top-[calc(50%+145px)] z-[108] w-[min(36rem,calc(100%-2.5rem))] -translate-x-1/2 px-4"
            >
              {floatingAiCaption.thinking ? (
                <div className="flex items-center justify-center gap-1.5 py-1">
                  {[0, 0.2, 0.4].map((delay) => (
                    <motion.div
                      key={delay}
                      aria-hidden
                      animate={{ scale: [1, 1.3, 1] }}
                      transition={{ repeat: Infinity, duration: 0.6, delay }}
                      className="h-1.5 w-1.5 rounded-full bg-primary"
                    />
                  ))}
                  <span className="sr-only">AI is preparing a reply</span>
                </div>
              ) : (
                <>
                  <span className="sr-only">{floatingAiCaption.plain}</span>
                  <div
                    className="max-h-[min(28vh,14rem)] overflow-y-auto text-center text-sm leading-relaxed text-gray-800 dark:text-gray-100 [&_code]:text-xs"
                    dangerouslySetInnerHTML={{ __html: floatingAiCaption.html }}
                  />
                </>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Floating End Session pill (visible only when right chat panel is collapsed) */}
        <AnimatePresence>
          {!isChatPanelOpen && sessionStarted && (
            <motion.button
              key="floating-end-session"
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0, transition: { delay: 0.3, duration: 0.4, ease: [0.25, 0.1, 0.25, 1] } }}
              exit={{ opacity: 0, y: -10, transition: { delay: 0, duration: 0.2, ease: "easeIn" } }}
              whileHover={{ scale: 1.05 }}
              whileTap={{ scale: 0.95 }}
              onClick={() => finishSession()}
              className="absolute top-4 left-4 md:top-6 md:left-6 z-[110] px-3.5 py-2 md:py-1.5 rounded-lg bg-red-500/10 border border-red-500/25 text-red-400 text-xs font-medium hover:bg-red-500/20 backdrop-blur-md shadow-md"
            >
              End Session
            </motion.button>
          )}
        </AnimatePresence>

        {/* Floating message input bar (visible only when right chat panel is collapsed) */}
        <AnimatePresence>
          {!isChatPanelOpen && sessionStarted && (
            <motion.div
              key="floating-chat-bar"
              initial={{ opacity: 0, y: 24 }}
              animate={{ opacity: 1, y: 0, transition: { delay: 0.3, duration: 0.4, ease: [0.25, 0.1, 0.25, 1] } }}
              exit={{ opacity: 0, y: 24, transition: { delay: 0, duration: 0.2, ease: "easeIn" } }}
              className="absolute bottom-[max(1.25rem,env(safe-area-inset-bottom))] md:bottom-8 left-1/2 -translate-x-1/2 z-[110] w-[min(720px,calc(100%-1.5rem))] md:w-[min(720px,calc(100%-3rem))] flex items-center gap-2 bg-white/90 dark:bg-gray-800/85 border border-gray-200 dark:border-gray-700/60 rounded-full px-4 py-2 backdrop-blur-xl shadow-lg shadow-black/10 dark:shadow-black/40"
            >
              <button className="text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white flex-shrink-0"><HiPaperClip className="w-5 h-5" /></button>
              <input
                type="text"
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                onKeyPress={(e) => e.key === 'Enter' && handleSendMessage()}
                placeholder="Type a message..."
                disabled={isGenerating}
                className="flex-1 bg-transparent text-gray-900 dark:text-white text-sm focus:outline-none disabled:opacity-50"
              />
              <motion.button
                whileHover={hints.length - viewedHints.length > 0 ? { scale: 1.05 } : {}}
                whileTap={hints.length - viewedHints.length > 0 ? { scale: 0.95 } : {}}
                onClick={() => hints.length - viewedHints.length > 0 && setShowHints(!showHints)}
                disabled={hints.length - viewedHints.length === 0}
                className={`flex items-center gap-1.5 px-3 py-1 rounded-full flex-shrink-0 transition-opacity ${hints.length - viewedHints.length === 0 ? 'opacity-30 cursor-not-allowed bg-gray-200 dark:bg-gray-700 text-gray-400' : 'bg-primary/10 text-primary'}`}
              >
                <HiLightBulb className="w-3.5 h-3.5" />
                <span className="text-xs font-medium">{hints.length - viewedHints.length}</span>
              </motion.button>
              {inputValue.trim() ? (
                <motion.button whileHover={{ scale: 1.05 }} whileTap={{ scale: 0.95 }} onClick={handleSendMessage} disabled={isGenerating} className="w-9 h-9 rounded-full flex-shrink-0 bg-primary text-white flex items-center justify-center">
                  <HiPaperAirplane className="w-4 h-4" />
                </motion.button>
              ) : isMicActive ? (
                <motion.button whileHover={{ scale: 1.05 }} whileTap={{ scale: 0.95 }} onClick={toggleMic} className="w-9 h-9 rounded-full flex-shrink-0 flex items-center justify-center bg-red-500 text-white shadow-lg">
                  <HiStop className="w-4 h-4" />
                </motion.button>
              ) : (
                <Tooltip title="use voice mode" className="!bg-gray-900 dark:!bg-gray-900">
                  <motion.button whileHover={{ scale: 1.05 }} whileTap={{ scale: 0.95 }} onClick={toggleMic} className="w-9 h-9 rounded-full flex-shrink-0 flex items-center justify-center bg-gray-200 text-gray-800 dark:bg-gray-700 dark:text-white">
                    <div className="flex gap-[2.5px] items-center h-4">{[2.5, 4.5, 6.5, 4.5, 2.5].map((h, i) => <div key={i} className="w-[3px] bg-current rounded-full" style={{ height: `${h * 2}px` }} />)}</div>
                  </motion.button>
                </Tooltip>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Phones: the chat sheet starts closed, so the start button lives on the stage */}
        {isPhone && !isChatPanelOpen && !sessionStarted && (
          <button
            type="button"
            onClick={handleStartSession}
            className="absolute bottom-[max(1.25rem,env(safe-area-inset-bottom))] left-1/2 z-[110] w-[calc(100%-2rem)] -translate-x-1/2 rounded-full bg-gradient-to-r from-primary to-primary-deep py-3.5 text-sm font-semibold text-white shadow-lg shadow-primary/25"
          >
            {hasBackendHistory ? 'Continue Session' : 'Start Session'}
          </button>
        )}

        {/* Top Right: Glassmorphism Timer Pill (centred on phones, between End Session and Chat) */}
        <div className="absolute top-4 left-1/2 -translate-x-1/2 md:top-6 md:left-auto md:right-12 md:translate-x-0 z-[100] pointer-events-none">
          <div className="flex items-center gap-2.5 px-4 py-2 rounded-full bg-black/5 backdrop-blur-xl border border-white/40 shadow-[0_4px_12px_rgba(0,0,0,0.05)] dark:bg-gray-800 dark:border-gray-600 dark:shadow-[0_4px_18px_rgba(0,0,0,0.55)] dark:ring-1 dark:ring-gray-500/40">
            <div className={`w-2 h-2 rounded-full ${sessionStarted ? 'bg-red-400 animate-pulse' : 'bg-gray-400 dark:bg-gray-400'}`} />
            <span className="text-[13px] font-bold text-gray-800 dark:text-gray-100 font-mono tracking-widest pt-px">
              {formatTime(timeLeft)}
            </span>
          </div>
        </div>

      </div>

      {/* RIGHT: Chat Interface */}
      <div
        className={
          isPhone
            ? `fixed inset-0 z-[130] flex min-h-0 min-w-0 flex-col overflow-hidden bg-[#ffffff] dark:bg-[#0b0c0d] transition-transform duration-300 ease-out ${isChatPanelOpen ? 'translate-y-0' : 'pointer-events-none translate-y-full'}`
            : isChatPanelOpen
            ? 'relative z-0 flex min-h-0 min-w-0 flex-col overflow-hidden border-l border-gray-200 bg-white/30 backdrop-blur-xl dark:border-gray-700 dark:bg-gray-900'
            : 'pointer-events-none relative z-0 flex min-h-0 min-w-0 flex-col overflow-hidden border-l border-transparent bg-white/30 dark:border-transparent dark:bg-gray-900'
        }
      >
        {/* Header */}
        <div className="flex-shrink-0 px-5 py-4 border-b border-gray-200 dark:border-gray-700/60 bg-white/30 dark:bg-gray-800/70">
          <div className="flex items-center gap-3">
            {userAvatar ? (
              <img src={userAvatar} alt={userName} className="w-11 h-11 rounded-full border border-primary/30 object-cover flex-shrink-0" />
            ) : (
              <div className="w-11 h-11 rounded-full flex-shrink-0 bg-gradient-to-br from-primary/20 to-primary-deep/20 border border-primary/30 flex items-center justify-center">
                <span className="text-sm font-bold text-primary">{userName.split(' ').map((n: string) => n[0]).join('')}</span>
              </div>
            )}
            <div className="flex-1 min-w-0">
              <h3 className="text-sm font-semibold text-gray-900 dark:text-white truncate">{userName}</h3>
              <p className="text-xs text-gray-600 dark:text-gray-400 truncate">{personaMode} · {userRole}</p>
            </div>
            {isPhone && (
              <span className="flex-shrink-0 rounded-full bg-black/5 px-2.5 py-1 font-mono text-xs font-bold text-gray-800 dark:bg-white/10 dark:text-gray-100">
                {formatTime(timeLeft)}
              </span>
            )}
            <AnimatePresence>
              {sessionStarted && (
                <motion.button
                  initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.8 }}
                  whileHover={{ scale: 1.05 }} whileTap={{ scale: 0.95 }}
                  onClick={() => finishSession()}
                  className="px-3.5 py-1.5 rounded-lg flex-shrink-0 bg-red-500/10 border border-red-500/25 text-red-400 text-xs font-medium hover:bg-red-500/20 transition-all"
                >
                  End Session
                </motion.button>
              )}
            </AnimatePresence>
            {isPhone && (
              <button
                type="button"
                onClick={() => setIsChatPanelOpen(false)}
                aria-label="Close chat"
                className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full border border-gray-300 text-gray-700 dark:border-gray-600 dark:text-gray-100"
              >
                <HiChevronDown className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {/* Transcript Area */}
        <div className="flex-1 min-h-0 overflow-hidden">
          <ScrollBar className="h-full max-h-full" style={{ height: '100%', maxHeight: '100%' }} direction={direction}>
            <div className="px-6 py-4 space-y-4 min-h-full box-border">
              {messages.length === 0 ? (
                <div className="min-h-[min(100%,24rem)] flex items-center justify-center">
                  <p className="text-gray-500 dark:text-gray-400 text-center text-sm">Transcript will appear here<br /><span className="text-xs text-gray-400 dark:text-gray-500">User's input + AI's response</span></p>
                </div>
              ) : (
                <>
                  {messages.map((message) => (
                    <motion.div key={message.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                      <div className={`max-w-[90%] px-4 py-3 rounded-xl ${message.role === 'user' ? 'bg-gradient-to-br from-primary to-primary-deep text-white shadow-lg shadow-primary/30' : 'bg-gradient-to-br from-gray-100 to-gray-50 dark:from-gray-900/90 dark:to-gray-800/90 text-gray-800 dark:text-gray-200 border border-gray-200/80 dark:border-gray-700/50 shadow-md'}`}>
                        <div className="text-sm leading-relaxed" dangerouslySetInnerHTML={{ __html: formatMessageContentHtml(message.content) }} />
                        <p className="text-xs opacity-50 mt-1.5">{message.timestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</p>
                      </div>
                    </motion.div>
                  ))}
                  {isGenerating && (
                    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="flex justify-start">
                      <div className="px-4 py-3 rounded-xl bg-gray-100 dark:bg-gray-900/90 border border-gray-200 dark:border-gray-700/50">
                        <div className="flex gap-1.5">
                          {[0, 0.2, 0.4].map(delay => (
                            <motion.div key={delay} animate={{ scale: [1, 1.3, 1] }} transition={{ repeat: Infinity, duration: 0.6, delay }} className="w-1.5 h-1.5 rounded-full bg-primary" />
                          ))}
                        </div>
                      </div>
                    </motion.div>
                  )}
                  <div ref={messagesEndRef} />
                </>
              )}
            </div>
          </ScrollBar>
        </div>

        {/* Hints Modal — portal to body so it covers the full page */}
        {showHints && hints[currentHintIndex] && createPortal(
          <AnimatePresence>
            <motion.div
              key="hint-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              style={{ position: 'fixed', inset: 0, zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px', backgroundColor: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)' }}
              onClick={handleCloseHint}
            >
              <motion.div
                initial={{ opacity: 0, scale: 0.92, y: 24 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.92, y: 24 }}
                transition={{ type: 'spring', damping: 24, stiffness: 320 }}
                style={{ width: '100%', maxWidth: '480px' }}
                onClick={(e) => e.stopPropagation()}
                className="bg-white dark:bg-gray-900 rounded-2xl shadow-2xl border border-gray-200 dark:border-gray-700 overflow-hidden"
              >
                {/* Header */}
                <div className="flex items-center justify-between px-6 pt-6 pb-4">
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-full bg-primary/10 flex items-center justify-center">
                      <HiLightBulb className="w-5 h-5 text-primary" />
                    </div>
                    <div>
                      <p className="text-xs text-gray-400 dark:text-gray-500 leading-none mb-0.5">
                        {currentHintIndex + 1} of {hints.length} hints
                      </p>
                      <span className="text-sm font-semibold text-gray-900 dark:text-white leading-none">
                        Session Hint
                      </span>
                    </div>
                  </div>
                  <button
                    onClick={handleCloseHint}
                    className="w-8 h-8 rounded-full flex items-center justify-center text-gray-400 hover:text-gray-600 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors text-xl leading-none"
                  >
                    ×
                  </button>
                </div>

                {/* Hint content */}
                <div className="mx-6 mb-6 p-5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700">
                  <h5 className="text-lg font-bold text-gray-900 dark:text-white mb-3">
                    {hints[currentHintIndex].title}
                  </h5>
                  <p className="text-sm text-gray-600 dark:text-gray-300 leading-relaxed">
                    {hints[currentHintIndex].suggestion}
                  </p>
                </div>

                {/* Footer — single Got it button */}
                <div className="flex items-center justify-between px-6 pb-6">
                  <p className="text-xs text-gray-400 dark:text-gray-500">
                    {hints.length - viewedHints.length - 1 > 0
                      ? `${hints.length - viewedHints.length - 1} hint${hints.length - viewedHints.length - 1 > 1 ? 's' : ''} remaining`
                      : 'Last hint'}
                  </p>
                  <motion.button
                    whileHover={{ scale: 1.04 }} whileTap={{ scale: 0.97 }}
                    onClick={handleCloseHint}
                    className="px-6 py-2.5 rounded-xl text-sm font-semibold bg-primary text-white hover:bg-primary/90 transition-colors"
                  >
                    Got it
                  </motion.button>
                </div>
              </motion.div>
            </motion.div>
          </AnimatePresence>,
          document.body
        )}

        {/* Bottom Bar Container */}
        <div className="flex-shrink-0 px-4 py-3 bg-white/30 dark:bg-gray-800/70 border-t border-gray-200 dark:border-gray-700/60">
          <AnimatePresence mode="wait">
            {!sessionStarted ? (
              <motion.div key="start" initial={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 20 }}>
                <motion.button whileHover={{ scale: 1.03 }} whileTap={{ scale: 0.97 }} onClick={handleStartSession} className="w-full py-3.5 rounded-full bg-gradient-to-r from-primary to-primary-deep text-white text-sm font-semibold shadow-lg shadow-primary/25 hover:shadow-xl transition-all">
                  {hasBackendHistory ? 'Continue Session' : 'Start Session'}
                </motion.button>
              </motion.div>
            ) : (
              <motion.div key="chat" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="flex items-center gap-2 bg-white/90 dark:bg-gray-800/80 border border-gray-200 dark:border-gray-700/50 rounded-full px-4 py-2">
                <button className="text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white flex-shrink-0"><HiPaperClip className="w-5 h-5" /></button>
                <input
                  ref={inputRef}
                  type="text"
                  value={inputValue}
                  onChange={(e) => setInputValue(e.target.value)}
                  onKeyPress={(e) => e.key === 'Enter' && handleSendMessage()}
                  placeholder="Type a message..."
                  disabled={isGenerating}
                  className="flex-1 bg-transparent text-gray-900 dark:text-white text-sm focus:outline-none disabled:opacity-50"
                />
                <motion.button
                  whileHover={hints.length - viewedHints.length > 0 ? { scale: 1.05 } : {}}
                  whileTap={hints.length - viewedHints.length > 0 ? { scale: 0.95 } : {}}
                  onClick={() => hints.length - viewedHints.length > 0 && setShowHints(!showHints)}
                  disabled={hints.length - viewedHints.length === 0}
                  className={`flex items-center gap-1.5 px-3 py-1 rounded-full flex-shrink-0 transition-opacity ${hints.length - viewedHints.length === 0 ? 'opacity-30 cursor-not-allowed bg-gray-200 dark:bg-gray-700 text-gray-400' : 'bg-primary/10 text-primary'}`}
                >
                  <HiLightBulb className="w-3.5 h-3.5" />
                  <span className="text-xs font-medium">{hints.length - viewedHints.length}</span>
                </motion.button>
                {inputValue.trim() ? (
                  <motion.button whileHover={{ scale: 1.05 }} whileTap={{ scale: 0.95 }} onClick={handleSendMessage} disabled={isGenerating} className="w-9 h-9 rounded-full flex-shrink-0 bg-primary text-white flex items-center justify-center">
                    <HiPaperAirplane className="w-4 h-4" />
                  </motion.button>
                ) : isMicActive ? (
                  <motion.button whileHover={{ scale: 1.05 }} whileTap={{ scale: 0.95 }} onClick={toggleMic} className="w-9 h-9 rounded-full flex-shrink-0 flex items-center justify-center bg-red-500 text-white shadow-lg">
                    <HiStop className="w-4 h-4" />
                  </motion.button>
                ) : (
                  <Tooltip title="use voice mode" className="!bg-gray-900 dark:!bg-gray-900">
                    <motion.button whileHover={{ scale: 1.05 }} whileTap={{ scale: 0.95 }} onClick={toggleMic} className="w-9 h-9 rounded-full flex-shrink-0 flex items-center justify-center bg-gray-200 text-gray-800 dark:bg-gray-700 dark:text-white">
                      <div className="flex gap-[2.5px] items-center h-4">{[2.5, 4.5, 6.5, 4.5, 2.5].map((h, i) => <div key={i} className="w-[3px] bg-current rounded-full" style={{ height: `${h * 2}px` }} />)}</div>
                    </motion.button>
                  </Tooltip>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
      </div>
    </div>

      <ConfirmDialog
        isOpen={showLeaveConfirm}
        type="warning"
        title="Leave Session?"
        onClose={() => setShowLeaveConfirm(false)}
        onCancel={() => setShowLeaveConfirm(false)}
        onConfirm={handleConfirmLeave}
        confirmText="Leave"
        cancelText="Stay"
      >
        <p>Your current session will be lost. Are you sure you want to leave?</p>
      </ConfirmDialog>
    </div>
  );
}