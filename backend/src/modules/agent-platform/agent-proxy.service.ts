import { Injectable } from '@nestjs/common';
import type { Request, Response } from 'express';
import { serviceToken } from './platform.types';
import { AgentRuntimeService } from './agent-runtime.service';

@Injectable()
export class AgentProxyService {
  constructor(private readonly runtime: AgentRuntimeService) {}

  async forward(req: Request, res: Response) {
    const original = req.originalUrl || req.url;
    const path = original
      .replace(/^\/api\/v1(?=\/)/, '')
      .replace(/^\/agent\/canvas(?=\/)/, '/canvas');
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (['host', 'authorization', 'cookie', 'content-length', 'connection', 'transfer-encoding'].includes(name)) continue;
      if (typeof value === 'string') headers.set(name, value);
      else if (Array.isArray(value)) headers.set(name, value.join(', '));
    }
    headers.set('X-Agent-Service-Token', serviceToken());
    headers.set('X-Agent-User', '1');
    headers.set('X-Agent-Role', '');
    let body: string | undefined;
    if (!['GET', 'HEAD'].includes(req.method) && req.body !== undefined) {
      body = typeof req.body === 'string' || Buffer.isBuffer(req.body) ? req.body.toString() : JSON.stringify(req.body);
      if (!headers.has('content-type')) headers.set('content-type', 'application/json');
    }
    let upstream: Awaited<ReturnType<AgentRuntimeService['inject']>>;
    try {
      upstream = await this.runtime.inject({
        method: req.method as Parameters<AgentRuntimeService['inject']>[0]['method'], url: path,
        headers: Object.fromEntries(headers), payload: body,
      });
    } catch {
      if (!res.headersSent) res.status(503).json({ code: 503, msg: 'Agent 服务暂时不可用' });
      return;
    }
    res.status(upstream.statusCode);
    for (const [name, value] of Object.entries(upstream.headers)) {
      if (!['content-length', 'transfer-encoding', 'connection', 'content-encoding'].includes(name.toLowerCase())) {
        if (value !== undefined) res.setHeader(name, value);
      }
    }
    res.end(upstream.rawPayload);
  }
}
