import { type ReactNode, useEffect, useRef, useState } from "react";
import { isLite, isSoftwareGl, setLite, whenLinked } from "@/utils/frameBudget";
import { PANE_LIMIT, PANE_REACH, glassPanes, onGlassPanes, paneBevel } from "./glass-panes";

export type ShaderArtProps = {
  /** How fast the field flows: 0 holds the shapes, 1 is calm, up to 4. */
  speed?: number;
  /** Strength of the accent glow, from 0 to 1. */
  intensity?: number;
  /** A soft accent wash that is always on screen, from 0 to 1, so the glow never fades out entirely. */
  ambient?: number;
  /** How much of the field the smoke and its glow fill: 1 is the full field, lower keeps only the crests (0 to 1). */
  amount?: number;
  /** Size of the shapes: 2 makes them twice as large (0.25 to 4). */
  scale?: number;
  /** The field leans softly towards the pointer. */
  interactive?: boolean;
  /** Holds the current frame. */
  paused?: boolean;
  /**
   * For a page-wide backdrop under glass panes (see glass-panes.ts). The field still looks fixed to the
   * viewport, but its canvas rides along with the page, so the bends drawn under the panes are glued to them
   * while the browser scrolls. A fixed canvas is only redrawn a frame or two after each scroll step, and the
   * bends trail behind their cards until the page stops. Needs a positioned parent as tall as the page.
   *
   * `"page"` goes further: the field is painted on the page and scrolls with it, like a wall behind the
   * content. The canvas is then left alone while the browser scrolls and only moved (and repainted from where
   * it now is) when the viewport nears its end, so a scroll costs nothing and the field cannot wobble on a page
   * whose own frames come slower than the screen's. Use it under heavy pages.
   */
  scrolls?: boolean | "page";
  /** CSS colours in place of the tokens: base `--background`, accent `--primary`, ink `--foreground`. */
  colors?: { base?: string; accent?: string; ink?: string };
  className?: string;
  /** Content over the field; it stays readable and focusable. */
  children?: ReactNode;
};

type Colors = Required<NonNullable<ShaderArtProps["colors"]>>;
type Live = Colors & Omit<ShaderArtProps, "children" | "className" | "colors">;
type Gl = WebGLRenderingContext;
/** `screen`: on a touch screen with `scrolls`, the canvas fixed to the screen that shows the glow. */
type Env = { canvas: HTMLCanvasElement; gl: Gl; lost: (on: boolean) => void; screen: HTMLCanvasElement | null };
type Scene = NonNullable<ReturnType<typeof finishScene>>;
const RANGE = { ambient: [0, 1, 0], amount: [0, 1, 1], intensity: [0, 1, 0.7], scale: [0.25, 4, 1], speed: [0, 4, 1] }; // min, max, default
/** DPR cap, pull easing (per s), shortest time between two smoke updates (ms), pixel budget (and on a lite
 * device), how long to keep to the screen's own frame rate after a movement (ms), size of the smoke texture
 * relative to the canvas, first second of flow, longest frame step (s). */
const LIMITS = { dpr: 1, ease: 3, frame: 30, lite: 130_000, pixels: 260_000, settle: 250, smoke: 0.5, start: 80, step: 0.1 };
/** With `scrolls`: how far the canvas reaches past the top and bottom of the viewport, in viewport heights,
 * so a fast scroll does not run off its end before the next frame moves it back. */
const OVERSCAN = 0.3;
/** With `scrolls="page"`: the overscan, how far the viewport may drift from the canvas's middle before the
 * canvas is put back under it (both in viewport heights), and how often the broad pools of glow repeat down
 * the page (in viewport heights). */
const PAGE = { drift: 0.3, overscan: 0.55, pools: 1.5 };
/** A phone or tablet scrolls the page on its own thread, ahead of the scripts: whatever a script moves on each
 * frame trails the finger and shakes. So there are two layers there, neither moved by a script while the finger
 * does. The glow is copied to a canvas fixed to the screen. The WebGL canvas, clear but for the bent rims of
 * the glass panes, rides the page like the cards do, so each rim stays on its card; only the soft glow seen
 * through it is a frame behind. Drift and overscan as in PAGE. */
const TOUCH = typeof matchMedia === "function" ? matchMedia("(hover: none) and (pointer: coarse)") : null;
const RIMS = { drift: 0.15, overscan: 0.35 };
const large = { across: 0, tall: 0 };

/** The viewport's height with the browser's bars away (100lvh), so the canvas has one size for the whole
 * visit and is not rebuilt when a phone's address bar slides off mid-scroll. */
