/**
 * Satu instance per check. Memegang WebSocket ConversationRelay memakai Hibernation API:
 * tidak ada state di memori, semuanya di ctx.storage. Timer diam memakai alarm DO.
 * Pesan: https://www.twilio.com/docs/voice/conversationrelay/websocket-messages
 */
import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";
import { classifyUtterance } from "../domain/classify";
import { initialState, next, type Action, type DialogContext, type DialogInput, type DialogState } from "../domain/dialog";
import { computeSchedule, nextCheckAfter, remainingMinutes, watchEndAt } from "../domain/schedule";
import { greeting } from "../domain/scripts";
import { geminiClassifier } from "../integrations/gemini";
import { fmtTimeWIB } from "../lib/util";
import { finalizeSession, makeDeps, type Deps } from "../services/flow";

interface SessionState {
  checkId: string;
  permitId: string;
  seq: number;
  supervisorName: string;
  workEndAt: number;
  watchMinutes: number;
  intervalMinutes: number;
  dialog: DialogState;
  ended: boolean;
}

type RelayMessage =
  | { type: "setup"; callSid?: string; customParameters?: Record<string, string>; connectionType?: string }
  | { type: "prompt"; voicePrompt: string; last?: boolean; lang?: string }
  | { type: "dtmf"; digit: string }
  | { type: "interrupt"; utteranceUntilInterrupt?: string; durationUntilInterruptMs?: number }
  | { type: "error"; description?: string }
  | { type: "info" };

export interface HandoffData {
  reason: string;
  checkId: string;
  escId?: string;
  /** Kalimat penutup diputar lewat <Say> di connect-action supaya tidak terpotong oleh `end`. */
  say?: string;
}

/** WebSocket.readyState OPEN (nilai standar WHATWG; konstanta statis tidak tersedia di semua runtime tes). */
const WS_OPEN = 1;

/** Socket terbaru yang masih terbuka (setelah reconnect, socket lama bisa masih terdaftar). */
export function currentSocket(sockets: WebSocket[]): WebSocket | undefined {
  return [...sockets].reverse().find((s) => s.readyState === WS_OPEN);
}

export class CallSession extends DurableObject<Env> {
  private deps(): Deps {
    return makeDeps(this.env);
  }

  override async fetch(request: Request): Promise<Response> {
    const checkId = request.headers.get("x-check-id");
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket" || !checkId) {
      return new Response("expected websocket", { status: 426 });
    }
    const stored = await this.ctx.storage.get<string>("checkId");
    if (stored && stored !== checkId) return new Response("check mismatch", { status: 409 });
    await this.ctx.storage.put("checkId", checkId);
    // Reconnect (applicationReconnect): koneksi lama sudah mati di sisi Twilio. Tutup supaya timer diam
    // dan pesan keluar tidak terkirim ke socket basi.
    for (const old of this.ctx.getWebSockets()) {
      try {
        old.close(1012, "replaced by reconnect");
      } catch {
        /* sudah tertutup */
      }
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  /**
   * Pesan diproses berurutan. Tanpa ini, I/O ke D1 membuka input gate DO sehingga `prompt` bisa diproses
   * sebelum `setup` selesai menyimpan state (ditemukan lewat simulator: prompt bahaya terbuang).
   */
  override async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    await this.ctx.blockConcurrencyWhile(() => this.handleMessage(ws, raw));
  }

