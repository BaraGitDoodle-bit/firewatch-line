/**
 * State machine percakapan check (pure). CallSession hanya mengeksekusi `actions` yang dihasilkan.
 * Urutan: Q_CONDITION → Q_PRESENCE → (FINAL saja) Q_FINAL_SWEEP → selesai.
 */
import type { ClassifyResult } from "./classify";
import { QUESTIONS, S, dtmfHintFor, estimateSpeechMs } from "./scripts";
import type { AnsweredVia, CheckKind, Outcome, Step } from "./types";

export const MAX_TURNS = 8;
export const SILENCE_GRACE_MS = 7000;

export interface DialogState {
  step: Step;
  kind: CheckKind;
  dtmfOnly: boolean;
  unclear: number;
  silence: number;
  turns: number;
  errors?: number;
  done: boolean;
  outcome?: Outcome;
  answeredVia?: AnsweredVia;
}

export interface DialogContext {
  supervisorName: string;
  remainingMinutes: number;
  watchEndLabel: string;
  nowLabel: string;
  nextCheckLabel: string | null;
}

export type DialogInput =
  | { type: "start"; greetingText: string }
  | { type: "classified"; result: Pick<ClassifyResult, "label" | "topic" | "forceDtmf"> }
  | { type: "dtmf"; digit: string }
  | { type: "silence" }
  | { type: "resume" }
  | { type: "relayError" };

/** Jumlah pesan `error` dari ConversationRelay sebelum sesi diakhiri dengan ERROR (§8.2). */
export const MAX_RELAY_ERRORS = 3;

export type Action =
  | { type: "say"; text: string; interruptible: boolean }
  | { type: "expectInput"; timeoutMs: number }
  | { type: "end"; outcome: Outcome; answeredVia?: AnsweredVia };

export interface Transition {
  state: DialogState;
  actions: Action[];
}

export function initialState(kind: CheckKind): DialogState {
  return { step: "Q_CONDITION", kind, dtmfOnly: false, unclear: 0, silence: 0, turns: 0, done: false };
}

const ask = (text: string): Action[] => [
  { type: "say", text, interruptible: true },
  { type: "expectInput", timeoutMs: estimateSpeechMs(text) + SILENCE_GRACE_MS },
];

function finish(s: DialogState, outcome: Outcome, text: string, via?: AnsweredVia, interruptible = false): Transition {
  return {
    state: { ...s, done: true, outcome, answeredVia: via ?? s.answeredVia },
    actions: [
      { type: "say", text, interruptible },
      { type: "end", outcome, answeredVia: via ?? s.answeredVia },
    ],
  };
}

function hazard(s: DialogState, ctx: DialogContext, via: AnsweredVia): Transition {
  return finish(s, "HAZARD", S.hazardHandoff(ctx.supervisorName), via, false);
}

function positive(s: DialogState, ctx: DialogContext, via: AnsweredVia): Transition {
  const moved = (step: Step): Transition => ({
    state: { ...s, step, unclear: 0, silence: 0, answeredVia: via },
    actions: ask(`Baik. ${QUESTIONS[step]}`),
  });
  switch (s.step) {
    case "Q_CONDITION":
      return moved("Q_PRESENCE");
    case "Q_PRESENCE":
      if (s.kind === "FINAL") return moved("Q_FINAL_SWEEP");
      return finish(s, "SAFE", S.closingSafe(ctx.nowLabel, ctx.nextCheckLabel), via, true);
    case "Q_FINAL_SWEEP":
      return finish(s, "SAFE", S.closingFinal(ctx.nowLabel), via, true);
  }
}

function negative(s: DialogState, ctx: DialogContext, via: AnsweredVia): Transition {
  return finish(s, "NONCOMPLIANT", S.noncompliant(ctx.supervisorName), via, false);
}

function unclear(s: DialogState, forceDtmf: boolean): Transition {
  const count = s.unclear + 1;
  if (forceDtmf || count >= 2 || s.dtmfOnly) {
    return { state: { ...s, unclear: count, dtmfOnly: true }, actions: ask(S.dtmfOnly(s.step)) };
  }
  return { state: { ...s, unclear: count }, actions: ask(S.notClear(s.step)) };
}

function answerQuestion(s: DialogState, ctx: DialogContext, topic: ClassifyResult["topic"]): Transition {
  const answer =
    topic === "REMAINING"
      ? S.answerRemaining(ctx.remainingMinutes, ctx.watchEndLabel)
      : topic === "SUPERVISOR"
        ? S.answerSupervisor(ctx.supervisorName)
        : S.answerGeneric;
  return { state: s, actions: ask(`${answer} ${QUESTIONS[s.step]}`) };
}

export function next(state: DialogState, input: DialogInput, ctx: DialogContext): Transition {
  if (state.done) return { state, actions: [] };

  if (input.type === "start") {
    return { state, actions: [{ type: "expectInput", timeoutMs: estimateSpeechMs(input.greetingText) + SILENCE_GRACE_MS }] };
  }
  if (input.type === "resume") {
    return { state: { ...state, silence: 0 }, actions: ask(`Maaf, sambungan sempat terputus. ${QUESTIONS[state.step]} ${dtmfHintFor(state.step)}`) };
  }
  if (input.type === "relayError") {
    const errors = (state.errors ?? 0) + 1;
    const s = { ...state, errors };
    if (errors >= MAX_RELAY_ERRORS) return finish(s, "ERROR", S.sessionError);
    return { state: s, actions: [] };
  }
  if (input.type === "silence") {
    const silence = state.silence + 1;
    const s = { ...state, silence };
    if (silence >= 2) return finish(s, "NO_RESPONSE", S.noResponse);
    return { state: s, actions: ask(S.repeatWithHint(state.step)) };
  }

  // Input dari watcher (suara atau tombol): hitung giliran dan reset hitungan diam.
  const s: DialogState = { ...state, turns: state.turns + 1, silence: 0 };

  if (input.type === "dtmf") {
    const d = input.digit;
    if (d === "9") return hazard(s, ctx, "DTMF");
    if (s.turns > MAX_TURNS) return finish(s, "NO_RESPONSE", S.noResponse);
    if (d === "1") return positive(s, ctx, "DTMF");
    if (d === "2") return s.step === "Q_CONDITION" ? hazard(s, ctx, "DTMF") : negative(s, ctx, "DTMF");
    return { state: s, actions: ask(S.repeatWithHint(s.step)) }; // 0 = ulangi; tombol lain diabaikan
  }

  // input.type === "classified"
  const { label, topic, forceDtmf } = input.result;
  if (label === "HAZARD") return hazard(s, ctx, "SPEECH");
  if (s.turns > MAX_TURNS) return finish(s, "NO_RESPONSE", S.noResponse);
  if (s.dtmfOnly) return unclear(s, true);

  const isCondition = s.step === "Q_CONDITION";
  if (label === "SAFE" || (label === "YES" && !isCondition)) return positive(s, ctx, "SPEECH");
  if (label === "NO" && !isCondition) return negative(s, ctx, "SPEECH");
  if (label === "QUESTION") return answerQuestion(s, ctx, topic);
  // §7.2: di Q_FINAL_SWEEP jawaban tidak jelas diperlakukan sebagai belum dicek (NONCOMPLIANT).
  if (s.step === "Q_FINAL_SWEEP") return negative(s, ctx, "SPEECH");
  return unclear(s, forceDtmf);
}