function largeViewport() {
  if (large.across !== window.innerWidth) {
    const probe = document.createElement("div");
    probe.style.cssText = "position:fixed;top:0;left:0;width:0;height:100lvh;visibility:hidden;pointer-events:none";
    document.body.append(probe);
    large.tall = probe.getBoundingClientRect().height;
    large.across = window.innerWidth;
    probe.remove();
  }
  return large.tall;
}
const SMOKE_UNIFORMS = ["view", "field", "base", "accent", "ink", "ambient", "lift", "drop", "wrap", "amount"];
const GLASS_UNIFORMS = ["smoke", "size", "seed", "base", "accent", "panes", "shapes", "paneCount", "shift", "rims"];
const VERTEX = `attribute vec2 position;
void main() { gl_Position = vec4(position, 0.0, 1.0); }`;
/* The field is drawn in two passes. The smoke is the costly one (twenty noise lookups per pixel) but it is soft
 * and slow, so it goes into a small texture about 30 times a second. The second pass runs on every frame in
 * which a glass pane moves, but it only looks that texture up, bent under the panes. */
/** Gradient noise (fbm) warped through itself twice: slow smoke whose crests glow with the accent. */
const SMOKE = `precision highp float;
uniform vec3 base, accent, ink;
uniform vec4 view, field; // view: size, pointer; field: time, scale, intensity, pull
uniform float ambient; // steady wash, so some glow is always in view
uniform float amount; // how much of the field the smoke fills: 1 = all of it
uniform float lift; // pixels below the viewport's bottom edge
uniform float drop; // painted on the page: pixels the viewport has scrolled down it
uniform float wrap; // painted on the page: how often the broad pools repeat, in the shorter side; 0 = fixed field
vec2 hash(vec2 p) {
  vec3 q = fract(p.xyx * vec3(0.1031, 0.103, 0.0973)); q += dot(q, q.yzx + 33.33);
  return fract((q.xx + q.yz) * q.zy) * 2.0 - 1.0;
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0), e = vec2(1, 0);
  return mix(mix(dot(hash(i), f), dot(hash(i + e), f - e), u.x),
    mix(dot(hash(i + e.yx), f - e.yx), dot(hash(i + 1.0), f - 1.0), u.x), u.y);
}
float fbm(vec2 p) {
  float sum = 0.0;
  for (int i = 0; i < 4; i++) {
    sum += 0.5 * pow(0.45, float(i)) * noise(p);
    p = mat2(1.6, 1.2, -1.2, 1.6) * p + vec2(3.1, 1.7);
  }
  return sum;
}
void main() {
  vec2 frag = gl_FragCoord.xy;
  frag.y -= lift;
  vec2 uv = (frag - 0.5 * view.xy) / min(view.x, view.y), d = uv - view.zw;
  // On the page: the smoke is a function of the place on the page, and the pools repeat down it
  vec2 at = vec2(uv.x, uv.y - drop / min(view.x, view.y));
  // A lower amount raises the level the smoke must reach to show: only its crests are left
  float cut = (1.0 - amount) * 0.35;
  if (wrap > 0.0) uv.y = mod(at.y + 0.5 * wrap, wrap) - 0.5 * wrap;
  float near = field.w * exp(-dot(d, d) * 5.0), t = field.x * 0.04;
  vec2 p = (at - d * near * 0.5) * 0.85 / field.y;
  vec2 q = vec2(fbm(p + vec2(0.0, t)), fbm(p + vec2(5.2, 1.3) - t));
  vec2 r = vec2(fbm(p + 3.0 * q + vec2(1.7, 9.2) + 0.6 * t), fbm(p + 3.0 * q + vec2(8.3, 2.8) - 0.5 * t));
  float v = clamp(0.5 + 1.8 * fbm(p + 2.4 * r), 0.0, 1.0), lift = v + 0.9 * (length(r) - 0.15);
  float light = smoothstep(0.35, 0.7, dot(base, vec3(0.2126, 0.7152, 0.0722)));
  vec3 shade = mix(base * 0.7, mix(base, ink, 0.08), light);
  // The smoke tint follows the intensity, so a low setting calms the whole field and not only its crests
  vec3 color = mix(shade, mix(base, accent, mix(0.12, 0.08, light) * min(1.0, field.z * 5.0)), smoothstep(0.2 + cut, 0.8 + 0.5 * cut, v));
  float halo = pow(smoothstep(0.3 + cut, 1.0, lift), 2.0), core = pow(smoothstep(0.7, 1.05, lift), 2.0);
  float glow = (halo + core) * 0.75 * mix(1.0, 0.7, light) + near * 0.3;
  // Two broad, slowly drifting pools that never leave the frame: the floor under the moving glow
  vec2 a = uv - vec2(0.45 * sin(t * 0.9), 0.22 + 0.16 * cos(t * 0.7));
  vec2 b = uv + vec2(0.5 * cos(t * 0.6), 0.3 + 0.12 * sin(t * 0.8));
  float wash = exp(-dot(a, a) * 1.6) + 0.7 * exp(-dot(b, b) * 2.2);
  color = mix(color, accent, clamp(glow * field.z + wash * ambient * amount, 0.0, 1.0));
  // The sheen fades with the intensity and leans to the accent, so a calm field stays green and never turns grey
  float sheen = exp(-abs(q.x - q.y) * 18.0) * smoothstep(0.3, 0.8, v) * mix(0.1, 0.05, light) * min(1.0, field.z * 2.5);
  color = mix(color, mix(ink, accent, 0.75), sheen);
  color = mix(color, ink, core * core * mix(0.4, 0.0, light) * field.z);
  color = mix(color, shade, smoothstep(0.35, 1.25, length(uv)) * 0.5);
  gl_FragColor = vec4(color, 1.0);
}`;
/** The smoke on screen: bent under the glass panes, with a fine grain over it that hides colour banding. */
const GLASS = `precision highp float;
uniform sampler2D smoke;
uniform vec3 base, accent;
uniform vec2 size; // canvas pixels
uniform float seed;
// Glass panes over the field, in canvas pixels. panes: centre, half size;
// shapes: bevel corner radius, bevel, reach, the pane's own corner radius
uniform vec4 panes[${PANE_LIMIT}], shapes[${PANE_LIMIT}];
uniform float paneCount;
uniform float shift; // how far the canvas has slid down from where the smoke was laid out
uniform float rims; // 1: only the bent rims, the rest clear
vec2 hash(vec2 p) {
  vec3 q = fract(p.xyx * vec3(0.1031, 0.103, 0.0973)); q += dot(q, q.yzx + 33.33);
  return fract((q.xx + q.yz) * q.zy) * 2.0 - 1.0;
}
void main() {
  // Inside a pane's bevel the field is read from further in, most at the very edge: the glow bends as it
  // crosses the rim, like light through thick glass
  vec2 frag = gl_FragCoord.xy;
  float rim = 0.0; // how deep into a pane's bevel this pixel is: 1 at the very edge
  for (int i = 0; i < ${PANE_LIMIT}; i++) {
    if (float(i) >= paneCount) break;
    vec2 c = gl_FragCoord.xy - panes[i].xy, k = abs(c) - (panes[i].zw - shapes[i].x);
    float inside = shapes[i].x - length(max(k, 0.0)) - min(max(k.x, k.y), 0.0);
    // The bevel is measured on corners at least as round as it is deep, so its direction turns smoothly,
    // but it is cut to the pane's real corners: the sliver between the two takes the full bend
    vec2 own = abs(c) - (panes[i].zw - shapes[i].w);
    if (inside >= shapes[i].y || length(max(own, 0.0)) + min(max(own.x, own.y), 0.0) > shapes[i].w) continue;
    float e = min(1.0, 1.0 - inside / shapes[i].y);
    vec2 n = k.x > 0.0 && k.y > 0.0 ? normalize(k) : (k.x > k.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
    frag -= n * sign(c) * e * e * (3.0 - 2.0 * e) * shapes[i].z;
    rim = max(rim, e);
  }
  vec3 color = texture2D(smoke, (frag - vec2(0.0, shift)) / size).rgb;
  float light = smoothstep(0.35, 0.7, dot(base, vec3(0.2126, 0.7152, 0.0722)));
  // On a light page the glow is too pale for its bend to show a pane's edge, so the rim takes a trace of the
  // accent, like the green edge of a sheet of glass. Lightening it instead hazes the whole card white
  color = mix(color, accent, rim * rim * rim * 0.07 * light);
  color += hash(gl_FragCoord.xy + fract(seed) * 61.0).x / 170.0;
  float cover = mix(1.0, smoothstep(0.0, 0.15, rim), rims);
  gl_FragColor = vec4(clamp(color, 0.0, 1.0) * cover, cover);
}`;

