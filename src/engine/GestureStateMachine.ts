import { type GuidedState, type HandState, type InteractionMode } from '../types';

export const GUIDED_SEQUENCE_PROMPTS = [
  { label: '00–04s', prompt: 'hold still. the mirror is learning your face.' },
  { label: '04–08s', prompt: 'pinch the air and pull gently to tear time.' },
  { label: '08–13s', prompt: 'raise your palm. meet yourself five seconds ago.' },
  { label: '13–16s', prompt: 'align your hand with your echo to strike.' },
  { label: '16–20s', prompt: 'close your fist to collapse, then open to return.' },
];

/**
 * Coordinates gesture priority, prevents conflicting effects from triggering together,
 * and tracks the honest 20-second guided performance sequence (never fakes success).
 */
export class GestureStateMachine {
  private mode: InteractionMode = 'tear';
  private lastModeSwitchMs = 0;
  private cooldownMs = 350;

  private guided: GuidedState = {
    active: false,
    step: 0,
    elapsedSec: 0,
    prompt: GUIDED_SEQUENCE_PROMPTS[0].prompt,
    waitingForGesture: false,
    completed: false,
  };
  private stepStartSec = 0;

  public getMode(): InteractionMode {
    return this.mode;
  }

  public getGuidedState(): GuidedState {
    return this.guided;
  }

  public setMode(next: InteractionMode, nowMs: number, force = false): boolean {
    if (next === this.mode) return false;
    if (!force && nowMs - this.lastModeSwitchMs < this.cooldownMs) return false;
    this.mode = next;
    this.lastModeSwitchMs = nowMs;
    return true;
  }

  public startGuided(): InteractionMode {
    this.guided = {
      active: true,
      step: 0,
      elapsedSec: 0,
      prompt: GUIDED_SEQUENCE_PROMPTS[0].prompt,
      waitingForGesture: false,
      completed: false,
    };
    this.stepStartSec = 0;
    this.mode = 'tear';
    return this.mode;
  }

  public stopGuided(): void {
    this.guided = {
      ...this.guided,
      active: false,
      waitingForGesture: false,
    };
  }

  public updateGuided(
    dtSec: number,
    historyAgeSec: number,
    didTear: boolean,
    echoActive: boolean,
    didHighFive: boolean,
    didCollapseAndReconstruct: boolean,
  ): { switchedMode: InteractionMode | null; finished: boolean } {
    if (!this.guided.active) return { switchedMode: null, finished: false };

    this.guided.elapsedSec += dtSec;
    const stepAge = this.guided.elapsedSec - this.stepStartSec;
    let switchedMode: InteractionMode | null = null;

    if (this.guided.step === 0) {
      this.guided.waitingForGesture = false;
      if (historyAgeSec >= 3.2 || stepAge >= 4.2) {
        this.guided.step = 1;
        this.stepStartSec = this.guided.elapsedSec;
        this.guided.prompt = GUIDED_SEQUENCE_PROMPTS[1].prompt;
        this.mode = 'tear';
        switchedMode = 'tear';
      }
    } else if (this.guided.step === 1) {
      this.guided.waitingForGesture = !didTear;
      if (didTear && stepAge >= 3.2) {
        this.guided.step = 2;
        this.stepStartSec = this.guided.elapsedSec;
        this.guided.prompt = GUIDED_SEQUENCE_PROMPTS[2].prompt;
        this.mode = 'echo';
        switchedMode = 'echo';
      }
    } else if (this.guided.step === 2) {
      this.guided.waitingForGesture = !echoActive;
      if (echoActive) {
        this.guided.step = 3;
        this.stepStartSec = this.guided.elapsedSec;
        this.guided.prompt = GUIDED_SEQUENCE_PROMPTS[3].prompt;
      }
    } else if (this.guided.step === 3) {
      this.guided.waitingForGesture = !didHighFive;
      if (didHighFive) {
        this.guided.step = 4;
        this.stepStartSec = this.guided.elapsedSec;
        this.guided.prompt = GUIDED_SEQUENCE_PROMPTS[4].prompt;
        this.mode = 'gravity';
        switchedMode = 'gravity';
      }
    } else if (this.guided.step === 4) {
      this.guided.waitingForGesture = !didCollapseAndReconstruct;
      if (didCollapseAndReconstruct) {
        this.guided.active = false;
        this.guided.completed = true;
        this.guided.waitingForGesture = false;
        this.guided.prompt = 'you held time and let it go.';
        return { switchedMode: null, finished: true };
      }
    }

    return { switchedMode, finished: false };
  }

  /**
   * Computes contextual instruction line for the current state (always concise, editorial).
   */
  public resolveInstruction(
    hands: HandState[],
    flags: {
      tearActive: boolean;
      tearPinned: boolean;
      stretchActive: boolean;
      echoRecording: boolean;
      echoCountdown: number;
      echoActive: boolean;
      echoHighFiveReady: boolean;
      gravityCharge: number;
      gravityCollapsed: boolean;
      freezeActive: boolean;
      observerSelectedAge: number | null;
      sourceType: 'webcam' | 'synthetic' | 'none';
    },
  ): string {
    if (this.mode === 'tear') {
      if (flags.tearPinned) return 'rupture pinned. press p to release.';
      if (flags.tearActive) return 'pull gently. release to heal.';
      if (hands.length === 0 && flags.sourceType === 'webcam') {
        return 'show me your hand. or drag across the mirror.';
      }
      return 'pinch the air. pull gently.';
    }
    if (this.mode === 'stretch') {
      if (flags.stretchActive) return 'raise to go further back. widen to enter.';
      return 'pinch with both hands. or drag vertically.';
    }
    if (this.mode === 'echo') {
      if (flags.echoHighFiveReady) return 'now. touch your palm five seconds ago.';
      if (flags.echoActive) return 'there you were. try touching yourself five seconds ago.';
      if (flags.echoRecording) return `remembering you. ${flags.echoCountdown.toFixed(1)}s remaining.`;
      return 'raise an open palm. wait five seconds.';
    }
    if (this.mode === 'gravity') {
      if (flags.gravityCollapsed) return 'open your palm. let go.';
      if (flags.gravityCharge > 0.1) return 'hold still. gravity is gathering.';
      return 'close your fist. or hold click.';
    }
    if (this.mode === 'sculpture') {
      return 'sweep across time. watch it settle.';
    }
    if (this.mode === 'freeze') {
      return flags.freezeActive
        ? 'drag to orbit. pinch to pull depth. space to return.'
        : 'press space or click to freeze a frame.';
    }
    if (this.mode === 'observer') {
      return flags.observerSelectedAge !== null
        ? `inspecting −${flags.observerSelectedAge.toFixed(2)}s. click to release.`
        : 'scroll to walk through memory. click a frame to inspect.';
    }
    if (this.mode === 'timerain') {
      return 'move through falling moments. press t to return.';
    }
    return '';
  }
}
