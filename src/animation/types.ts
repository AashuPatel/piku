export type AnimationStateName =
  | "idle"
  | "blink"
  | "sleep"
  | "wave"
  | "happy"
  | "click"
  | "excited"
  | "content"
  | "blush"
  | "curious"
  | "thinking"
  | "surprised"
  | "focused"
  | "yawn"
  | "drag"
  | "working"
  | "break"
  | "late_night"
  | "celebration"
  | "snack"
  | "tea"
  | "cloud"
  | "stretch"
  | "peek";

export type BaseAnimationState = "idle" | "sleep" | "late_night";

export type AnimationPhase = "enter" | "loop" | "play" | "exit" | "hold";

export type AnimationBehaviorType =
  | "continuous_loop"
  | "one_shot"
  | "one_shot_recovery"
  | "enter_loop_exit"
  | "static_hold";

/** Priority tiers (high to low): DIRECT > SYSTEM > EXPLICIT > BUBBLE > AMBIENT > IDLE. */
export type AnimationPriority = 0 | 40 | 55 | 70 | 90 | 100;

export type AutonomousMode = "none" | "periodic_loop" | "bubble_moment";

export interface PhaseSequence {
  /** 0-based indices into the animation's frame array. */
  frames: readonly number[];
  /** Playback rate in frames per second (0 for static hold). */
  fps: number;
}

export interface AnimationLifecycleSpec {
  behavior: AnimationBehaviorType;
  defaultPriority: AnimationPriority;
  /** Optional default restart behavior when re-requested while already active (default false). */
  restartIfSame?: boolean;
  /** For enter_loop_exit: number of loop cycles to run before exit. Undefined/null = indefinite until interrupted or exited. */
  loopCycles?: number | null;
  enter?: PhaseSequence;
  loop?: PhaseSequence;
  /** Optional loop cycle used only when a one-shot animation runs as a persistent bubble moment. */
  bubbleLoop?: PhaseSequence;
  play?: PhaseSequence;
  exit?: PhaseSequence;
  hold?: PhaseSequence;
}

export interface AnimationStateConfig {
  frames: number;
  fps: number;
  loop: boolean;
  path: string;
  next?: AnimationStateName;
}

export interface CharacterManifest {
  character: string;
  version: string;
  assetKind: "placeholder" | "production";
  frameSize: {
    width: number;
    height: number;
  };
  anchor: {
    x: number;
    y: number;
  };
  defaultState: AnimationStateName;
  states: Record<AnimationStateName, AnimationStateConfig>;
}

export interface FrameSnapshot {
  state: AnimationStateName;
  phase: AnimationPhase;
  frameIndex: number; // 0-based sprite frame index (0..frameCount-1)
  frameCount: number;
  fps: number;
  bitmap: ImageBitmap | HTMLImageElement | null;
  autonomousMode?: AutonomousMode;
}

export interface CuteMoment {
  animation: AnimationStateName;
  message: string;
}