type Pass = { at: Record<string, WebGLUniformLocation | null>; program: WebGLProgram };

/** Starts compiling a pass. Nothing here waits for the result (see `whenLinked`). */
function startProgram(gl: Gl, fragment: string) {
  const program = gl.createProgram();
  for (const [kind, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(kind);
    if (program && shader) {
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.deleteShader(shader);
  }
  if (program) {
    gl.bindAttribLocation(program, 0, "position");
    gl.linkProgram(program);
  }
  return program;
}

/** Both passes, their triangle and the smoke's texture; `null`, with nothing left behind, when one does not link. */
function finishScene(gl: Gl, programs: (WebGLProgram | null)[]) {
  const [buffer, texture, target] = [gl.createBuffer(), gl.createTexture(), gl.createFramebuffer()];
  const linked = programs.every((p) => p && gl.getProgramParameter(p, gl.LINK_STATUS));
  const [first, second] = programs;
  if (!(linked && first && second && buffer && texture && target)) {
    programs.forEach((p) => gl.deleteProgram(p));
    gl.deleteBuffer(buffer);
    gl.deleteTexture(texture);
    gl.deleteFramebuffer(target);
    return null;
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  const triangle = new Float32Array([-1, -1, 3, -1, -1, 3]);
  gl.bufferData(gl.ARRAY_BUFFER, triangle, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const pass = (program: WebGLProgram, names: string[]): Pass => ({
    at: Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(program, n)])),
    program,
  });
  return {
    buffer,
    glass: pass(second, GLASS_UNIFORMS),
    /** Size of the smoke texture; 0 until its first draw. */
    grid: { height: 0, width: 0 },
    smoke: pass(first, SMOKE_UNIFORMS),
    target,
    texture,
  };
}

/** Compiles both passes in the background, then hands over the scene. The returned function cancels. */
function buildScene(gl: Gl, done: (scene: ReturnType<typeof finishScene>) => void) {
  const programs = [startProgram(gl, SMOKE), startProgram(gl, GLASS)];
  return whenLinked(gl, programs, () => done(finishScene(gl, programs)));
}

/** Whether a colour depends on the page's styles. Only such a colour has to be read back from the browser, which
 * makes it bring the whole page's styles up to date there and then. */
const fromPage = (value: string) => /var\(|currentcolor|inherit/i.test(value);

const READBACK: CanvasRenderingContext2DSettings = { willReadFrequently: true };
let paint: CanvasRenderingContext2D | null | undefined;
/** A CSS colour as `element` computes it, as a background (never inherited): sRGB and alpha 0–1. */
function rgbaOf(element: HTMLElement, value: string) {
  paint ??= document.createElement("canvas").getContext("2d", READBACK);
  let fill = value;
  if (fromPage(value)) {
    element.style.backgroundColor = value;
    fill = getComputedStyle(element).backgroundColor;
    element.style.backgroundColor = "";
  }
  if (!paint) {
    return [0, 0, 0, 0];
  }
  paint.clearRect(0, 0, 1, 1);
  paint.fillStyle = "transparent";
  paint.fillStyle = fill;
  paint.fillRect(0, 0, 1, 1);
  return [...paint.getImageData(0, 0, 1, 1).data].map((byte) => byte / 255);
}

/** `top` (sRGB and alpha) laid over the opaque `ground`: how a translucent accent shows. */
function over(top: number[], ground: number[]) {
  const alpha = top[3] ?? 0;
  return ground.map((value, i) => (top[i] ?? 0) * alpha + value * (1 - alpha));
}

/** A setting as a finite number within its range, or its default. */
function within(live: Live, key: keyof typeof RANGE) {
  const [min = 0, max = 1, preset = 1] = RANGE[key];
  const value = live[key] ?? Number.NaN;
  return Number.isFinite(value) ? Math.min(Math.max(value, min), max) : preset;
}

/** Canvas pixels for a CSS size: the device ratio up to 2, within the pixel budget. */
function pixelsFor({ height, width }: { height: number; width: number }) {
  const ratio = Math.min(window.devicePixelRatio || 1, LIMITS.dpr);
  const area = Math.max(1, width * height * ratio ** 2);
  const fit = ratio * Math.min(1, Math.sqrt((isLite() ? LIMITS.lite : LIMITS.pixels) / area));
  return [width, height].map((side) => Math.max(1, Math.floor(side * fit)));
}

const fixedPanes = new WeakMap<HTMLElement, boolean>();

/** True for a pane that is fixed to the screen (the nav bar, a dialog) and does not scroll with the page. */
function onScreenOnly(element: HTMLElement) {
  let still = fixedPanes.get(element);
  if (still === undefined) {
    still = false;
    for (let at: HTMLElement | null = element; at && !still; at = at.parentElement) {
      still = getComputedStyle(at).position === "fixed";
    }
    fixedPanes.set(element, still);
  }
  return still;
}

/** The field on a canvas: each change asks for a frame, which asks for the next while it runs.
 * Without a scene (lost context, no link) it waits for the context to be restored. */
class Field {
  private readonly env: Env;
  private readonly motion = matchMedia("(prefers-reduced-motion: reduce)");
  private readonly stops: (() => void)[] = [];
  private scene: Scene | null = null;
  private live: Live | null = null;
  private box: { height: number; width: number };
  private onScreen = true;
  private frame = 0;
  private timer = 0;
  private last = 0;
  /** When something last moved over the field: until it settles, every screen refresh is drawn. */
  private active = 0;
  private cancelBuild = () => {};
  private time = LIMITS.start;
  private pointer = { over: false, pull: 0, x: 0, y: 0 };
  private panes = new Float32Array(PANE_LIMIT * 4);
  private shapes = new Float32Array(PANE_LIMIT * 4);
  private paneCount = 0;
  /** A frame was asked for (new settings, a resize), as opposed to the loop coming round. */
  private dirty = true;
  /** With `scrolls`: the overscan in CSS px, the tallest viewport seen, and where the canvas was last put. */
  private margin = 0;
  private tall = 0;
  private wide = 0;
  /** Two layers: how far the canvas is from the smoke's layout (canvas pixels, down), and how many of the
   * panes, listed first, are fixed to the screen. */
  private shift = 0;
  private still = 0;
  private placed = "";
  /** With `scrolls="page"`: how far down its track the canvas sits, in CSS px. */
  private down = 0;

  constructor(env: Env) {
    this.env = env;
    this.build();
    this.box = env.canvas.getBoundingClientRect();
    this.watch();
  }

  /** New settings, or a new theme: the colours read again, then a frame. */
  update(live: Live | null) {
    this.live = live ?? this.live;
    const { base = "", accent = "", ink = "" } = this.live ?? {};
    const read = (value: string) => rgbaOf(this.env.canvas, value);
    const ground = read(base);
    const colours = { accent: read(accent), base: ground, ink: read(ink) };
    const { gl } = this.env;
    for (const pass of this.scene ? [this.scene.smoke, this.scene.glass] : []) {
      gl.useProgram(pass.program);
      for (const [name, rgba] of Object.entries(colours)) {
        gl.uniform3fv(pass.at[name] ?? null, over(rgba, ground).slice(0, 3));
      }
    }
    this.wake();
  }

  dispose() {
    this.cancelBuild();
    window.clearTimeout(this.timer);
    cancelAnimationFrame(this.frame);
    for (const stop of this.stops) {
      stop();
    }
    this.release(null);
  }

  /** Compiles the scene in the background; the canvas fades in with its first frame. */
  private build() {
    this.cancelBuild();
    this.cancelBuild = buildScene(this.env.gl, (scene) => {
      this.release(scene);
      this.env.lost(!scene);
      this.update(null);
    });
  }

  /** Puts `next` in place of the scene and deletes the old GL objects (no-ops when lost). */
  private release(next: Scene | null) {
    const { gl } = this.env;
    const { scene } = this;
    if (scene) {
      gl.deleteProgram(scene.smoke.program);
      gl.deleteProgram(scene.glass.program);
      gl.deleteBuffer(scene.buffer);
      gl.deleteTexture(scene.texture);
      gl.deleteFramebuffer(scene.target);
    }
    this.scene = next;
  }

  private watch() {
    const root = this.env.canvas.parentElement ?? this.env.canvas;
    const resize = new ResizeObserver(() => this.see());
    const screen = new IntersectionObserver((seen) => this.see(seen));
    const theme = new MutationObserver(() => {
      // Fixed colours cannot change with the page. Smooth scrolling flips a class on <html> at every start and stop
      if ([this.live?.base, this.live?.accent, this.live?.ink].some((value) => fromPage(value ?? ""))) {
        this.update(null);
      }
    });
    const attributeFilter = ["class", "style", "data-theme"];
    theme.observe(document.documentElement, { attributeFilter });
    theme.observe(root, { attributeFilter }); // its own class: a new currentColor, say
    try {
      resize.observe(this.env.canvas, { box: "device-pixel-content-box" });
    } catch {
      resize.observe(this.env.canvas); // no device-pixel box (Safari): CSS size only
    }
    screen.observe(this.env.canvas);
    const scheme = matchMedia("(prefers-color-scheme: dark)");
    const on: [EventTarget, string, (event: Event) => void][] = [
      [this.motion, "change", () => this.wake()],
      [scheme, "change", () => this.update(null)],
      [document, "visibilitychange", () => this.wake()],
      [window, "resize", () => this.see()], // zoom: CSS size changes, device pixels may not
      [root, "pointermove", (event) => this.aim(event as PointerEvent)],
      [root, "pointerleave", () => this.aim(null)],
      [window, "scroll", () => this.follow()],
      [this.env.canvas, "webglcontextlost", (event) => this.rebuild(event)],
      [this.env.canvas, "webglcontextrestored", (event) => this.rebuild(event)],
    ];
    for (const [target, type, run] of on) {
      target.addEventListener(type, run);
      this.stops.push(() => target.removeEventListener(type, run));
    }
    this.stops.push(() => [resize, screen, theme].map((o) => o.disconnect()));
    this.stops.push(onGlassPanes(() => this.wake()));
  }

  private see(seen?: IntersectionObserverEntry[]) {
    this.box = this.env.canvas.getBoundingClientRect();
    this.onScreen = seen?.at(-1)?.isIntersecting ?? this.onScreen;
    this.wake();
  }

  /** The pointer over the element (centred, in its shorter side, y up), or gone. */
  private aim(event: PointerEvent | null) {
    const { canvas } = this.env;
    const { height, left, top, width } = canvas.getBoundingClientRect();
    const side = Math.max(1, Math.min(width, height));
    const [centreX, centreY] = [left + width / 2, top + height / 2];
    const x = event ? (event.clientX - centreX) / side : this.pointer.x;
    const y = event ? (centreY - event.clientY) / side : this.pointer.y;
    this.pointer = { ...this.pointer, over: event !== null, x, y };
  }

  /** A lost context draws nothing until it is restored; then the scene is built again. */
  private rebuild(event: Event) {
    event.preventDefault();
    this.release(null);
    this.env.lost(true);
    if (event.type === "webglcontextrestored") {
      this.build();
    }
  }

  private wake() {
    this.dirty = true;
    this.loop();
  }

  private loop() {
    window.clearTimeout(this.timer);
    this.timer = 0;
    this.frame ||= requestAnimationFrame(this.tick);
  }

  /** True when the canvas rides the page and is only put back when the viewport nears its end. */
  private rides() {
    return this.live?.scrolls === "page" && !this.pinned();
  }

  /** True on a touch screen with `scrolls`: the glow is fixed to the screen, the rims ride the page. */
  private pinned() {
    return !!this.live?.scrolls && !!this.env.screen;
  }

  /** The page is moving: draw at the screen's own rate until it settles. A touch screen scrolls without the
   * scripts, and the canvas goes with the page, so there the steady pace is enough and the finger keeps the
   * frame time. */
  private follow() {
    if (this.pinned() && isLite()) {
      this.loop(); // a weak phone: the rims are glued to the cards anyway, so the steady pace will do
      return;
    }
    this.active = performance.now();
    this.loop();
  }

  /** The next frame: at once while something moves, else after a pause that leaves the browser idle. */
  private next(now: number) {
    if (now - this.active < LIMITS.settle) {
      this.loop();
    } else if (!this.frame && !this.timer) {
      this.timer = window.setTimeout(() => this.loop(), isLite() ? 34 : 20);
    }
  }

  /** With `scrolls`: puts the canvas back over the viewport, with its overscan above and below. */
  private place() {
    const { canvas } = this.env;
    const track = canvas.parentElement;
    if (!(this.live?.scrolls && track)) {
      this.margin = 0;
      return;
    }
    // The tallest viewport so far: a phone's address bar sliding away must not resize the canvas mid-scroll
    if (this.wide !== window.innerWidth) {
      this.wide = window.innerWidth; // turned on its side: a new viewport, not the address bar
      this.tall = 0;
    }
    this.tall = Math.max(this.tall, window.innerHeight, Math.round(largeViewport()));
    const pinned = this.pinned();
    const onPage = this.rides();
    const slack = pinned ? RIMS : PAGE;
    const margin = Math.round(this.tall * (onPage || pinned ? slack.overscan : OVERSCAN));
    const y = Math.round(-track.getBoundingClientRect().top - margin);
    // On the page the canvas stays where it is while the viewport is well inside it: nothing to redraw
    const near = this.placed.startsWith(`${this.tall}:`) && Math.abs(y - this.down) < this.tall * slack.drift;
    const covered = (onPage || pinned) && near;
    const placed = `${this.tall}:${y}`;
    if (placed === this.placed || covered) {
      return;
    }
    this.placed = placed;
    this.margin = margin;
    this.down = y;
    // The smoke is painted again from the canvas's new place, in the same frame as the move
    this.dirty ||= onPage;
    canvas.style.height = `${this.tall + 2 * margin}px`;
    canvas.style.transform = `translate3d(0, ${y}px, 0)`;
    if (this.env.screen) {
      this.env.screen.style.height = `${this.tall}px`;
    }
    this.box = canvas.getBoundingClientRect();
  }

  /** Where the glass panes are over the canvas now, in canvas pixels; true when any has moved. */
  private readPanes() {
    const before = this.paneCount;
    if (!glassPanes.size) {
      this.paneCount = 0;
      return before !== 0;
    }
    const box = this.env.canvas.getBoundingClientRect();
    this.box = box;
    const [width = 1, height = 1] = pixelsFor(box);
    const [kx, ky] = [width / Math.max(1, box.width), height / Math.max(1, box.height)];
    const pinned = this.pinned();
    const shift = pinned ? (box.top + this.margin) * ky : 0;
    const slid = Math.abs(shift - this.shift) > 0.02;
    this.shift = shift;
    const seen: { area: number; pane: number[]; shape: number[]; still: boolean }[] = [];
    for (const [element, radius] of glassPanes) {
      const r = element.getBoundingClientRect();
      const side = Math.min(r.width, r.height);
      const out = r.right < box.left || r.left > box.right || r.bottom < box.top || r.top > box.bottom;
      if (side < 8 || out) {
        continue;
      }
      const bevel = paneBevel(side);
      const round = Math.min(Math.max(radius, bevel), side / 2);
      const [x, y] = [r.left + r.width / 2 - box.left, r.top + r.height / 2 - box.top];
      const still = pinned && onScreenOnly(element);
      seen.push({
        area: r.width * r.height,
        still,
        pane: [x * kx, height - y * ky - (still ? shift : 0), (r.width / 2) * kx, (r.height / 2) * ky],
        shape: [round * kx, bevel * kx, bevel * PANE_REACH * kx, Math.min(radius, side / 2) * kx],
      });
    }
    seen.sort((a, b) => b.area - a.area);
    seen.length = Math.min(seen.length, PANE_LIMIT);
    seen.sort((a, b) => Number(b.still) - Number(a.still));
    this.still = seen.filter(({ still }) => still).length;
    let moved = seen.length !== before || (slid && seen.length > this.still);
    seen.forEach(({ pane, shape }, i) => {
      for (let j = 0; j < 4; j++) {
        const [at, p, s] = [i * 4 + j, pane[j] ?? 0, shape[j] ?? 0];
        moved ||= Math.abs((this.panes[at] ?? 0) - p) > 0.02 || Math.abs((this.shapes[at] ?? 0) - s) > 0.02;
        this.panes[at] = p;
        this.shapes[at] = s;
      }
    });
    this.paneCount = seen.length;
    return moved;
  }

  private readonly tick = (now: number) => {
    this.frame = 0;
    const { live, motion, onScreen, scene } = this;
    const ready = !!(live && scene && (onScreen || live.scrolls)) && !document.hidden;
    if (!ready) {
      this.last = 0;
      return;
    }
    const running = !(live?.paused || motion.matches);
    this.place();
    // Panes that scroll or slide need the bend redrawn in step with them, not at the smoke's own pace
    const moved = this.readPanes();
    if (moved && !(this.pinned() && isLite())) {
      this.active = now;
    }
    const due = this.dirty || (running && now - this.last >= LIMITS.frame);
    if (due) {
      const step = running && this.last ? (now - this.last) / 1000 : 0;
      this.last = running ? now : 0;
      this.dirty = false;
      this.flow(Math.min(step, LIMITS.step));
    }
    if (due || moved) {
      this.draw(due);
    }
    if (running || glassPanes.size > 0 || live?.scrolls) {
      this.next(now);
    }
  };

  /** Moves the field on by `step` seconds. */
  private flow(step: number) {
    const { live, pointer } = this;
    if (!live) {
      return;
    }
    const goal = pointer.over && live.interactive ? 1 : 0;
    const pull = pointer.pull + (goal - pointer.pull) * (1 - Math.exp(-step * LIMITS.ease));
    this.pointer = { ...pointer, pull };
    this.time += step * within(live, "speed");
  }

  /** Draws the field; `fresh` when the smoke itself has moved on and not only the panes over it. */
  private draw(fresh: boolean) {
    const { live, scene } = this;
    const { canvas, gl } = this.env;
    if (!(live && scene)) {
      return;
    }
    const [width = 1, height = 1] = pixelsFor(this.box);
    if (canvas.width !== width || canvas.height !== height) {
      Object.assign(canvas, { height, width });
    }
    const [across, down] = [width, height].map((side) => Math.max(1, Math.round(side * LIMITS.smoke)));
    const resized = scene.grid.width !== across || scene.grid.height !== down;
    gl.bindBuffer(gl.ARRAY_BUFFER, scene.buffer);
    gl.bindTexture(gl.TEXTURE_2D, scene.texture);
    const repaint = fresh || resized;
    if (repaint) {
      this.drawSmoke(live, scene, across, down, resized);
    }
    const { screen } = this.env;
    if (!(screen && this.pinned())) {
      this.drawGlass(scene, { count: this.paneCount, first: 0, rims: 0, shift: 0 });
      canvas.style.opacity = "1";
      return;
    }
    if (repaint) {
      // The glow, with the bends of the panes that are fixed to the screen too, copied over in the same frame
      this.drawGlass(scene, { count: this.still, first: 0, rims: 0, shift: 0 });
      const edge = Math.round(this.margin * (height / Math.max(1, this.box.height)));
      const view = Math.max(1, height - 2 * edge);
      if (screen.width !== width || screen.height !== view) {
        Object.assign(screen, { height: view, width });
      }
      screen.getContext("2d", { alpha: false })?.drawImage(canvas, 0, edge, width, view, 0, 0, width, view);
      screen.style.opacity = "1";
    }
    this.drawGlass(scene, { count: this.paneCount - this.still, first: this.still, rims: 1, shift: this.shift });
    canvas.style.opacity = "1";
  }

  /** The smoke on the canvas, bent under `count` panes from the `first`; with `rims`, only the bent parts. */
  private drawGlass(scene: Scene, { count, first, rims, shift }: Record<"count" | "first" | "rims" | "shift", number>) {
    const { canvas, gl } = this.env;
    const { at, program } = scene.glass;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(program);
    gl.uniform1i(at.smoke ?? null, 0);
    gl.uniform2f(at.size ?? null, canvas.width, canvas.height);
    gl.uniform1f(at.seed ?? null, this.time);
    if (count > 0) {
      gl.uniform4fv(at.panes ?? null, this.panes.subarray(first * 4));
      gl.uniform4fv(at.shapes ?? null, this.shapes.subarray(first * 4));
    }
    gl.uniform1f(at.paneCount ?? null, count);
    gl.uniform1f(at.rims ?? null, rims);
    gl.uniform1f(at.shift ?? null, shift);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** The smoke, into its texture. */
  private drawSmoke(live: Live, scene: Scene, width: number, height: number, resized: boolean) {
    const { gl } = this.env;
    const { at, program } = scene.smoke;
    gl.bindFramebuffer(gl.FRAMEBUFFER, scene.target);
    if (resized) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, scene.texture, 0);
      scene.grid = { height, width };
    }
    // The field is laid out on the viewport; the overscan above and below it is more of the same field
    const perPx = this.box.height ? height / this.box.height : 0;
    const lift = this.margin * perPx;
    const onPage = this.rides() && this.margin > 0;
    const [across, tall] = [width, height - 2 * lift];
    const { pointer } = this;
    gl.useProgram(program);
    gl.viewport(0, 0, width, height);
    gl.uniform4f(at.view ?? null, across, tall, pointer.x, pointer.y);
    gl.uniform1f(at.lift ?? null, lift);
    gl.uniform1f(at.drop ?? null, onPage ? (this.down + this.margin) * perPx : 0);
    gl.uniform1f(at.wrap ?? null, onPage ? (PAGE.pools * tall) / Math.max(1, Math.min(across, tall)) : 0);
    gl.uniform4f(at.field ?? null, this.time, within(live, "scale"), within(live, "intensity"), pointer.pull);
    gl.uniform1f(at.ambient ?? null, within(live, "ambient"));
    gl.uniform1f(at.amount ?? null, within(live, "amount"));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

/** Hidden until the shaders are ready (they compile in the background), then in with the first frame. */
const FADE_IN = { opacity: 0, transition: "opacity 0.5s ease-out" };

/** A WebGL field in the theme's colours behind its children; `contain: paint` holds the canvas. */
export function ShaderArt({
  speed,
  intensity,
  ambient,
  amount,
  scale,
  interactive = true,
  paused = false,
  scrolls = false,
  colors,
  className,
  children,
}: ShaderArtProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const screenRef = useRef<HTMLCanvasElement>(null);
  const fieldRef = useRef<Field | null>(null);
  const [fallback, setFallback] = useState(false);
  const base = colors?.base ?? "var(--background)";
  const accent = colors?.accent ?? "var(--primary)";
  const ink = colors?.ink ?? "var(--foreground)";

  useEffect(() => {
    const canvas = canvasRef.current;
    const screen = screenRef.current;
    const gl = canvas?.getContext("webgl", { alpha: !!screen, antialias: false, depth: false });
    const env = canvas && gl ? { canvas, gl, lost: setFallback, screen } : null;
    if (gl && isSoftwareGl(gl)) {
      setLite();
    }
    const field = env && new Field(env);
    fieldRef.current = field;
    setFallback(!gl);
    return () => field?.dispose();
  }, []);

  useEffect(() => {
    const live = { accent, ambient, amount, base, ink, intensity, interactive, paused, scrolls };
    fieldRef.current?.update({ ...live, scale, speed });
  }, [accent, ambient, amount, base, ink, intensity, interactive, paused, scale, scrolls, speed]);

  const cssGlow = `radial-gradient(120% 90% at 20% 0%, color-mix(in oklab, ${accent} 30%, transparent), transparent 70%)`;
  const backgroundImage = fallback ? cssGlow : "none";
  const root = { backgroundColor: base, backgroundImage, contain: "paint" };
  if (scrolls) {
    // The root stays where `className` puts it and paints the base colour; the canvas sits in a track as tall
    // as the page, scrolls with it, and is moved back over the viewport (on each frame, or with "page" only
    // when the viewport nears its end)
    return (
      <>
        <div className={className} data-renderer={fallback ? "css" : "webgl"} data-slot="shader-art" style={root}>
          {children}
        </div>
        {TOUCH?.matches ? (
          <canvas
            aria-hidden="true"
            className="pointer-events-none fixed top-0 left-0 -z-10 w-full"
            data-slot="shader-art-screen"
            hidden={fallback}
            ref={screenRef}
            style={{ height: "100lvh", ...FADE_IN }}
          />
        ) : null}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 -z-10"
          hidden={fallback}
          style={{ contain: "paint", overflow: "clip" }}
        >
          <canvas className="absolute top-0 left-0 w-full" ref={canvasRef} style={{ height: "100vh", ...FADE_IN }} tabIndex={-1} />
        </div>
      </>
    );
  }
  return (
    <div
      className={className}
      data-renderer={fallback ? "css" : "webgl"}
      data-slot="shader-art"
      style={root}
    >
      <canvas
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 h-full w-full"
        hidden={fallback}
        ref={canvasRef}
        style={FADE_IN}
        tabIndex={-1}
      />
      {children}
    </div>
  );
}

export default ShaderArt;
