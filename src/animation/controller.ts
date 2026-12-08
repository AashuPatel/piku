import { ANIMATION_LIFECYCLES, PRIORITY } from "./lifecycles";
import type { SpriteStore } from "./spriteStore";
import type {
  AnimationLifecycleSpec,
  AnimationPhase,
  AnimationPriority,
  AnimationStateName,
  AutonomousMode,
  BaseAnimationState,
  CuteMoment,
  FrameSnapshot,
  PhaseSequence,
} from "./types";

type FrameListener = (snapshot: FrameSnapshot) => void;
type CuteMomentListener = (moment: CuteMoment) => void;
type BubbleDismissListener = () => void;

/** All 17 paired bubble messages (random 40-60 min cadence, loops until mouse interaction or 30-min vanish). */
export const AMBIENT_MOMENTS: readonly CuteMoment[] = [
  { animation: "peek", message: "psst..." },
  { animation: "cloud", message: "I found a pretty cloud today ☁️" },
  { animation: "wave", message: "Hehe, hi! ♡" },
  { animation: "snack", message: "It's snack time. I don't make the rules." },
  { animation: "tea", message: "Cozy sip of tea? 🍵" },
  { animation: "stretch", message: "Big stretch! Feels nice, right?" },
  { animation: "working", message: "Typing away right alongside you~" },
  { animation: "break", message: "Vibing to a cozy little tune ♪" },
  { animation: "focused", message: "We've got this!" },
  { animation: "thinking", message: "Hmm... wondering what's next." },
  { animation: "curious", message: "Ooh, what are we looking at?" },
  { animation: "content", message: "Just happy sitting here with you ♡" },
  { animation: "blush", message: "Hehe, cozy vibes today~" },
  { animation: "excited", message: "Yay! Good energy right now!" },
  { animation: "celebration", message: "Little cheer for your day!" },
  { animation: "surprised", message: "Oh! Did you see that?" },
  { animation: "happy", message: "Hope your day feels gentle ♡" },
];

/** 10 looping animations eligible for silent periodic autonomous loops (every 20-30 min, 3-min run, NO bubble). */
export const PERIODIC_LOOP_STATES: readonly AnimationStateName[] = [
  "wave",
  "content",
  "blush",
  "thinking",
  "focused",
  "working",
  "break",
  "snack",
  "tea",
  "cloud",
];

export const BLINK_MIN_MS = 3500;
export const BLINK_MAX_MS = 7500;

/** Persistent bubble moments: random 40-60 min gap, auto-vanish after 30 min if unacknowledged. */
export const BUBBLE_MIN_MS = 40 * 60 * 1000;
export const BUBBLE_MAX_MS = 60 * 60 * 1000;
export const BUBBLE_MAX_DURATION_MS = 30 * 60 * 1000;

/** Periodic autonomous loop (no bubble): random 20-30 min gap, runs for 3 min or until mouse interaction. */
export const PERIODIC_LOOP_MIN_MS = 20 * 60 * 1000;
export const PERIODIC_LOOP_MAX_MS = 30 * 60 * 1000;
export const PERIODIC_LOOP_DURATION_MS = 3 * 60 * 1000;

export interface TimingConfig {
  blinkMinMs: number;
  blinkMaxMs: number;
  bubbleMinMs: number;
  bubbleMaxMs: number;
  bubbleMaxDurationMs: number;
  periodicLoopMinMs: number;
  periodicLoopMaxMs: number;
  periodicLoopDurationMs: number;
}

const DEFAULT_TIMINGS: TimingConfig = {
  blinkMinMs: BLINK_MIN_MS,
  blinkMaxMs: BLINK_MAX_MS,
  bubbleMinMs: BUBBLE_MIN_MS,
  bubbleMaxMs: BUBBLE_MAX_MS,
  bubbleMaxDurationMs: BUBBLE_MAX_DURATION_MS,
  periodicLoopMinMs: PERIODIC_LOOP_MIN_MS,
  periodicLoopMaxMs: PERIODIC_LOOP_MAX_MS,
  periodicLoopDurationMs: PERIODIC_LOOP_DURATION_MS,
};

export interface ControllerOptions {
  enableRandomBlink?: boolean;
  enableAmbientMoments?: boolean;
  initialBaseState?: BaseAnimationState;
  timings?: Partial<TimingConfig>;
}

export interface PlayOptions {
  priority?: AnimationPriority;
  restartIfSame?: boolean;
}

interface PreDragSnapshot {
  state: AnimationStateName;
  phase: AnimationPhase;
  phaseStep: number;
  remainingLoopCycles: number | null;
  priority: AnimationPriority;
  baseState: BaseAnimationState;
}

function initialPhaseFor(
  spec: AnimationLifecycleSpec,
  sustainBubbleLoop = false
): AnimationPhase {
  if (spec.behavior === "static_hold" && spec.hold) return "hold";
  if (spec.enter) return "enter";
  if (sustainBubbleLoop && (spec.loop || spec.bubbleLoop)) return "loop";
  if (spec.play) return "play";
  if (spec.loop) return "loop";
  if (spec.exit) return "exit";
  return "loop";
}

