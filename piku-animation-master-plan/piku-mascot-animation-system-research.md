# Piku Mascot Animation System

## Research notes, animation conventions, and implementation proposal

**Purpose:** Give the Piku project a practical, reusable approach for
designing and implementing mascot reactions using sprite-frame
animations.

------------------------------------------------------------------------

## 1. Core idea

A mascot reaction is best treated as an **animation state**, not simply
as one fixed sequence of images.

For reactions that should remain active until interrupted---such as
sleeping, dancing, or working---the usual structure is:

1.  **Enter / transition:** Move from the current state (usually idle)
    into the reaction.
2.  **Loop / sustain:** Repeat a short animation while the reaction
    remains active.
3.  **Exit / transition out:** Play a deliberate transition back to idle
    or into another state.

Conceptually:

``` text
IDLE
  |
  | reaction event
  v
REACTION_ENTER
  |
  v
REACTION_LOOP <----+
  |                |
  +----------------+
  |
  | interrupt / stop event
  v
REACTION_EXIT
  |
  v
IDLE
```

This is a useful production pattern, not a rigid industry rule.
Animators and studios choose frame counts and transitions according to
the character, timing, style, and intended motion.

## 2. Example: sleeping

A sleeping reaction might be designed as follows:

``` text
                 ENTER                  LOOP                    EXIT
            ┌─────────────┐       ┌──────────────┐         ┌─────────────┐
IDLE ──────>│ settle down │──────>│ breathe      │────────>│ wake up     │─────> IDLE
            │ close eyes  │       │ repeat       │  wake   │ open eyes   │
            └─────────────┘       └──────┬───────┘         └─────────────┘
                                         │
                                         └── repeat until interrupted
```

Illustrative poses:

-   **Enter:** normal idle pose → eyelids lower → head/body settles →
    sleeping pose.
-   **Loop:** breathing in → breathing out → repeat. A tiny Z animation
    or ear movement can add life.
-   **Exit:** breathing settles → head lifts → eyes open → normal idle
    pose.

The exit does not need to reverse the entry frame-for-frame. Waking up
should feel like a natural action in its own right.

## 3. Frame counts: practical starting ranges

There is no universal standard that says every animation must have a
fixed number of frames. Frame count depends on the animation's
complexity, playback frame rate, desired duration, and art style.

For a small 2D mascot sprite, these are reasonable **starting
estimates**, not rules:

  Segment     Suggested unique frames What it does
  --------- ------------------------- ------------------------------------------
  Enter                          3--6 Establishes the reaction
  Loop                           2--6 Provides a repeatable sustained motion
  Exit                           3--6 Returns to idle or transitions elsewhere

For example, a simple sleeping animation could start with: - Enter: 4
frames - Loop: 4 frames - Exit: 4 frames

That is 12 unique frames. The loop frames repeat for as long as the
sleeping state is active; they are not redrawn for every repetition.

Some reactions need fewer frames. A blink may need only a few poses. A
jump, dance, or expressive transformation may need substantially more.
Timing and spacing between poses matter as much as the raw frame count.

## 4. How animators approach the drawings

A common animation workflow is **pose-to-pose**:

1.  Decide the important poses (key poses / keyframes).
2.  Arrange those poses to establish the action and timing.
3.  Add in-between drawings (in-betweens) to smooth the movement.
4.  Preview the sequence at its intended playback speed.
5.  Adjust timing, spacing, holds, and transitions.

For a sleeping mascot, key poses might be:

1.  Standing in the normal idle pose.
2.  Eyes beginning to close.
3.  Head or body beginning to droop.
4.  Fully asleep.
5.  Breathing in.
6.  Breathing out.
7.  Beginning to wake.
8.  Back in the normal idle pose.

Not every key pose must be a separate exported sprite, and not every
animation needs the same number of in-between frames. The goal is clear,
appealing motion---not hitting a prescribed frame count.

## 5. Make the loop seamless

The sustained loop should not visibly jump when it repeats.

For a loop with frames `L1 → L2 → L3 → L4`, the transition from `L4`
back to `L1` should feel continuous. Check:

-   Character position and scale do not pop at the loop boundary.
-   The pose and silhouette flow naturally from the last frame to the
    first.
-   Repeated movement has consistent rhythm.
-   Any breathing, bobbing, or secondary motion cycles smoothly.
-   The first and last loop poses are compatible; they do not always
    need to be identical.

A useful technique is to design the loop as a complete motion cycle,
such as inhale → exhale, and test it repeatedly.

## 6. Suggested asset organization

Keep entry, loop, and exit frames separate. This makes transitions and
interruption behavior explicit.

``` text
mascot/
├── idle/
│   ├── frame_01.png
│   └── frame_02.png
│
├── sleep/
│   ├── enter/
│   │   ├── frame_01.png
│   │   ├── frame_02.png
│   │   └── frame_03.png
│   ├── loop/
│   │   ├── frame_01.png
│   │   ├── frame_02.png
│   │   ├── frame_03.png
│   │   └── frame_04.png
│   └── exit/
│       ├── frame_01.png
│       ├── frame_02.png
│       └── frame_03.png
│
├── happy/
│   ├── enter/
│   ├── loop/
│   └── exit/
│
├── sad/
│   ├── enter/
│   ├── loop/
│   └── exit/
│
└── surprised/
    ├── play/
    └── recover/
```

