import type { RoutineRecord } from '@command-center/shared';
import type { CommandCenterStore } from '../db/database.js';
import type { EventBus } from '../runtime/eventBus.js';
import type { AgentOrchestrator } from '../runtime/orchestrator.js';
import { computeNextRun, matchesCron } from './cronParser.js';

export class RoutineScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastTickMinute = -1;

  constructor(
    private readonly store: CommandCenterStore,
    private readonly orchestrator: AgentOrchestrator,
    private readonly eventBus: EventBus,
  ) {}

  start(): void {
    if (this.timer) return;
    // Recompute nextRunAt for enabled routines on boot
    for (const r of this.store.listRoutines()) {
      if (r.enabled) {
        try {
          const nextRunAt = computeNextRun(r.cronExpr, new Date(), r.timezone);
          this.store.updateRoutine(r.id, { nextRunAt });
        } catch {
          // leave null if invalid cron
        }
      }
    }

    this.timer = setInterval(() => {
      void this.tick();
    }, 15_000);
    this.timer.unref?.();
  }

  private async tick(): Promise<void> {
    const now = new Date();
    const minuteKey = Math.floor(now.getTime() / 60_000);
    if (minuteKey === this.lastTickMinute) return;
    this.lastTickMinute = minuteKey;

    for (const routine of this.store.listRoutines()) {
      if (!routine.enabled) continue;
      try {
        if (matchesCron(routine.cronExpr, now, routine.timezone)) {
          this.dispatchRoutine(routine, now);
        }
      } catch (err) {
        const updated = this.store.updateRoutine(routine.id, {
          lastRunAt: now.toISOString(),
          lastStatus: `error: ${err instanceof Error ? err.message : String(err)}`,
        });
        if (updated) this.eventBus.emitEvent({ type: 'routine_updated', data: updated });
      }
    }
  }

  private dispatchRoutine(routine: RoutineRecord, now = new Date()) {
    let nextRunAt: string | null = null;
    try {
      nextRunAt = computeNextRun(routine.cronExpr, now, routine.timezone);
    } catch {
      nextRunAt = null;
    }

    const updated = this.store.updateRoutine(routine.id, {
      lastRunAt: now.toISOString(),
      lastStatus: 'running',
      nextRunAt,
    });
    if (updated) this.eventBus.emitEvent({ type: 'routine_updated', data: updated });

    const startedAt = now.toISOString();
    const storeExt = this.store as CommandCenterStore & {
      recordRoutineRun?: (entry: {
        routineId: string;
        jobId?: string | null;
        status: string;
        startedAt: string;
        finishedAt?: string | null;
        durationMs?: number | null;
        error?: string | null;
        summary?: string | null;
      }) => unknown;
    };

    try {
      const job = this.orchestrator.startAutomatedTurn({
        channelId: routine.channelId,
        agentId: routine.agentId,
        promptMd: routine.promptMd,
        triggerType: 'cron',
        quietExitEnabled: routine.quietExitEnabled,
        initialTainted: false,
        routineId: routine.id,
        routineName: routine.name,
      });
      if (typeof storeExt.recordRoutineRun === 'function') {
        try {
          storeExt.recordRoutineRun({
            routineId: routine.id,
            jobId: job.id,
            status: 'started',
            startedAt,
            summary: `Started routine "${routine.name}"`,
          });
        } catch {
          // ignore run history persistence failure
        }
      }
      return job;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (typeof storeExt.recordRoutineRun === 'function') {
        try {
          storeExt.recordRoutineRun({
            routineId: routine.id,
            jobId: null,
            status: 'error',
            startedAt,
            finishedAt: new Date().toISOString(),
            durationMs: Math.max(0, Date.now() - now.getTime()),
            error: msg.slice(0, 500),
          });
        } catch {
          // ignore run history persistence failure
        }
      }
      throw err;
    }
  }

  runRoutineNow(routineId: string) {
    const routine = this.store.getRoutine(routineId);
    if (!routine) {
      const err = new Error(`Routine not found: ${routineId}`) as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }
    return this.dispatchRoutine(routine);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
