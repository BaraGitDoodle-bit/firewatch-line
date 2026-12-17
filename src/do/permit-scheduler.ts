/**
 * Satu instance per permit. Menyimpan antrian task berwaktu (check terjadwal, retry check,
 * retry eskalasi) dan menjalankannya lewat alarm Durable Object.
 */
import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";
import { makeDeps, runCheck, runEscalationRetry, type NewTask, type Task } from "../services/flow";
import { newId } from "../lib/util";

const DUE_SLACK_MS = 500;

export class PermitScheduler extends DurableObject<Env> {
  private async readTasks(): Promise<Task[]> {
    return (await this.ctx.storage.get<Task[]>("tasks")) ?? [];
  }

  private async writeTasks(tasks: Task[]): Promise<void> {
    tasks.sort((a, b) => a.at - b.at);
    await this.ctx.storage.put("tasks", tasks);
    if (tasks.length) await this.ctx.storage.setAlarm(tasks[0]!.at);
    else await this.ctx.storage.deleteAlarm();
  }

  async init(permitId: string, tasks: NewTask[]): Promise<void> {
    await this.ctx.storage.put("permitId", permitId);
    await this.writeTasks(tasks.map((t) => ({ ...t, id: newId("tsk") })));
  }

  private async isClosed(): Promise<boolean> {
    return (await this.ctx.storage.get<boolean>("closed")) === true;
  }

  async addTask(task: NewTask): Promise<void> {
    // Permit sudah ditutup / dibatalkan: jangan hidupkan lagi jadwal (mis. retry yang dijadwalkan terlambat).
    if (await this.isClosed()) return;
    const tasks = await this.readTasks();
    tasks.push({ ...task, id: newId("tsk") });
    await this.writeTasks(tasks);
  }

  async listTasks(): Promise<Task[]> {
    return this.readTasks();
  }

  /** Mode demo: majukan check terjadwal berikutnya ke sekarang. */
  async runNextNow(): Promise<boolean> {
    return this.pullForward("CHECK");
  }

  /** Majukan task terdekat bertipe `type` ke sekarang (dipakai mode demo dan tes). */
  async pullForward(type: Task["type"]): Promise<boolean> {
    const tasks = await this.readTasks();
    const next = tasks.find((t) => t.type === type);
    if (!next) return false;
    next.at = Date.now();
    await this.writeTasks(tasks);
    return true;
  }

  async cancel(): Promise<void> {
    await this.ctx.storage.put("closed", true);
    await this.ctx.storage.delete("tasks");
    await this.ctx.storage.deleteAlarm();
  }

  override async alarm(): Promise<void> {
    const permitId = await this.ctx.storage.get<string>("permitId");
    if (!permitId) return;
    const now = Date.now();
    const tasks = await this.readTasks();
    const due = tasks.filter((t) => t.at <= now + DUE_SLACK_MS);
    // Simpan sisa dulu: task yang jatuh tempo dijalankan paling banyak sekali.
    await this.writeTasks(tasks.filter((t) => t.at > now + DUE_SLACK_MS));

    const added: NewTask[] = [];
    const deps = makeDeps(this.env, {
      schedule: async (_pid, task) => {
        added.push(task);
      },
    });
    for (const t of due) {
      try {
        if (t.type === "CHECK") await runCheck(deps, permitId, t);
        else await runEscalationRetry(deps, t.escId);
      } catch (err) {
        await deps.repo.event(permitId, "ERROR", { message: "task failed", task: t.type, error: String(err).slice(0, 200) });
      }
    }
    // cancel() bisa terjadi selama task berjalan (permit ditutup/dibatalkan): jangan tulis ulang jadwal.
    if (added.length && !(await this.isClosed())) {
      const latest = await this.readTasks();
      await this.writeTasks([...latest, ...added.map((t) => ({ ...t, id: newId("tsk") }))]);
    }
  }
}
