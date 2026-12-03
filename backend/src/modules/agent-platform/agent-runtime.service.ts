import {
  Injectable,
  Logger,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { dirname, resolve } from 'node:path';
import { idKey, serviceToken } from './platform.types';
import type {
  DurableRuntime,
  InjectOptions,
  LightMyRequestResponse,
} from 'video-canvas-agent-runtime' with { 'resolution-mode': 'import' };

@Injectable()
export class AgentRuntimeService implements OnModuleDestroy {
  private readonly logger = new Logger(AgentRuntimeService.name);
  private runtime?: DurableRuntime;
  private starting?: Promise<void>;
  private closing?: Promise<void>;
  private stopped = false;

  start(bridgeUrl: string): Promise<void> {
    if (this.stopped)
      return Promise.reject(new Error('Agent runtime is closed'));
    return (this.starting ??= this.initialize(bridgeUrl));
  }

  private async initialize(bridgeUrl: string) {
    const { configFromEnv, createDurableRuntime } =
      await import('video-canvas-agent-runtime');
    // Resolve database paths from the workspace root to keep the existing agent/data database.
    const workspaceRoot = resolve(
      dirname(require.resolve('video-canvas-agent-runtime')),
      '../..',
    );
    const config = configFromEnv({
      ...process.env,
      AGENT_DB_PATH: resolve(
        workspaceRoot,
        process.env.AGENT_DB_PATH || 'agent/data/agent.db',
      ),
      AGENT_BRIDGE_URL: bridgeUrl,
      AGENT_SERVICE_TOKEN: serviceToken(),
      AGENT_ID_KEY: idKey(),
      AGENT_LISTEN: '127.0.0.1:0',
    });
    this.runtime = await createDurableRuntime(config, (message, extra) => {
      this.logger.log(extra ? { message, ...extra } : message);
    });
    this.logger.log('Agent runtime ready (embedded)');
  }

  inject(options: InjectOptions): Promise<LightMyRequestResponse> {
    if (!this.runtime || this.stopped) {
      throw new ServiceUnavailableException('Agent 服务暂时不可用');
    }
    return this.runtime.app.inject(options);
  }

  canUseStageTools(userId: string, runId: string): boolean {
    return !this.stopped && (this.runtime?.engine.canUseStageTools(userId, runId) ?? false);
  }

  async taskSettled(runId: string, taskId: string, status: string): Promise<void> {
    for (let attempt = 0; attempt < 3 && !this.stopped; attempt++) {
      try {
        await this.starting;
        if (!this.runtime) throw new Error('Agent runtime is not ready');
        // A very fast task may finish before its watch exists; registration checks its saved state.
        await this.runtime.engine.taskSettled(runId, taskId, status);
        return;
      } catch (error) {
        if (attempt === 2) {
          this.logger.warn(`任务完成通知失败，后台等待将自动对账：${taskId} ${String(error)}`);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
      }
    }
  }

  onModuleDestroy(): Promise<void> {
    this.stopped = true;
    return (this.closing ??= (async () => {
      await this.starting?.catch(() => {});
      await this.runtime?.close();
    })());
  }
}
