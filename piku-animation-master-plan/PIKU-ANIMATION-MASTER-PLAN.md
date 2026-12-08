# Piku Animation System — Master Plan

**Purpose:** Refine the runtime animation behaviour for Piku's existing 24 animations by inspecting and reusing the artwork already in the repository. This is an animation-logic and state-management milestone, not an artwork-generation milestone.

## 1. Decision

**Reuse the existing extracted and integrated frames. Do not regenerate all 24 animations and do not perform a wholesale re-extraction.**

The IDE agent must inspect the current repository, runtime manifests, actual frame files, and existing animation implementation before making changes. The two JSON files and research notes in this package are design references. They are not permission to blindly implement every proposed phase or assume every listed path/status is current.

Only propose new or replacement artwork if inspection identifies a concrete visual defect that cannot reasonably be solved by frame selection, timing, sequencing, or state logic. Do not create or replace artwork during this task without first documenting the specific deficiency and obtaining approval.

## 2. Reference files

| File | Role |
|---|---|
| `piku-animation-catalog.json` | Catalog of the 24 animations, intended purpose, suggested behaviour and asset references |
| `piku-animation-behavior.json` | Global priorities, ambient scheduling, interruption and state-restoration policy |
| `piku-mascot-animation-system-research.md` | Research notes on Enter / Loop / Exit, one-shots, pose-to-pose animation, seamless loops, timing and interruption |

Read all three before implementation. Where a reference conflicts with the actual code or assets, inspect the evidence, preserve working behaviour, and document the discrepancy rather than guessing.

## 3. Primary objective

Build a coherent, predictable animation system in which each animation uses the lifecycle that best fits its actual frames and purpose.

Possible behaviours include:

- **Continuous loop:** repeats while it is the active base state (for example, Idle).
- **One-shot:** plays once and returns to the appropriate underlying state (for example, Blink or Stretch).
- **Enter → Loop → Exit:** enters a sustained pose, loops while active, and exits deliberately (for example, Sleep or Working, if the available frames support it).
- **One-shot + recovery:** plays a short reaction and then returns cleanly.
- **Static hold:** displays one selected frame while a condition remains true (Drag should continue using the existing `drag_03.png` static hold behaviour).
- **Sequence with hold:** plays a sequence and holds its final frame where visually appropriate.

Do not force every animation into Enter → Loop → Exit. Do not force six frames into every phase. Frame count and playback timing must be selected from the actual artwork and observed motion.

## 4. Required inspection before coding

1. Inspect the current branch/worktree and identify relevant files. Do not run Git operations.
2. Read the current runtime animation manifest(s), asset validator, sprite store, controller, pet rendering components, and all call sites that request animations.
3. Enumerate all 24 animation directories and actual frame filenames. Do not assume the catalog's paths, filenames, or status values are accurate without checking.
4. Open or generate contact sheets for all available frames. Inspect the actual poses in order, including transparency, dimensions, alignment, scale, feet/grounding, face position and loop-boundary compatibility.
5. Compare the current implementation with the two JSON specifications and research notes.
6. Produce a short **inspection and decision report** before making code changes. For each animation, record:
   - actual available frames and their order;
   - recommended lifecycle;
   - proposed frame grouping (if phases are needed);
   - loop boundary and visual continuity assessment;
   - timing recommendation;
   - trigger/source and expected return state;
   - interruption policy;
   - confidence and any missing-art limitation.

The agent should make reasonable decisions independently. Ask the user only when a decision genuinely requires product intent or approval; do not ask for routine implementation choices.

## 5. Per-animation design review

Review all 24 catalog entries individually:

`idle`, `blink`, `wave`, `happy`, `sleep`, `click_reaction`, `peek`, `cloud`, `snack`, `tea`, `stretch`, `working`, `break`, `focused`, `thinking`, `curious`, `content`, `blush`, `excited`, `celebration`, `surprised`, `yawn`, `drag`, `late_night`.

The catalog's proposed lifecycle is a starting hypothesis, not a command. For example:

- Idle should remain the quiet default continuous loop.
- Blink should be a brief one-shot and return to the currently valid state.
- Drag should hold the designated static drag frame while dragging; do not loop the drag sequence.
- Sleep may need an entry, sustained sleep loop and wake/exit if the frames support those distinct poses.
- Stretch is likely a one-shot if its sequence depicts one complete stretch.
- Celebration may use an entry, a short repeatable section and an exit only if the frames support those phases.
- Wave may be a one-shot or a short sustained greeting depending on the actual sequence.
- Thinking, Curious, Content, Blush and other expressions may be one-shots, short loops or held poses depending on their frame content.

These examples must be checked against the actual art. Do not invent missing transition frames or pretend that visually incompatible frames form a seamless loop.

## 6. Runtime behaviour and state resolution

Implement using the project's existing sprite store, animation controller, scheduler, cancellation mechanisms and rendering architecture. Avoid introducing a second competing animation engine, timer or state store.

Preserve these principles:

1. Only one primary animation controls the pet at a time.
2. Idle is the safe fallback when no higher-priority state is active.
3. Priority order: direct interaction → system state → explicit reaction → ambient moment → idle.
4. Temporary interactions must restore the *currently valid* state, not a stale snapshot.
5. A new higher-priority request must not be overwritten by an old animation's completion callback.
6. One-shots should normally complete safely; urgent direct interaction or system state may interrupt.
7. Sustained loops should preferably finish their current cycle before exiting, unless a higher-priority event requires immediate response.
8. Re-requesting an already active animation should not restart it unless explicitly intended.
9. Missing or failed assets must fall back safely.
10. Ambient moments must remain occasional, non-repetitive and subordinate to user interaction, sleep and pause.

### Drag-specific requirement

- On drag start, capture the state needed for restoration and display the static `drag_03.png` frame.
- Hold that frame for the entire drag; do not animate the other drag frames.
- On release, re-evaluate current system conditions and restore the correct state.
- If the pet became paused or sleeping during the drag, that state must win over a stale pre-drag idle state.

### Timing and scheduler

Choose playback timing per animation/phase based on the visual motion at actual in-app size. Avoid one global FPS assumption if the existing architecture supports per-sequence timing.

The JSON's existing ambient interval of 240–480 seconds is explicitly marked for verification against current code. Do not silently change the cadence or invent cooldowns. Inspect current behaviour, preserve it unless there is a clear bug or approved design change, and document any recommended tuning separately.

## 7. Implementation constraints

- Reuse existing artwork and existing project conventions.
- Preserve Piku's character identity, frame dimensions, alignment, transparency and visual scale.
- Do not regenerate the sprite sheets.
- Do not re-extract all frames.
- Do not rename or move asset directories unless technically necessary and approved.
- Do not delete or overwrite original source sheets, processed library assets, contact sheets, manifests or archived legacy assets.
- Do not change unrelated UI, tracking, database, tray, startup, preferences or product features.
- Do not add achievements, streaks, productivity scoring, nagging or notification-like behaviour.
- Do not introduce unnecessary dependencies or architecture rewrites.
- Update documentation/manifests only where required to accurately reflect the implementation.
- **Do not commit, push, tag, publish a release, or perform any Git operation. The user handles all Git operations personally.**

## 8. Validation plan

Validate in layers and report actual evidence:

### A. Asset integrity
- Run the existing asset validator.
- Confirm every referenced frame exists.
- Confirm expected frame order, dimensions, alpha transparency and alignment.
- Confirm no unexpected missing or duplicate asset references.
- Inspect contact sheets for every animation and phase grouping.

### B. Animation logic
- Test every animation's intended lifecycle.
- Test one-shot completion and return state.
- Test sustained loop continuity over repeated cycles.
- Test Enter → Loop → Exit transitions where used.
- Test interruption during Enter, Loop and Exit.
- Test same-animation re-request behaviour.
- Test priority resolution and stale callback/cancellation safety.
- Test drag static hold and state restoration.
- Test pause/sleep interactions and ambient eligibility.
- Test missing-asset fallback.

### C. Runtime and build
- Run TypeScript checks and the production Vite build.
- Run existing automated tests.
- Use the existing headless showcase/visual QA harness if available.
- Test in the native Tauri application where possible. Clearly distinguish native desktop results from browser/headless results; do not claim native validation if only browser testing was performed.
- Check console errors, failed asset requests, memory/loading behaviour and clean disposal.

## 9. Deliverables

At completion, provide:

1. **Animation inspection report:** actual frame inventory and lifecycle decisions for all 24 animations.
2. **Implementation summary:** files changed and why.
3. **Final animation mapping:** each animation → lifecycle → frame groups → timing → trigger → return behaviour.
4. **Validation report:** commands run, pass/fail results, and what was not tested.
5. **Artwork gap report:** only concrete visual limitations that cannot be addressed through sequencing or timing. Do not generate replacement artwork as part of this task.
6. **Open decisions:** only items that genuinely require product-owner input.

## 10. Definition of done

This milestone is complete when:

- All 24 existing animations have been inspected and assigned an evidence-based lifecycle.
- The runtime uses the right lifecycle for each animation instead of applying a uniform pattern.
- Transitions, interruptions, priorities and restoration behave predictably.
- Drag remains a static hold on `drag_03.png`.
- Idle remains subtle and seamless.
- No unrelated product behaviour has regressed.
- Asset validation, typecheck and production build pass.
- Native vs headless validation limitations are explicitly reported.
- No Git operations have been performed.

## 11. Final instruction to the IDE agent

Think critically and act as the animation engineer responsible for the result. Use the reference files as design guidance, inspect the actual code and images, and make sound implementation decisions without asking the user to approve every small choice. Do not blindly follow assumptions in the JSON when the repository evidence says otherwise. Prefer the smallest robust change that produces natural, polished behaviour. Preserve the artwork. If the art itself is genuinely insufficient, document exactly why and stop short of replacing it without approval.