function sequenceForPhase(
  spec: AnimationLifecycleSpec,
  phase: AnimationPhase,
  sustainBubbleLoop = false
): PhaseSequence | null {
  switch (phase) {
    case "enter":
      return spec.enter ?? null;
    case "loop":
      return spec.loop ?? (sustainBubbleLoop ? spec.bubbleLoop ?? spec.play ?? null : null);
    case "play":
      return spec.play ?? null;
    case "exit":
      return spec.exit ?? null;
    case "hold":
      return spec.hold ?? null;
  }
}

function isBaseState(state: AnimationStateName): state is BaseAnimationState {
  return state === "idle" || state === "sleep" || state === "late_night";
}

function isPassiveState(state: AnimationStateName): boolean {
  return isBaseState(state) || state === "blink";
}

function randomBetween(minMs: number, maxMs: number): number {
  const lo = Math.max(0, minMs);
  const hi = Math.max(lo, maxMs);
  return lo + Math.random() * (hi - lo);
}

/**
 * Pure timer-driven, phase-aware animation FSM (no 60fps requestAnimationFrame polling).
 *
 * Priority hierarchy (high -> low):
 *   DIRECT (100: click, drag)
 *   > SYSTEM (90: sleep, yawn, late_night, paused)
 *   > EXPLICIT (70: explicit play reactions)
 *   > BUBBLE (55: 40-60 min persistent bubble moment, loops until mouse interaction or 30 min vanish)
 *   > AMBIENT (40: 20-30 min silent periodic loop, runs for 3 min or until mouse interaction)
 *   > IDLE (0: idle, blink)
 */
export class AnimationController {
  private readonly store: SpriteStore;
  private readonly enableRandomBlink: boolean;
  private readonly timings: TimingConfig;
  private enableAmbientMoments: boolean;

  private baseState: BaseAnimationState;
  private currentState: AnimationStateName;
  private currentPhase: AnimationPhase;
  private phaseStep = 0;
  private remainingLoopCycles: number | null = null;
  private activePriority: AnimationPriority;

  private activeAutonomousMode: AutonomousMode = "none";
  private pendingGracefulExit = false;
  private blinkQueued = false;
  private suspended = false;
  private dragging = false;
  private preDragSnapshot: PreDragSnapshot | null = null;
  private lastMomentIdx = -1;
  private lastPeriodicLoopIdx = -1;
  private transitionSeq = 0;

  private frameTimer: number | null = null;
  private blinkTimer: number | null = null;
  private bubbleScheduleTimer: number | null = null;
  private bubbleExpireTimer: number | null = null;
  private periodicScheduleTimer: number | null = null;
  private periodicDurationTimer: number | null = null;

  private readonly frameListeners = new Set<FrameListener>();
  private readonly momentListeners = new Set<CuteMomentListener>();
  private readonly bubbleDismissListeners = new Set<BubbleDismissListener>();

  constructor(store: SpriteStore, options: ControllerOptions = {}) {
    this.store = store;
    this.enableRandomBlink = options.enableRandomBlink ?? true;
    this.enableAmbientMoments = options.enableAmbientMoments ?? false;
    this.timings = { ...DEFAULT_TIMINGS, ...(options.timings ?? {}) };
    this.baseState = options.initialBaseState ?? "idle";
    this.currentState = this.baseState;

    const spec = ANIMATION_LIFECYCLES[this.currentState];
    this.currentPhase = initialPhaseFor(spec, false);
    this.phaseStep = 0;
    this.remainingLoopCycles = spec.loopCycles ?? null;
    this.activePriority = this.baseState === "idle" ? PRIORITY.IDLE : PRIORITY.SYSTEM;
  }

  public start(): void {
    this.suspended = false;
    this.notifyFrame();
    if (this.dragging) {
      return;
    }
    this.scheduleNextFrame();
    this.syncPassiveTimers();
  }

  public stop(): void {
    this.suspended = true;
    this.cancelAutonomousMode({ dismissBubble: true });
    this.clearAllTimers();
  }

  public setSuspended(suspended: boolean): void {
    if (this.suspended === suspended) return;
    if (suspended) {
      this.stop();
    } else {
      this.start();
    }
  }

  public getAutonomousMode(): AutonomousMode {
    return this.activeAutonomousMode;
  }