  private async handleMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    let msg: RelayMessage;
    try {
      msg = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw)) as RelayMessage;
    } catch {
      return;
    }
    const d = this.deps();
    const receivedAt = Date.now();
    switch (msg.type) {
      case "setup":
        return this.onSetup(ws, d, msg);
      case "prompt": {
        if (msg.last === false) return;
        const st = await this.state();
        if (!st || st.ended) return;
        const text = (msg.voicePrompt ?? "").slice(0, 500);
        const llm = d.cfg.llmFailMode
          ? async () => null // simulasi LLM timeout (non-production saja)
          : d.cfg.llmEnabled
            ? geminiClassifier({
                apiKey: this.env.GEMINI_API_KEY!,
                model: d.cfg.geminiModel,
                takeQuota: () => d.repo.takeDaily("llm", d.cfg.llmDailyLimit),
              })
            : undefined;
        await d.repo.event(st.permitId, "UTTERANCE", { step: st.dialog.step, chars: text.length, lang: msg.lang }, st.checkId);
        const result = await classifyUtterance(text, st.dialog.step, { llm, dtmfOnly: st.dialog.dtmfOnly });
        await d.repo.addTurn({
          check_id: st.checkId, role: "watcher", step: st.dialog.step, text, dtmf: null,
          label: result.label, latency_ms: null,
        });
        await d.repo.event(st.permitId, "CLASSIFIED", { step: st.dialog.step, label: result.label, source: result.source, reason: result.reason }, st.checkId);
        if (result.source === "llm_fallback") await d.repo.event(st.permitId, "LLM_FALLBACK", {}, st.checkId);
        return this.apply(ws, d, st, { type: "classified", result }, receivedAt);
      }
      case "dtmf": {
        const st = await this.state();
        if (!st || st.ended) return;
        const digit = String(msg.digit ?? "").slice(0, 1);
        await d.repo.addTurn({ check_id: st.checkId, role: "watcher", step: st.dialog.step, text: null, dtmf: digit, label: null, latency_ms: null });
        await d.repo.event(st.permitId, "DTMF", { digit, step: st.dialog.step }, st.checkId);
        return this.apply(ws, d, st, { type: "dtmf", digit }, receivedAt);
      }
      case "interrupt": {
        const st = await this.state();
        if (!st) return;
        await d.repo.addTurn({
          check_id: st.checkId, role: "system", step: st.dialog.step,
          text: `interrupt: ${(msg.utteranceUntilInterrupt ?? "").slice(0, 200)}`, dtmf: null, label: null, latency_ms: null,
        });
        return;
      }
      case "error": {
        const st = await this.state();
        if (!st) return;
        await d.repo.event(st.permitId, "ERROR", { relay: (msg.description ?? "").slice(0, 300) }, st.checkId);
        if (!st.ended) await this.apply(ws, d, st, { type: "relayError" }, receivedAt);
        return;
      }
      default:
        return;
    }
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    // Jangan matikan timer diam kalau yang ditutup adalah socket lama setelah reconnect.
    const others = this.ctx.getWebSockets().filter((s) => s !== ws);
    if (!currentSocket(others)) await this.ctx.storage.deleteAlarm();
    try {
      ws.close(code === 1005 ? 1000 : code, "closing");
    } catch {
      /* sudah tertutup */
    }
  }

  /** Timer diam. */
  override async alarm(): Promise<void> {
    await this.ctx.blockConcurrencyWhile(async () => {
      const st = await this.state();
      const ws = currentSocket(this.ctx.getWebSockets());
      if (!st || st.ended || !ws) return;
      const d = this.deps();
      await d.repo.addTurn({ check_id: st.checkId, role: "system", step: st.dialog.step, text: "silence-timeout", dtmf: null, label: null, latency_ms: null });
      await this.apply(ws, d, st, { type: "silence" }, Date.now());
    });
  }

  // ---------------------------------------------------------------------------

  private state() {
    return this.ctx.storage.get<SessionState>("session");
  }

  private context(st: SessionState): DialogContext {
    const now = Date.now();
    const sched = { workEndAt: st.workEndAt, watchMinutes: st.watchMinutes, intervalMinutes: st.intervalMinutes };
    const next = nextCheckAfter(computeSchedule(sched), now + 60_000);
    return {
      supervisorName: st.supervisorName,
      remainingMinutes: remainingMinutes(sched, now),
      watchEndLabel: fmtTimeWIB(watchEndAt(sched)),
      nowLabel: fmtTimeWIB(now),
      nextCheckLabel: next ? fmtTimeWIB(next.at) : null,
    };
  }

  private async onSetup(ws: WebSocket, d: Deps, msg: Extract<RelayMessage, { type: "setup" }>): Promise<void> {
    const checkId = await this.ctx.storage.get<string>("checkId");
    const paramId = msg.customParameters?.checkId;
    if (!checkId || (paramId && paramId !== checkId)) {
      ws.close(1008, "check mismatch");
      return;
    }
    const existing = await this.state();
    if (existing) {
      if (existing.ended) return;
      await d.repo.event(existing.permitId, "WS_RECONNECT", { connectionType: msg.connectionType ?? "unknown" }, checkId);
      return this.apply(ws, d, existing, { type: "resume" }, Date.now());
    }

    const check = await d.repo.getCheck(checkId);
    const permit = check ? await d.repo.getPermit(check.permit_id) : null;
    if (!check || !permit) {
      ws.close(1008, "unknown check");
      return;
    }
    await d.repo.transitionCheck(checkId, "IN_PROGRESS", ["CALLING", "PENDING"], { startedAt: Date.now() });
    await d.repo.event(permit.id, "SESSION_STARTED", { callSid: msg.callSid }, checkId);

    const st: SessionState = {
      checkId,
      permitId: permit.id,
      seq: check.seq,
      supervisorName: permit.supervisor_name,
      workEndAt: permit.work_end_at,
      watchMinutes: permit.watch_minutes,
      intervalMinutes: permit.interval_minutes,
      dialog: initialState(check.kind),
      ended: false,
    };
    const greet = greeting({ watcherName: permit.watcher_name, location: permit.location, seq: check.seq, kind: check.kind });
    await d.repo.addTurn({ check_id: checkId, role: "agent", step: "GREETING", text: greet, dtmf: null, label: null, latency_ms: null });
    await this.apply(ws, d, st, { type: "start", greetingText: greet }, Date.now());
  }

  private async apply(ws: WebSocket, d: Deps, st: SessionState, input: DialogInput, receivedAt: number): Promise<void> {
    // Timer diam hanya dibatalkan oleh input yang menghasilkan pertanyaan/ucapan baru. Pesan `error`
    // dari ConversationRelay bukan jawaban watcher, jadi timer yang sedang berjalan dibiarkan.
    if (input.type !== "relayError") await this.ctx.storage.deleteAlarm();
    const stepBefore = st.dialog.step;
    const { state, actions } = next(st.dialog, input, this.context(st));
    st.dialog = state;
    await this.execute(ws, d, st, actions, receivedAt, stepBefore);
    await this.ctx.storage.put("session", st);
  }

  private async execute(
    ws: WebSocket,
    d: Deps,
    st: SessionState,
    actions: Action[],
    receivedAt: number,
    stepBefore: string,
  ): Promise<void> {
    const end = actions.find((a): a is Extract<Action, { type: "end" }> => a.type === "end");
    let first = true;
    for (const a of actions) {
      if (a.type === "say") {
        const latency = first ? Date.now() - receivedAt : null;
        first = false;
        // Kalau sesi berakhir di batch ini, kalimatnya diputar via <Say> di connect-action.
        if (!end) ws.send(JSON.stringify({ type: "text", token: a.text, last: true, interruptible: a.interruptible }));
        await d.repo.addTurn({ check_id: st.checkId, role: "agent", step: stepBefore, text: a.text, dtmf: null, label: null, latency_ms: latency });
      } else if (a.type === "expectInput") {
        await this.ctx.storage.setAlarm(Date.now() + a.timeoutMs);
      }
    }
    if (!end) return;

    st.ended = true;
    await this.ctx.storage.deleteAlarm();
    const say = actions.filter((a) => a.type === "say").map((a) => (a as { text: string }).text).join(" ");
    const sendEnd = (escId?: string) => {
      const handoff: HandoffData = { reason: end.outcome, checkId: st.checkId, escId, say };
      ws.send(JSON.stringify({ type: "end", handoffData: JSON.stringify(handoff) }));
    };
    const finalize = async () => {
      try {
        return (await finalizeSession(d, st.checkId, end.outcome, end.answeredVia)).escId;
      } catch (err) {
        await d.repo.event(st.permitId, "ERROR", { message: "finalize failed", error: String(err).slice(0, 200) }, st.checkId);
        return undefined;
      }
    };
    if (end.outcome === "HAZARD" || end.outcome === "SAFE") {
      // HAZARD: connect-action butuh escId untuk <Dial>. SAFE: harus tercatat sebelum callback 'completed'
      // bisa menandainya NO_RESPONSE. Keduanya cepat (hanya D1).
      sendEnd(await finalize());
    } else {
      // NONCOMPLIANT / NO_RESPONSE / ERROR bisa memicu panggilan alert ke supervisor (Calls API + retry
      // hingga ±25 detik). Kirim `end` dulu supaya watcher tidak menunggu dalam keheningan. Kalau callback
      // 'completed' menang balapan, finalize NONCOMPLIANT tetap meng-upgrade hasilnya.
      sendEnd();
      await finalize();
    }
  }
}
