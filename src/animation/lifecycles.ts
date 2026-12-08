import type { AnimationLifecycleSpec, AnimationPriority, AnimationStateName } from "./types";

export const PRIORITY = {
  IDLE: 0 as AnimationPriority,
  AMBIENT: 40 as AnimationPriority,
  BUBBLE: 55 as AnimationPriority,
  EXPLICIT: 70 as AnimationPriority,
  SYSTEM: 90 as AnimationPriority,
  DIRECT: 100 as AnimationPriority,
} as const;

/**
 * Evidence-based per-animation lifecycle definitions derived from visual and
 * frame-continuity inspection of all 24 production sprite sets.
 *
 * All frame indices are 0-based into the existing 6-frame `<id>_01..06.png` assets.
 */
export const ANIMATION_LIFECYCLES: Record<AnimationStateName, AnimationLifecycleSpec> = {
  // --- Base & Core States ---
  idle: {
    behavior: "continuous_loop",
    defaultPriority: PRIORITY.IDLE,
    loop: { frames: [0, 1, 2, 3, 4, 5], fps: 6 },
  },
  blink: {
    behavior: "one_shot",
    defaultPriority: PRIORITY.IDLE,
    play: { frames: [0, 1, 2, 3, 4, 5], fps: 10 },
  },
  wave: {
    behavior: "enter_loop_exit",
    defaultPriority: PRIORITY.EXPLICIT,
    loopCycles: 2,
    enter: { frames: [0, 1, 2], fps: 9 },
    loop: { frames: [3, 4], fps: 7 },
    exit: { frames: [5], fps: 8 },
  },
  happy: {
    behavior: "one_shot",
    defaultPriority: PRIORITY.EXPLICIT,
    play: { frames: [0, 1, 2, 3, 4, 5], fps: 10 },
    bubbleLoop: { frames: [0, 1, 2, 3, 4, 5], fps: 7 },
  },
  sleep: {
    behavior: "enter_loop_exit",
    defaultPriority: PRIORITY.SYSTEM,
    loopCycles: null, // Sustained puddle nap until wake/interrupt
    enter: { frames: [0, 1, 2, 3], fps: 5 },
    loop: { frames: [4, 5], fps: 2.2 }, // F5 -> F6 -> F5 -> F6 (565656, excludes F4)
    exit: { frames: [3, 2, 1, 0], fps: 6 },
  },
  click: {
    behavior: "one_shot_recovery",
    defaultPriority: PRIORITY.DIRECT,
    restartIfSame: true,
    play: { frames: [0, 1, 2, 3, 4], fps: 12 },
    exit: { frames: [5], fps: 10 },
  },

  // --- Expressions ---
  excited: {
    behavior: "one_shot_recovery",
    defaultPriority: PRIORITY.AMBIENT,
    enter: { frames: [0, 1, 2], fps: 10 },
    play: { frames: [3], fps: 7 },
    bubbleLoop: { frames: [2, 3, 4, 3], fps: 6 },
    exit: { frames: [4, 5], fps: 10 },
  },
  content: {
    behavior: "enter_loop_exit",
    defaultPriority: PRIORITY.AMBIENT,
    loopCycles: 2,
    enter: { frames: [0, 1, 2], fps: 6 },
    loop: { frames: [3, 4], fps: 4 }, // F4 -> F5 -> F4 -> F5 (4545, excludes F3)
    exit: { frames: [5], fps: 6 },
  },
  blush: {
    behavior: "enter_loop_exit",
    defaultPriority: PRIORITY.AMBIENT,
    loopCycles: 2,
    enter: { frames: [0, 1, 2], fps: 7 },
    loop: { frames: [3, 4], fps: 5.5 }, // F4 -> F5 -> F4 -> F5 (4545, excludes F3)
    exit: { frames: [5], fps: 7 },
  },
  curious: {
    behavior: "one_shot_recovery",
    defaultPriority: PRIORITY.AMBIENT,
    play: { frames: [0, 1, 2, 3, 4], fps: 7 },
    bubbleLoop: { frames: [2, 3, 4, 3], fps: 5 },
    exit: { frames: [5], fps: 8 },
  },
  thinking: {
    behavior: "enter_loop_exit",
    defaultPriority: PRIORITY.AMBIENT,
    loopCycles: 2,
    enter: { frames: [0, 1], fps: 7 },
    loop: { frames: [2, 3, 4, 3], fps: 4.5 },
    exit: { frames: [5], fps: 7 },
  },
  surprised: {
    behavior: "one_shot_recovery",
    defaultPriority: PRIORITY.EXPLICIT,
    play: { frames: [0, 1, 2, 3, 4], fps: 9 },
    bubbleLoop: { frames: [2, 3, 4, 3], fps: 6 },
    exit: { frames: [5], fps: 8 },
  },

  // --- Activity & Desktop States ---
  focused: {
    behavior: "enter_loop_exit",
    defaultPriority: PRIORITY.AMBIENT,
    loopCycles: 2,
    enter: { frames: [0, 1, 2], fps: 7 },
    loop: { frames: [3, 4], fps: 5 }, // F4 -> F5 -> F4 -> F5 (4545, excludes F3)
    exit: { frames: [5], fps: 7 },
  },
  yawn: {
    behavior: "one_shot",
    defaultPriority: PRIORITY.SYSTEM,
    play: { frames: [0, 1, 2, 3, 4, 5], fps: 6 },
  },
  drag: {
    behavior: "static_hold",
    defaultPriority: PRIORITY.DIRECT,
    hold: { frames: [2], fps: 0 }, // drag_03.png
  },
  working: {
    behavior: "enter_loop_exit",
    defaultPriority: PRIORITY.AMBIENT,
    loopCycles: 3,
    enter: { frames: [0], fps: 6 },
    loop: { frames: [1, 2, 3, 4], fps: 5.5 },
    exit: { frames: [5], fps: 5 },
  },
  break: {
    behavior: "enter_loop_exit",
    defaultPriority: PRIORITY.AMBIENT,
    loopCycles: 2,
    enter: { frames: [0], fps: 7 },
    loop: { frames: [1, 2, 3, 4], fps: 6.5 },
    exit: { frames: [5], fps: 6 },
  },
  late_night: {
    behavior: "enter_loop_exit",
    defaultPriority: PRIORITY.SYSTEM,
    loopCycles: null, // Sustained cozy blanket snuggle until wake/interrupt
    enter: { frames: [0, 1], fps: 4.5 },
    loop: { frames: [2, 3, 4, 5, 4, 3], fps: 2.5 },
    exit: { frames: [1, 0], fps: 5 },
  },

  // --- Ambient Moments ---
  celebration: {
    behavior: "one_shot_recovery",
    defaultPriority: PRIORITY.AMBIENT,
    enter: { frames: [0, 1, 2], fps: 10 },
    play: { frames: [3, 4], fps: 7 },
    bubbleLoop: { frames: [2, 3, 4, 3], fps: 6.5 },
    exit: { frames: [5], fps: 7 },
  },
  snack: {
    behavior: "enter_loop_exit",
    defaultPriority: PRIORITY.AMBIENT,
    loopCycles: 2,
    enter: { frames: [0, 1], fps: 7 },
    loop: { frames: [2, 3, 4], fps: 6 },
    exit: { frames: [5], fps: 4.5 },
  },
  tea: {
    behavior: "enter_loop_exit",
    defaultPriority: PRIORITY.AMBIENT,
    loopCycles: 2,
    enter: { frames: [0, 1], fps: 6 },
    loop: { frames: [2, 3, 4], fps: 4.5 },
    exit: { frames: [5], fps: 4 },
  },
  cloud: {
    behavior: "enter_loop_exit",
    defaultPriority: PRIORITY.AMBIENT,
    loopCycles: 2,
    enter: { frames: [0, 1], fps: 7 },
    loop: { frames: [2, 3, 4, 3], fps: 4.5 },
    exit: { frames: [5], fps: 7 },
  },
  stretch: {
    behavior: "one_shot_recovery",
    defaultPriority: PRIORITY.AMBIENT,
    enter: { frames: [0, 1], fps: 8 },
    play: { frames: [2, 3, 4], fps: 6.5 },
    bubbleLoop: { frames: [2, 3, 4, 3], fps: 4.5 },
    exit: { frames: [5], fps: 5 },
  },
  peek: {
    behavior: "one_shot_recovery",
    defaultPriority: PRIORITY.AMBIENT,
    enter: { frames: [0, 1], fps: 8 },
    play: { frames: [2, 3, 4], fps: 6 },
    bubbleLoop: { frames: [2, 3, 4, 3], fps: 4.5 },
    exit: { frames: [5], fps: 8 },
  },
};