  /**
   * Updates the authoritative system/base state ("idle" | "sleep" | "late_night").
   * Respects active direct interactions (drag/click), cleanly dismisses any active
   * bubble or periodic loop when entering sleep/late_night, cancels stale enters,
   * and plays sustained exit animations when leaving a sustained loop.
   */
  public setBaseState(
    nextBase: BaseAnimationState,
    options: { transition?: AnimationStateName; immediate?: boolean } = {}
  ): void {
    if (this.baseState === nextBase) return;
    const prevBase = this.baseState;
    this.baseState = nextBase;
    this.blinkQueued = false;

    // Entering sleep or late_night supersedes any active bubble moment or periodic loop
    if (nextBase !== "idle") {
      this.cancelAutonomousMode({ dismissBubble: true });
    }

    // While dragging, record the new authoritative baseState and keep static drag_03 visible until release.
    if (this.dragging) {
      return;
    }

    // Never interrupt an active direct interaction (click) immediately; it will settle to baseState when done.
    if (this.activePriority >= PRIORITY.DIRECT) {
      this.syncPassiveTimers();
      return;
    }

    const curSpec = ANIMATION_LIFECYCLES[this.currentState];
    const isSustainedLoop =
      curSpec.behavior === "enter_loop_exit" && curSpec.loopCycles === null;

    if (isSustainedLoop && this.currentState === prevBase) {
      if (this.currentPhase === "enter") {
        // Policy: cancel enter safely and transition immediately — never play stale enter frames
        this.transitionTo(nextBase, nextBase === "idle" ? PRIORITY.IDLE : PRIORITY.SYSTEM);
      } else if (this.currentPhase === "loop" && curSpec.exit && !options.immediate) {
        // Deliberate wake / exit transition out of sustained sleep or late_night
        this.beginPhase("exit");
      } else if (this.currentPhase === "exit" && nextBase !== "idle") {
        // System state escalated again during exit -> switch cleanly to new base
        this.transitionTo(nextBase, PRIORITY.SYSTEM);
      }
      this.syncPassiveTimers();
      return;
    }

    // Entering sleep/late_night (system state priority 90) interrupts passive, periodic, and bubble states
    if (nextBase !== "idle" && this.activePriority < PRIORITY.SYSTEM) {
      if (
        options.transition &&
        prevBase === "idle" &&
        nextBase === "sleep" &&
        options.transition in this.store.manifest.states
      ) {
        this.transitionTo(options.transition, PRIORITY.SYSTEM);
      } else {
        this.transitionTo(nextBase, PRIORITY.SYSTEM);
      }
      this.syncPassiveTimers();
      return;
    }

    // Switching back to idle while in a passive state (or stale yawn/blink)
    if (isPassiveState(this.currentState) || this.currentState === "yawn") {
      this.transitionTo(nextBase, nextBase === "idle" ? PRIORITY.IDLE : PRIORITY.SYSTEM);
    }

    this.syncPassiveTimers();
  }

  /**
   * Request a graceful exit on a currently active sustained loop (finishes current loop cycle
   * before entering exit phase, unless already exiting).
   */
  public requestGracefulExit(): void {
    const spec = ANIMATION_LIFECYCLES[this.currentState];
    if (
      spec.behavior === "enter_loop_exit" &&
      spec.loopCycles === null &&
      this.currentPhase === "loop"
    ) {
      this.pendingGracefulExit = true;
    }
  }

  /**
   * Called whenever the user interacts with Piku via mouse (hover over Piku's silhouette,
   * pointerdown/click, or drag).
   * - If a persistent bubble moment is active: dismisses the bubble, cancels the 30-min timer,
   *   and cleanly exits the looping animation back to idle (on hover) or hands off to click/drag.
   * - If a silent periodic 3-min loop is active: cancels the 3-min timer and cleanly exits
   *   back to idle (on hover) or hands off to click/drag.
   * - Otherwise no-op (returns false).
   */
  public acknowledgeInteraction(kind: "hover" | "click" | "drag" = "hover"): boolean {
    if (this.activeAutonomousMode === "none") {
      return false;
    }

    const wasBubble = this.activeAutonomousMode === "bubble_moment";
    const wasPhase = this.currentPhase;
    const spec = ANIMATION_LIFECYCLES[this.currentState];

    this.cancelAutonomousMode({ dismissBubble: wasBubble });
    this.activePriority = PRIORITY.IDLE;
    this.remainingLoopCycles = null;

    if (kind === "drag" || this.dragging || this.suspended) {
      return true;
    }

    if (wasPhase === "loop" && spec.exit) {
      this.beginPhase("exit");
    } else {
      this.settleToBaseState();
    }
    this.syncPassiveTimers();

    return true;
  }

