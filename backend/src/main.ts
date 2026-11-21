import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { json, urlencoded } from 'express';
import { AgentEventsGateway } from './modules/agent-platform/agent-events.gateway';
import { AgentRuntimeService } from './modules/agent-platform/agent-runtime.service';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    cors: true,
    forceCloseConnections: true,
  });
  app.enableShutdownHooks();

  app.use(json({ limit: '50mb' }));
  app.use(urlencoded({ extended: true, limit: '50mb' }));

  app.get(AgentEventsGateway).attach(app.getHttpServer());
  await app.listen(3000);
  try {
    // Recovery calls platform APIs, so the backend must already accept requests.
    await app.get(AgentRuntimeService).start('http://127.0.0.1:3000/internal/platform/v1');
  } catch (error) {
    await app.close();
    throw error;
  }
}

bootstrap();