This is an illustrative layout. One-shot reactions may not need a loop
folder. A reaction that holds on a single pose may use a static hold
instead of a looping sequence.

Use consistent naming and ordering. If the existing Piku project has an
established asset convention, preserve it rather than reorganizing
everything unnecessarily.

## 7. State-machine model

A reaction controller should know whether it is entering, looping, or
exiting. It should also define what happens when a new event arrives
during each phase.

``` mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> SleepEnter: sleep requested
    SleepEnter --> SleepLoop: enter animation complete
    SleepLoop --> SleepLoop: loop cycle complete
    SleepLoop --> SleepExit: wake / interrupt
    SleepExit --> Idle: exit animation complete

    Idle --> DanceEnter: dance requested
    DanceEnter --> DanceLoop: enter animation complete
    DanceLoop --> DanceLoop: loop cycle complete
    DanceLoop --> DanceExit: stop / interrupt
    DanceExit --> Idle: exit animation complete
```

The controller should support: - One-shot animations that play once and
finish. - Looping animations that repeat until interrupted. - Explicit
exit animations. - Priority rules when two reactions are requested. -
Safe handling of interruption during entry or exit. - A fallback to idle
if an animation or asset is unavailable.

## 8. Suggested runtime behavior

High-level pseudocode:

``` ts
type AnimationPhase = "enter" | "loop" | "exit" | "play";

type ReactionDefinition = {
  enter?: FrameSequence;
  loop?: FrameSequence;
  exit?: FrameSequence;
  play?: FrameSequence;
};

async function playLoopingReaction(reaction: ReactionDefinition) {
  if (reaction.enter) {
    await playSequence(reaction.enter);
  }

  while (!isInterrupted()) {
    if (!reaction.loop) break;
    await playSequence(reaction.loop);
  }

  if (reaction.exit) {
    await playSequence(reaction.exit);
  }

  await returnToIdle();
}
```

This is conceptual pseudocode, not a drop-in implementation. In the
actual Piku controller, use the project's existing animation scheduler,
cancellation mechanism, and lifecycle conventions. Avoid introducing a
second competing timer or state machine.

### Interruption policy to decide

A robust controller should explicitly decide:

-   If interrupted during `enter`, should it finish entering before
    exiting, or transition immediately?
-   If interrupted during `loop`, should it finish the current loop
    cycle or exit immediately?
-   If another reaction arrives during `exit`, should the new reaction
    wait, replace the exit, or take priority?
-   If the requested reaction is already active, should it restart,
    continue, or do nothing?

A good default for a desktop pet is to let a loop finish its current
cycle before playing the exit, unless the new event is urgent. This
avoids cutting a pose in half. Keep urgent reactions configurable.

## 9. Timing and playback

Frame count alone does not define how an animation feels. Configure
playback timing per sequence or per frame.

For each sequence, consider: - Playback FPS or per-frame durations. -
Whether the sequence loops. - Whether it should hold on its final
frame. - Whether it can be interrupted. - Whether it should finish its
current cycle before interruption.

Use slower timing for deliberate actions such as settling down or
waking, and faster timing for snappy reactions. Preview the animation at
its actual in-app size and speed; a sequence that looks good in an
editor may feel different in a small desktop overlay.

## 10. Recommended Piku conventions

For Piku, use the following as the initial design convention:

1.  **Idle is the fallback state.** Piku should always have a valid idle
    pose or idle loop to return to.
2.  **Use `enter → loop → exit` for sustained reactions.** Examples:
    sleeping, dancing, sitting, working.
3.  **Use `play` for one-shot reactions.** Examples: a quick surprise, a
    small cheer, or a brief acknowledgement. Add a recovery transition
    if it does not naturally return to idle.
4.  **Keep loops short and seamless.** A small loop can run indefinitely
    without requiring many unique assets.
5.  **Treat frame counts as per-animation choices.** Start around 3--6
    frames for each phase, then adjust based on motion quality.
6.  **Make transitions intentional.** Do not assume the exit should
    simply reverse the entry.
7.  **Define interruption behavior.** The controller, not the sprite
    folder, determines what happens when a new event arrives.
8.  **Reuse existing Piku infrastructure.** Integrate with the current
    sprite store and animation controller instead of adding unnecessary
    layers.

## 11. Production checklist

For every new sustained reaction, verify:

-   [ ] Entry begins from the expected idle pose.
-   [ ] Entry communicates the reaction clearly.
-   [ ] Loop can repeat for a long time without a visible jump.
-   [ ] Loop has appropriate timing and secondary motion.
-   [ ] Exit transitions cleanly back to idle.
-   [ ] Interruptions behave predictably.
-   [ ] No frame causes an unintended position, scale, or transparency
    pop.
-   [ ] Animation looks good at the actual Piku window size.
-   [ ] The controller returns to a valid state if the reaction is
    cancelled.

------------------------------------------------------------------------

## Short takeaway

Think of each sustained mascot reaction as a small animation lifecycle:

**Enter → Loop until interrupted → Exit → Idle**

The 3--6 frames per phase guideline is only a practical starting point,
not an industry standard. Professional animation is driven by key poses,
timing, spacing, readable motion, and seamless transitions. Build the
state machine around those principles, and let each reaction use the
number of frames it actually needs.