  /**
   * Play a specific animation state subject to priority & interruption policy:
   *  - Direct (100) > System (90) > Explicit (70) > Bubble (55) > Ambient (40) > Idle (0).
   *  - Active static drag cannot be interrupted by play().
   *  - Re-requesting an already-active animation does not restart it unless restartIfSame is true.
   *  - Higher-priority play() cleanly cancels any active bubble moment or periodic loop.
   */
  public play(state: AnimationStateName, options: PlayOptions = {}): void {
    if (this.dragging) return;
    if (!(state in this.store.manifest.states)) return;

    if (state === "drag") {
      this.startDrag();
      return;
    }

    if (state === "blink") {
      if (this.currentState !== "idle" || this.baseState !== "idle") return;
      this.transitionTo("blink", PRIORITY.IDLE);
      return;
    }

    const spec = ANIMATION_LIFECYCLES[state];
    const reqPriority: AnimationPriority = options.priority ?? spec.defaultPriority;
    const restartIfSame = options.restartIfSame ?? spec.restartIfSame ?? false;

    // Avoid unnecessary restart when re-requesting an already-active animation (unless explicitly configured)
    if (
      this.currentState === state &&
      this.currentPhase !== "exit" &&
      this.activeAutonomousMode === "none" &&
      !restartIfSame
    ) {
      return;
    }

    // Priority check: lower priority cannot interrupt higher-priority active animations
    if (this.currentState !== "idle" && reqPriority < this.activePriority) {
      return;
    }

    // Ambient one-off play() must never interrupt active one-shots, reactions, bubbles, sleep, or pause
    if (
      reqPriority === PRIORITY.AMBIENT &&
      (this.baseState !== "idle" ||
        this.currentState !== "idle" ||
        this.activeAutonomousMode !== "none")
    ) {
      return;
    }

    // Any explicit/direct/system play() supersedes an active autonomous loop or bubble cleanly
    if (this.activeAutonomousMode !== "none" && reqPriority > this.activePriority) {
      this.cancelAutonomousMode({ dismissBubble: true });
    }

    // Direct base-state requests update authoritative baseState cleanly
    if (isBaseState(state)) {
      this.baseState = state;
      if (state !== "idle") {
        this.cancelAutonomousMode({ dismissBubble: true });
      }
      this.syncPassiveTimers();
    }

    this.blinkQueued = false;
    this.transitionTo(
      state,
      isBaseState(state) && state === "idle" ? PRIORITY.IDLE : reqPriority
    );
  }

  /**
   * Enters static drag hold showing ONLY drag_03.png (0-based frameIndex = 2) with zero looping.
   * Any active bubble moment or periodic loop is acknowledged/cancelled so releasing drag
   * restores the authoritative base state instead of resuming a dismissed autonomous loop.
   */
  public startDrag(): void {
    if (this.dragging) return;
    if (!("drag" in this.store.manifest.states)) return;

    if (this.activeAutonomousMode !== "none") {
      this.cancelAutonomousMode({ dismissBubble: true });
    }

    // Preserve exact phase for sustained base states (idle / sleep / late_night);
    // transient animations (bubbles, periodic loops, exits, clicks) always settle to authoritative baseState on release.
    const preserveExact =
      isBaseState(this.currentState) && this.currentState === this.baseState;
    const restoreSpec = ANIMATION_LIFECYCLES[this.baseState];
    this.preDragSnapshot = preserveExact
      ? {
          state: this.currentState,
          phase: this.currentPhase,
          phaseStep: this.phaseStep,
          remainingLoopCycles: this.remainingLoopCycles,
          priority: this.activePriority,
          baseState: this.baseState,
        }
      : {
          state: this.baseState,
          phase: initialPhaseFor(restoreSpec, false),
          phaseStep: 0,
          remainingLoopCycles: restoreSpec.loopCycles ?? null,
          priority: this.baseState === "idle" ? PRIORITY.IDLE : PRIORITY.SYSTEM,
          baseState: this.baseState,
        };

    this.dragging = true;
    this.pendingGracefulExit = false;
    this.blinkQueued = false;
    const seq = ++this.transitionSeq;
    this.clearAllTimers();

    this.currentState = "drag";
    this.currentPhase = "hold";
    this.phaseStep = 0;
    this.remainingLoopCycles = null;
    this.activePriority = PRIORITY.DIRECT;

    if (!this.store.hasStateLoaded("drag")) {
      void this.store.ensureStateLoaded("drag").then(() => {
        if (!this.dragging || this.transitionSeq !== seq || this.suspended) return;
        this.notifyFrame();
      });
    }
    this.notifyFrame();
  }

  /**
   * Exits drag immediately and restores the currently valid state:
   * - If system state changed during drag (e.g. became paused/sleeping/late_night or woke up),
   *   the new authoritative baseState wins over the stale pre-drag snapshot.
   * - Otherwise restores the exact pre-drag state & phase cleanly without flicker.
   */
  public endDrag(): void {
    if (!this.dragging) {
      if (this.currentState === "drag") {
        this.transitionTo(
          this.baseState,
          this.baseState === "idle" ? PRIORITY.IDLE : PRIORITY.SYSTEM
        );
      }
      return;
    }

    const prev = this.preDragSnapshot;
    this.dragging = false;
    this.preDragSnapshot = null;
    this.pendingGracefulExit = false;
    this.blinkQueued = false;
    ++this.transitionSeq;
    this.clearAllTimers();

    if (
      prev &&
      this.baseState === prev.baseState &&
      prev.state in this.store.manifest.states &&
      this.store.hasValidFrames(prev.state)
    ) {
      const spec = ANIMATION_LIFECYCLES[prev.state];
      const seq = sequenceForPhase(spec, prev.phase, false);
      if (seq && seq.frames.length > 0) {
        this.currentState = prev.state;
        this.currentPhase = prev.phase;
        this.phaseStep = Math.min(Math.max(0, prev.phaseStep), seq.frames.length - 1);
        this.remainingLoopCycles = prev.remainingLoopCycles;
        this.activePriority = prev.priority;
      } else {
        this.applyStateNow(
          this.baseState,
          this.baseState === "idle" ? PRIORITY.IDLE : PRIORITY.SYSTEM
        );
        this.syncPassiveTimers();
        return;
      }
    } else {
      // Authoritative baseState changed during drag -> enter new valid baseState cleanly
      this.applyStateNow(
        this.baseState,
        this.baseState === "idle" ? PRIORITY.IDLE : PRIORITY.SYSTEM
      );
      this.syncPassiveTimers();
      return;
    }

    this.notifyFrame();
    if (!this.suspended) {
      this.scheduleNextFrame();
      this.syncPassiveTimers();
    }
  }

