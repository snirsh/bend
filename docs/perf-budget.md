# Performance budget: logging screen

The logging screen is opened mid-set, between racks, on a phone. It has to be usable within a couple of seconds of a cold load on a mid-range phone, then never wait on the network again. This budget is set before any UI code and `bun run size` enforces the byte caps in CI.

## Measurement conditions

- **Cold load.** Lighthouse mobile defaults: simulated slow 4G (150 ms RTT, 1.6 Mbps down), 4x CPU slowdown, Moto G Power viewport. Run `npx lighthouse` headless against the production build served by `vite preview`, 3 runs, report the median.
- **Field thresholds** come from web.dev Core Web Vitals ("good" at the 75th percentile): LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1. Lighthouse scores TBT as the lab stand-in for INP, with 200 ms as its "good" control point on mobile.

## Byte caps (production build, gzip)

| Asset                                                                            | Cap                                         | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Initial JS (all `<script>` and modulepreload chunks reachable from `index.html`) | 90.5 KB                                     | React 19 + react-dom is about 60 KB gzip. The rest covers UI SDK parts, the engine and the app. Preact compat would cut this sharply but only counts if UI SDK works on it.                                                                                                                                                                                                                                                                                                                                                  |
| Lazy JS outside the 3D scene                                                     | 18 KB                                       | Includes the history screens, workout sheet and move JSON.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Lazy 3D JS                                                                       | 146 KB                                      | Only the dynamic `figurine3d` entry gets this allowance. It bundles Three.js, the rig, equipment, movement sampling and playback.                                                                                                                                                                                                                                                                                                                                                                                            |
| CSS                                                                              | 8 KB                                        | One stylesheet, hand-written from the mockup tokens. `@ui-sdk/core/web.css` is not imported wholesale.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Fonts                                                                            | 60 KB total (raw woff2, already compressed) | The mockup's two variable fonts are 140 KB together. Subset both to Basic Latin plus the glyphs the UI uses (`× − ✓ · ’ …`), keep the weight axis. Preload only fonts that render in the first paint: both do (Geist for the text, Geist Mono for the weight and reps numbers). Measured with applied mobile throttling: without the Mono preload it lands 0.56 s after first paint, so the numbers paint in a fallback face and swap (CLS 0.0003); with it, Mono is ready 0.45 s before first paint at a cost of 43 ms FCP. |
| Service worker                                                                   | 3 KB                                        | Hand-written precache, no workbox runtime.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

The size check (`bun run size`) reads `dist/`, gzips each JS and CSS file at level 9, and fails when a cap is exceeded. It also fails on font bytes over the cap.

## Timing targets (Lighthouse mobile, median of 3)

| Metric            | Target                | Lighthouse "good" |
| ----------------- | --------------------- | ----------------- |
| Performance score | ≥ 95                  | 90                |
| FCP               | ≤ 1.8 s               | 1.8 s             |
| LCP               | ≤ 2.0 s               | 2.5 s             |
| TBT               | ≤ 100 ms              | 200 ms            |
| CLS               | 0 (≤ 0.02 hard limit) | 0.1               |
| Speed Index       | ≤ 2.5 s               | 3.4 s             |

LCP is the big weight number or the exercise title. Both are text, so LCP is bounded by HTML + JS + CSS + one font. `font-display: swap` keeps text visible while the font loads. Until Geist Mono arrives, the numbers use `Geist Mono Fallback`, a local monospace given Geist Mono's ascent, descent and line gap. The fields reserve their size, and the lines above them have fixed heights, so the swap moves no box and no number in a field or timer. `e2e/workout-layout.spec.ts` holds the fonts back on a reload into a workout and checks that every box on the logging screen keeps its exact place. Proportional text, such as the exercise heading, can still slide a few pixels along its line when the fonts arrive after the first paint (CLS 0.0002 with the fonts held back 1.5 s). With the preloads, both fonts are ready before the first paint (see the Fonts row), so a normal load has nothing to swap.

## INP (lab proxy)

INP needs real interactions, so it is measured locally with Playwright on the production build:

1. Chromium at 390x844, CPU throttled 4x through CDP `Emulation.setCPUThrottlingRate`.
2. A `PerformanceObserver` for `event` entries with `durationThreshold: 16` is installed before interacting.
3. Tap the weight `+` stepper 10 times, tap an RIR segment, then tap "Log set".
4. Report the worst `duration` per interaction (`interactionId > 0`). Target: worst ≤ 100 ms, hard limit 200 ms.

## Runtime rules that protect the budget

- Load Three.js and the scene on idle after a movement slot mounts. Keep the poster or static icon in the reserved space until the first frame. Keep that still if the chunk is unavailable offline, WebGL 2 is unavailable, or the context is lost. The service worker precaches the scene with the rest of the build. The size check requires a separate scene chunk and verifies its presence in the precache.
- Cap pixel density at 2. Pause playback offscreen and in hidden tabs. Reduced motion starts at the key pose with keyboard step controls. Release the renderer, context, materials and geometries when the slot closes or changes moves.
- No analytics or third-party requests. The only network traffic is the app's own shell, which the service worker serves after the first load, a check of `/sw.js` for a new build when the app loads or is shown again (at most once a minute), and five background calls to its own `/api` that nothing waits on: the sign-in check (asked again when the device comes back online or the app back into view, only while the app is local), the session sync (only sessions the server has not acknowledged, 25 per request, each request limited to 15 s), the history read after each sync run (`GET /api/sessions`, only sessions stored after the last one on the device plus the 50 before it, 50 per page, each request limited to 15 s), one read of the trainer feed each time the app signs in or the device comes back online, and one read of `GET /api/progress` each time Progress opens or the device comes back online while it is open.
- Timers recompute from absolute timestamps and wake only when the shown second changes (and when the page is shown again); no per-frame work.
- IndexedDB reads happen once at startup, in parallel with the first render of the shell.