  public setAmbientMomentsEnabled(enabled: boolean): void {
    if (this.enableAmbientMoments === enabled) return;
    this.enableAmbientMoments = enabled;
    if (!enabled) {
      const wasActive = this.activeAutonomousMode !== "none";
      this.cancelAutonomousMode({ dismissBubble: true });
      this.clearAutonomousScheduleTimers();
      if (wasActive && !this.dragging && !this.suspended) {
        this.settleToBaseState();
      }
    } else {
      this.syncPassiveTimers();
    }
  }

  /**
   * Triggers one of the 17 persistent bubble moments:
   * - Priority: PRIORITY.BUBBLE (55) — cleanly supersedes idle, blink, or a silent periodic loop,
   *   but NEVER interrupts an existing bubble moment, explicit reaction, sleep/late_night, click, or drag.
   * - Loops its animation indefinitely until mouse interaction (hover/click/drag) OR 30-min vanish.
   * - Emits the speech bubble ONLY after sprite decoding succeeds and transition is still current.
   */
  public triggerBubbleMoment(forcedState?: AnimationStateName): CuteMoment | null {
    if (
      !this.enableAmbientMoments ||
      this.suspended ||
      this.dragging ||
      this.baseState !== "idle" ||
      this.activeAutonomousMode === "bubble_moment" ||
      this.activePriority >= PRIORITY.BUBBLE
    ) {
      return null;
    }

    // Cancel any running silent periodic loop cleanly before starting the bubble moment
    if (this.activeAutonomousMode === "periodic_loop") {
      this.cancelAutonomousMode({ dismissBubble: false });
    }

    let moment: CuteMoment;
    if (forcedState) {
      const found = AMBIENT_MOMENTS.find((m) => m.animation === forcedState);
      if (!found) return null;
      moment = found;
    } else {
      let idx = Math.floor(Math.random() * AMBIENT_MOMENTS.length);
      if (idx === this.lastMomentIdx) {
        idx = (idx + 1) % AMBIENT_MOMENTS.length;
      }
      this.lastMomentIdx = idx;
      moment = AMBIENT_MOMENTS[idx];
    }

    this.startAutonomousAnimation(moment.animation, "bubble_moment", moment);
    return moment;
  }

  /** Backwards-compatible alias for triggering a bubble moment. */
  public triggerAmbientMoment(forcedState?: AnimationStateName): CuteMoment | null {
    return this.triggerBubbleMoment(forcedState);
  }

  /**
   * Triggers a silent periodic autonomous loop (NO speech bubble):
   * - Picks randomly (no immediate repeat) from the 10 looping animations.
   * - Runs continuously for 3 minutes (or until mouse interaction / higher-priority interruption).
   * - Priority: PRIORITY.AMBIENT (40) — NEVER interrupts a bubble moment, explicit reaction,
   *   sleep/late_night, click, or drag.
   */
  public triggerPeriodicLoop(forcedState?: AnimationStateName): AnimationStateName | null {
    if (
      !this.enableAmbientMoments ||
      this.suspended ||
      this.dragging ||
      this.baseState !== "idle" ||
      this.activeAutonomousMode !== "none" ||
      this.activePriority > PRIORITY.IDLE
    ) {
      return null;
    }

    let state: AnimationStateName;
    if (forcedState) {
      if (!PERIODIC_LOOP_STATES.includes(forcedState)) return null;
      state = forcedState;
    } else {
      let idx = Math.floor(Math.random() * PERIODIC_LOOP_STATES.length);
      if (idx === this.lastPeriodicLoopIdx) {
        idx = (idx + 1) % PERIODIC_LOOP_STATES.length;
      }
      this.lastPeriodicLoopIdx = idx;
      state = PERIODIC_LOOP_STATES[idx];
    }

    this.startAutonomousAnimation(state, "periodic_loop", null);
    return state;
  }

  public getSnapshot(): FrameSnapshot {
    const cfg = this.store.manifest.states[this.currentState];
    const spec = ANIMATION_LIFECYCLES[this.currentState];
    const sustainBubble = this.activeAutonomousMode === "bubble_moment";
    const seq = sequenceForPhase(spec, this.currentPhase, sustainBubble);
    const frameIndex =
      seq && seq.frames.length > 0
        ? seq.frames[Math.min(this.phaseStep, seq.frames.length - 1)]
        : 0;
    const fps = seq ? seq.fps : cfg.fps;

    return {
      state: this.currentState,
      phase: this.currentPhase,
      frameIndex,
      frameCount: cfg.frames,
      fps,
      bitmap: this.store.getFrame(this.currentState, frameIndex),
      autonomousMode: this.activeAutonomousMode,
    };
  }

  public onFrameChange(listener: FrameListener): () => void {
    this.frameListeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.frameListeners.delete(listener);
    };
  }

  public onCuteMoment(listener: CuteMomentListener): () => void {
    this.momentListeners.add(listener);
    return () => {
      this.momentListeners.delete(listener);
    };
  }

  public onBubbleDismiss(listener: BubbleDismissListener): () => void {
    this.bubbleDismissListeners.add(listener);
    return () => {
      this.bubbleDismissListeners.delete(listener);
    };
  }

  private startAutonomousAnimation(
    state: AnimationStateName,
    mode: "bubble_moment" | "periodic_loop",
    moment: CuteMoment | null
  ): void {
    if (!(state in this.store.manifest.states)) {
      this.syncPassiveTimers();
      return;
    }

    const seq = ++this.transitionSeq;
    const priority = mode === "bubble_moment" ? PRIORITY.BUBBLE : PRIORITY.AMBIENT;

    // Reserve mode immediately so concurrent timers or async loads cannot race
    this.activeAutonomousMode = mode;
    this.activePriority = priority;
    this.blinkQueued = false;
    this.clearBlinkTimer();
    if (mode === "bubble_moment") {
      this.clearBubbleScheduleTimer();
      this.clearPeriodicScheduleTimer();
      this.clearPeriodicDurationTimer();
    } else {
      this.clearPeriodicScheduleTimer();
    }

    const activate = () => {
      if (
        this.transitionSeq !== seq ||
        this.suspended ||
        this.dragging ||
        this.baseState !== "idle" ||
        this.activeAutonomousMode !== mode
      ) {
        return;
      }
      if (!this.store.hasValidFrames(state)) {
        this.cancelAutonomousMode({ dismissBubble: false });
        this.fallbackToIdle();
        this.syncPassiveTimers();
        return;
      }

      const spec = ANIMATION_LIFECYCLES[state];
      const sustainBubble = mode === "bubble_moment";
      this.currentState = state;
      this.currentPhase = initialPhaseFor(spec, sustainBubble);
      this.phaseStep = 0;
      // Both bubble moments (until interaction/30m) and periodic loops (until interaction/3m) loop indefinitely
      this.remainingLoopCycles = null;
      this.pendingGracefulExit = false;
      this.activePriority = priority;

      this.clearFrameTimer();
      this.notifyFrame();
      if (!this.suspended) {
        this.scheduleNextFrame();
      }

      if (mode === "bubble_moment" && moment) {
        for (const cb of this.momentListeners) {
          cb(moment);
        }
        this.clearBubbleExpireTimer();
        this.bubbleExpireTimer = window.setTimeout(() => {
          this.bubbleExpireTimer = null;
          if (this.activeAutonomousMode !== "bubble_moment") return;
          this.finishAutonomousByTimeout("bubble_moment");
        }, this.timings.bubbleMaxDurationMs);
      } else if (mode === "periodic_loop") {
        this.clearPeriodicDurationTimer();
        this.periodicDurationTimer = window.setTimeout(() => {
          this.periodicDurationTimer = null;
          if (this.activeAutonomousMode !== "periodic_loop") return;
          this.finishAutonomousByTimeout("periodic_loop");
        }, this.timings.periodicLoopDurationMs);
      }
    };

    if (!this.store.hasStateLoaded(state)) {
      void this.store.ensureStateLoaded(state).then(activate);
      return;
    }

    activate();
  }

  private finishAutonomousByTimeout(mode: "bubble_moment" | "periodic_loop"): void {
    const wasBubble = mode === "bubble_moment";
    const spec = ANIMATION_LIFECYCLES[this.currentState];
    const wasPhase = this.currentPhase;

    this.cancelAutonomousMode({ dismissBubble: wasBubble });

    if (this.suspended || this.dragging) return;
    if (this.baseState !== "idle") {
      this.settleToBaseState();
      return;
    }

    if (wasPhase === "loop" && spec.exit) {
      this.activePriority = PRIORITY.IDLE;
      this.beginPhase("exit");
    } else {
      this.settleToBaseState();
    }
    this.syncPassiveTimers();
  }

  private cancelAutonomousMode(options: { dismissBubble: boolean }): void {
    const wasBubble = this.activeAutonomousMode === "bubble_moment";
    this.clearBubbleExpireTimer();
    this.clearPeriodicDurationTimer();
    this.activeAutonomousMode = "none";

    if (options.dismissBubble && wasBubble) {
      for (const cb of this.bubbleDismissListeners) {
        cb();
      }
    }
  }

  private transitionTo(state: AnimationStateName, priority: AnimationPriority): void {
    if (!(state in this.store.manifest.states)) {
      this.fallbackToIdle();
      return;
    }
    const seq = ++this.transitionSeq;

    if (!this.store.hasStateLoaded(state)) {
      void this.store.ensureStateLoaded(state).then(() => {
        if (this.transitionSeq !== seq || this.suspended || this.dragging) return;
        if (!this.store.hasValidFrames(state)) {
          this.fallbackToIdle();
          return;
        }
        this.applyStateNow(state, priority);
      });
      return;
    }

    if (!this.store.hasValidFrames(state)) {
      this.fallbackToIdle();
      return;
    }

    this.applyStateNow(state, priority);
  }

  private fallbackToIdle(): void {
    if (this.currentState === "idle" && this.currentPhase === "loop") return;
    this.applyStateNow("idle", PRIORITY.IDLE);
  }

  private applyStateNow(state: AnimationStateName, priority: AnimationPriority): void {
    const spec = ANIMATION_LIFECYCLES[state];
    this.currentState = state;
    this.currentPhase = initialPhaseFor(spec, false);
    this.phaseStep = 0;
    this.remainingLoopCycles = spec.loopCycles ?? null;
    this.pendingGracefulExit = false;
    this.activePriority = priority;
    this.clearFrameTimer();
    this.notifyFrame();
    if (!this.suspended) {
      this.scheduleNextFrame();
      if (state === "idle") {
        this.syncPassiveTimers();
      }
    }
  }

  private beginPhase(phase: AnimationPhase): void {
    const spec = ANIMATION_LIFECYCLES[this.currentState];
    const sustainBubble = this.activeAutonomousMode === "bubble_moment";
    const seq = sequenceForPhase(spec, phase, sustainBubble);
    if (!seq || seq.frames.length === 0) {
      this.settleToBaseState();
      return;
    }
    this.currentPhase = phase;
    this.phaseStep = 0;
    this.pendingGracefulExit = false;
    this.clearFrameTimer();
    this.notifyFrame();
    if (!this.suspended) {
      this.scheduleNextFrame();
    }
  }

  private settleToBaseState(): void {
    const nextPriority = this.baseState === "idle" ? PRIORITY.IDLE : PRIORITY.SYSTEM;
    this.transitionTo(this.baseState, nextPriority);
  }

  private scheduleNextFrame(): void {
    this.clearFrameTimer();
    if (this.suspended || this.dragging) return;

    const spec = ANIMATION_LIFECYCLES[this.currentState];
    const sustainBubble = this.activeAutonomousMode === "bubble_moment";
    const seq = sequenceForPhase(spec, this.currentPhase, sustainBubble);
    if (!seq || seq.fps <= 0 || this.currentPhase === "hold") {
      return;
    }

    const delayMs = Math.max(40, Math.round(1000 / seq.fps));
    this.frameTimer = window.setTimeout(() => {
      this.frameTimer = null;
      this.advanceFrame();
    }, delayMs);
  }

  private advanceFrame(): void {
    if (this.suspended || this.dragging) return;

    const spec = ANIMATION_LIFECYCLES[this.currentState];
    const sustainBubble = this.activeAutonomousMode === "bubble_moment";
    const seq = sequenceForPhase(spec, this.currentPhase, sustainBubble);
    if (!seq || seq.frames.length === 0) {
      this.settleToBaseState();
      return;
    }

    const nextStep = this.phaseStep + 1;
    if (nextStep < seq.frames.length) {
      this.phaseStep = nextStep;
      this.notifyFrame();
      this.scheduleNextFrame();
      return;
    }

    // Reached end of current phase
    if (this.currentPhase === "enter") {
      if (spec.loop || (sustainBubble && spec.bubbleLoop)) {
        this.beginPhase("loop");
        return;
      }
      if (spec.play) {
        this.beginPhase("play");
        return;
      }
      if (spec.exit) {
        this.beginPhase("exit");
        return;
      }
      this.settleToBaseState();
      return;
    }

    if (this.currentPhase === "play") {
      if (spec.exit) {
        this.beginPhase("exit");
        return;
      }
      this.settleToBaseState();
      return;
    }

    if (this.currentPhase === "loop") {
      // Trigger queued blink cleanly right at neutral idle loop boundary (0px body pop)
      if (
        this.currentState === "idle" &&
        this.blinkQueued &&
        this.baseState === "idle" &&
        this.activeAutonomousMode === "none"
      ) {
        this.blinkQueued = false;
        this.transitionTo("blink", PRIORITY.IDLE);
        return;
      }

      // Check bounded loop completion (disabled when remainingLoopCycles === null during sustained/autonomous loops)
      if (this.remainingLoopCycles !== null) {
        this.remainingLoopCycles -= 1;
        if (this.remainingLoopCycles <= 0) {
          if (spec.exit) {
            this.beginPhase("exit");
            return;
          }
          this.settleToBaseState();
          return;
        }
      }

      // Check graceful exit request on a sustained loop (finishes cycle cleanly before exit)
      if (this.pendingGracefulExit) {
        this.pendingGracefulExit = false;
        if (spec.exit) {
          this.beginPhase("exit");
          return;
        }
        this.settleToBaseState();
        return;
      }

      // Repeat loop cycle cleanly from step 0
      this.phaseStep = 0;
      this.notifyFrame();
      this.scheduleNextFrame();
      return;
    }

    // Reached end of "exit" (or fallback) -> always settle cleanly to authoritative baseState
    this.settleToBaseState();
  }

  private syncPassiveTimers(): void {
    if (this.baseState !== "idle" || this.suspended || this.dragging) {
      this.clearBlinkTimer();
      this.clearAutonomousScheduleTimers();
      return;
    }

    if (this.activeAutonomousMode === "none") {
      if (this.blinkTimer === null) {
        this.scheduleBlink();
      }
      if (this.enableAmbientMoments) {
        if (this.bubbleScheduleTimer === null) {
          this.scheduleBubbleMoment();
        }
        if (this.periodicScheduleTimer === null) {
          this.schedulePeriodicLoop();
        }
      } else {
        this.clearAutonomousScheduleTimers();
      }
    } else if (this.activeAutonomousMode === "periodic_loop") {
      // While a silent periodic loop runs, keep the bubble timer armed so a 40-60m bubble can supersede it
      if (this.enableAmbientMoments && this.bubbleScheduleTimer === null) {
        this.scheduleBubbleMoment();
      }
    }
  }

  private scheduleBlink(): void {
    this.clearBlinkTimer();
    if (!this.enableRandomBlink || this.suspended || this.dragging || this.baseState !== "idle") {
      return;
    }

    const waitMs = randomBetween(this.timings.blinkMinMs, this.timings.blinkMaxMs);
    this.blinkTimer = window.setTimeout(() => {
      this.blinkTimer = null;
      if (
        !this.suspended &&
        !this.dragging &&
        this.baseState === "idle" &&
        this.currentState === "idle" &&
        this.activeAutonomousMode === "none"
      ) {
        this.blinkQueued = true;
      }
      this.scheduleBlink();
    }, waitMs);
  }

  private scheduleBubbleMoment(): void {
    this.clearBubbleScheduleTimer();
    if (
      !this.enableAmbientMoments ||
      this.suspended ||
      this.dragging ||
      this.baseState !== "idle" ||
      this.activeAutonomousMode === "bubble_moment"
    ) {
      return;
    }

    const waitMs = randomBetween(this.timings.bubbleMinMs, this.timings.bubbleMaxMs);
    this.bubbleScheduleTimer = window.setTimeout(() => {
      this.bubbleScheduleTimer = null;
      const triggered = this.triggerBubbleMoment();
      if (!triggered) {
        // Blocked temporarily by higher-priority state (e.g. click); re-arm cleanly
        this.scheduleBubbleMoment();
      }
    }, waitMs);
  }

  private schedulePeriodicLoop(): void {
    this.clearPeriodicScheduleTimer();
    if (
      !this.enableAmbientMoments ||
      this.suspended ||
      this.dragging ||
      this.baseState !== "idle" ||
      this.activeAutonomousMode !== "none"
    ) {
      return;
    }

    const waitMs = randomBetween(
      this.timings.periodicLoopMinMs,
      this.timings.periodicLoopMaxMs
    );
    this.periodicScheduleTimer = window.setTimeout(() => {
      this.periodicScheduleTimer = null;
      const triggered = this.triggerPeriodicLoop();
      if (!triggered && this.activeAutonomousMode === "none") {
        // Blocked temporarily by click/explicit animation; re-arm cleanly
        this.schedulePeriodicLoop();
      }
    }, waitMs);
  }

  private notifyFrame(): void {
    const snap = this.getSnapshot();
    for (const cb of this.frameListeners) {
      cb(snap);
    }
  }

  private clearFrameTimer(): void {
    if (this.frameTimer !== null) {
      window.clearTimeout(this.frameTimer);
      this.frameTimer = null;
    }
  }

  private clearBlinkTimer(): void {
    if (this.blinkTimer !== null) {
      window.clearTimeout(this.blinkTimer);
      this.blinkTimer = null;
    }
  }

  private clearBubbleScheduleTimer(): void {
    if (this.bubbleScheduleTimer !== null) {
      window.clearTimeout(this.bubbleScheduleTimer);
      this.bubbleScheduleTimer = null;
    }
  }

  private clearBubbleExpireTimer(): void {
    if (this.bubbleExpireTimer !== null) {
      window.clearTimeout(this.bubbleExpireTimer);
      this.bubbleExpireTimer = null;
    }
  }

  private clearPeriodicScheduleTimer(): void {
    if (this.periodicScheduleTimer !== null) {
      window.clearTimeout(this.periodicScheduleTimer);
      this.periodicScheduleTimer = null;
    }
  }

  private clearPeriodicDurationTimer(): void {
    if (this.periodicDurationTimer !== null) {
      window.clearTimeout(this.periodicDurationTimer);
      this.periodicDurationTimer = null;
    }
  }

  private clearAutonomousScheduleTimers(): void {
    this.clearBubbleScheduleTimer();
    this.clearPeriodicScheduleTimer();
  }

  private clearAllTimers(): void {
    this.clearFrameTimer();
    this.clearBlinkTimer();
    this.clearBubbleScheduleTimer();
    this.clearBubbleExpireTimer();
    this.clearPeriodicScheduleTimer();
    this.clearPeriodicDurationTimer();
  }
}
