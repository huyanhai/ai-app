import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../common/prisma/prisma.service';
import { normalizeAgentCanvas } from './agent-canvas.service';
import { StageStoreService } from '../stage/stage-store.service';

type HistorySnapshot = { nodes: unknown[]; edges: unknown[]; agentRunId?: string };
type HistoryUpdate = { offset: number; keep: number; append: HistorySnapshot[] };

export type CanvasSnapshot = {
  revision?: number;
  viewport?: { x: number; y: number; zoom: number };
  nodes: unknown[];
  edges: unknown[];
  past?: HistorySnapshot[];
  future?: HistorySnapshot[];
  history?: { past: HistoryUpdate; future: HistoryUpdate };
  preserveAgentHistory?: boolean;
};

export type GenerationInput = {
  nodeId: string;
  nodeType: string;
  title: string;
  model?: string;
  url: string;
};

@Injectable()
export class CanvasService {
  constructor(private readonly prisma: PrismaService, @Optional() private readonly stages?: StageStoreService) {}

  private summary(state: {
    id: string;
    title: string;
    nodes: string;
    createdAt: Date;
    updatedAt: Date;
  }) {
    const nodes = JSON.parse(state.nodes) as {
      id?: string;
      type?: string;
      data?: { url?: string; canvasCover?: boolean };
    }[];
    const cover = nodes.find(
      (node) =>
        node.type === 'imageNode' && node.data?.canvasCover && node.data?.url,
    );
    const preview =
      cover ??
      [...nodes]
        .reverse()
        .find(
          (node) =>
            (node.type === 'imageNode' || node.type === 'videoNode') &&
            node.data?.url,
        );
    return {
      id: state.id,
      title: state.title,
      createdAt: state.createdAt,
      updatedAt: state.updatedAt,
      previewUrl: preview?.data?.url,
      previewType:
        preview?.type === 'videoNode' ? 'video' : preview ? 'image' : undefined,
      nodeCount: nodes.length,
    };
  }

  async list() {
    const states = await this.prisma.canvasState.findMany({
      orderBy: { updatedAt: 'desc' },
      select: { id: true, title: true, nodes: true, createdAt: true, updatedAt: true },
    });
    return states.map((state) => this.summary(state));
  }

  async create(title?: string) {
    const state = await this.prisma.canvasState.create({
      data: {
        title: title?.trim() || '未命名画布',
        nodes: '[]',
        edges: '[]',
        past: '[]',
        future: '[]',
      },
    });
    return this.summary(state);
  }

  async get(id = 'default') {
    const state = await this.prisma.canvasState.findUnique({ where: { id } });
    if (!state) return null;
    const nodes = JSON.parse(state.nodes) as Parameters<typeof normalizeAgentCanvas>[0];
    const edges = JSON.parse(state.edges) as Parameters<typeof normalizeAgentCanvas>[1];
    const isAgentCanvas = nodes.some((node) => node.type === 'group');
    const graph = isAgentCanvas ? normalizeAgentCanvas(nodes, edges) : { nodes, edges };
    return {
      nodes: graph.nodes,
      edges: graph.edges,
      past: JSON.parse(state.past),
      future: JSON.parse(state.future),
      revision: state.revision ?? 0,
      viewport: state.viewport ? JSON.parse(state.viewport) : undefined,
    };
  }

  async getGraph(id: string, after = -1) {
    if (!Number.isSafeInteger(after) || after < -1) {
      throw new BadRequestException('Invalid canvas revision');
    }
    const current = await this.prisma.canvasState.findUnique({
      where: { id }, select: { revision: true },
    });
    if (!current || current.revision <= after) return null;
    const state = await this.prisma.canvasState.findUnique({
      where: { id }, select: { nodes: true, edges: true, revision: true },
    });
    if (!state) return null;
    const nodes = JSON.parse(state.nodes) as Parameters<typeof normalizeAgentCanvas>[0];
    const edges = JSON.parse(state.edges) as Parameters<typeof normalizeAgentCanvas>[1];
    const graph = nodes.some((node) => node.type === 'group')
      ? normalizeAgentCanvas(nodes, edges) : { nodes, edges };
    return { ...graph, revision: state.revision };
  }

  private updateHistory(previous: string, update: HistoryUpdate) {
    if (!update || !Number.isSafeInteger(update.offset) || update.offset < 0 ||
      !Number.isSafeInteger(update.keep) || update.keep < 0 ||
      !Array.isArray(update.append) || update.append.length > 50 ||
      update.append.some((snapshot) => !snapshot || !Array.isArray(snapshot.nodes) || !Array.isArray(snapshot.edges))) {
      throw new BadRequestException('Invalid canvas history update');
    }
    const snapshots = JSON.parse(previous) as HistorySnapshot[];
    if (update.offset + update.keep > snapshots.length) {
      throw new ConflictException('画布历史已更新，请刷新后重试');
    }
    return JSON.stringify([
      ...snapshots.slice(update.offset, update.offset + update.keep),
      ...update.append,
    ].slice(-50));
  }

  async save(id: string, body: CanvasSnapshot) {
    if (!Array.isArray(body.nodes) || !Array.isArray(body.edges)) {
      throw new BadRequestException('Invalid canvas snapshot');
    }
    if (
      body.viewport &&
      ![body.viewport.x, body.viewport.y, body.viewport.zoom].every(
        Number.isFinite,
      )
    ) {
      throw new BadRequestException('Invalid canvas viewport');
    }
    let history: { past?: string; future?: string } = {};
    let agentHistory: HistorySnapshot[] = [];
    if (body.preserveAgentHistory && (body.revision === undefined || body.history || !Array.isArray(body.past))) {
      throw new BadRequestException('Preserving agent history requires a versioned history snapshot');
    }
    if (body.history) {
      if (body.revision === undefined || body.past !== undefined || body.future !== undefined) {
        throw new BadRequestException('Canvas history updates require a revision');
      }
      const current = await this.prisma.canvasState.findUnique({
        where: { id }, select: { past: true, future: true, revision: true },
      });
      if (current && current.revision !== body.revision) {
        throw new ConflictException('画布已在其他位置更新，请刷新后重试');
      }
      history = {
        past: this.updateHistory(current?.past ?? '[]', body.history.past),
        future: this.updateHistory(current?.future ?? '[]', body.history.future),
      };
    } else {
      for (const key of ['past', 'future'] as const) {
        if (body[key] !== undefined) {
          if (!Array.isArray(body[key])) throw new BadRequestException('Invalid canvas history');
          history[key] = JSON.stringify(body[key].slice(-50));
        }
      }
      if (body.preserveAgentHistory) {
        const current = await this.prisma.canvasState.findUnique({
          where: { id }, select: { past: true, revision: true },
        });
        if (current && current.revision !== body.revision) {
          throw new ConflictException('画布已在其他位置更新，请刷新后重试');
        }
        const knownRuns = new Set(body.past.map((snapshot) => snapshot.agentRunId).filter(Boolean));
        agentHistory = (JSON.parse(current?.past ?? '[]') as HistorySnapshot[])
          .filter((snapshot) => snapshot.agentRunId && !knownRuns.has(snapshot.agentRunId));
        if (agentHistory.length) {
          history.past = JSON.stringify([
            ...body.past.filter((snapshot) => snapshot.agentRunId),
            ...agentHistory,
            ...body.past.filter((snapshot) => !snapshot.agentRunId),
          ].slice(-50));
        }
      }
    }
    const values = {
      nodes: JSON.stringify(body.nodes),
      edges: JSON.stringify(body.edges),
      ...history,
      ...(body.viewport ? { viewport: JSON.stringify(body.viewport) } : {}),
    };
    if (body.revision === undefined) {
      await this.prisma.canvasState.upsert({
        where: { id },
        create: { id, ...values },
        update: values,
      });
      return { success: true };
    }
    const updated = await this.prisma.canvasState.updateMany({
      where: { id, revision: body.revision },
      data: { ...values, revision: { increment: 1 } },
    });
    if (updated.count) return {
      success: true, revision: body.revision + 1,
      ...(agentHistory.length ? { agentHistory } : {}),
    };
    const existing = await this.prisma.canvasState.findUnique({
      where: { id },
    });
    if (existing)
      throw new ConflictException('画布已在其他位置更新，请刷新后重试');
    await this.prisma.canvasState.create({ data: { id, ...values } });
    return { success: true, revision: 0 };
  }

  async saveViewport(
    id: string,
    viewport: { x: number; y: number; zoom: number },
  ) {
    if (![viewport.x, viewport.y, viewport.zoom].every(Number.isFinite)) {
      throw new BadRequestException('Invalid canvas viewport');
    }
    await this.prisma.canvasState.updateMany({
      where: { id },
      data: { viewport: JSON.stringify(viewport) },
    });
    return { success: true };
  }

  async rename(id: string, title: string) {
    const value = title?.trim();
    if (!value) throw new BadRequestException('画布名称不能为空');
    const state = await this.prisma.canvasState.update({
      where: { id },
      data: { title: value },
    });
    return this.summary(state);
  }

  async duplicate(id: string) {
    const state = await this.prisma.canvasState.findUnique({ where: { id } });
    if (!state) throw new NotFoundException('画布不存在');
    const [generations, productions, sessions] = await Promise.all([
      this.prisma.generationRecord.findMany({ where: { canvasId: id } }),
      this.prisma.productionProject.findMany({ where: { canvasId: id } }),
      this.prisma.agentSession.findMany({
        where: { canvasId: id },
        include: { messages: true },
      }),
    ]);

    const duplicate = await this.prisma.$transaction(async (transaction) => {
      const canvas = await transaction.canvasState.create({
        data: {
          title: `${state.title} 副本`,
          viewport: state.viewport,
          nodes: state.nodes,
          edges: state.edges,
          past: state.past,
          future: state.future,
        },
      });
      if (generations.length) {
        await transaction.generationRecord.createMany({
          data: generations.map(({ id: recordId, canvasId, ...record }) => ({
            ...record,
            canvasId: canvas.id,
          })),
        });
      }
      if (productions.length) {
        await transaction.productionProject.createMany({
          data: productions.map(({ id: projectId, canvasId, ...project }) => ({
            ...project,
            id: randomUUID(),
            canvasId: canvas.id,
          })),
        });
      }
      for (const session of sessions) {
        await transaction.agentSession.create({
          data: {
            id: randomUUID(),
            title: session.title,
            canvasId: canvas.id,
            createdAt: session.createdAt,
            messages: {
              create: session.messages.map(
                ({ id: messageId, sessionId, ...message }) => message,
              ),
            },
          },
        });
      }
      return this.summary(canvas);
    });
    await this.stages?.duplicateCanvas(id, duplicate.id);
    return duplicate;
  }

  async remove(id: string) {
    await this.prisma.$transaction(async (transaction) => {
      await transaction.agentMessage.deleteMany({
        where: { session: { canvasId: id } },
      });
      await transaction.agentSession.deleteMany({ where: { canvasId: id } });
      await transaction.generationRecord.deleteMany({
        where: { canvasId: id },
      });
      await transaction.productionProject.deleteMany({
        where: { canvasId: id },
      });
      await transaction.canvasState.delete({ where: { id } });
    });
    await this.stages?.removeCanvas(id);
    return { success: true };
  }

  generations(canvasId = 'default', nodeId?: string, all = false) {
    const where = nodeId ? { canvasId, nodeId } : { canvasId };
    return this.prisma.generationRecord.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      ...(nodeId || all ? {} : { take: 200 }),
    });
  }

  async allGenerations() {
    const [records, canvases] = await Promise.all([
      this.prisma.generationRecord.findMany({
        orderBy: { createdAt: 'desc' },
        take: 500,
      }),
      this.prisma.canvasState.findMany({
        select: { id: true, nodes: true },
      }),
    ]);
    const nodeTitles = new Map(
      canvases.map((canvas) => [
        canvas.id,
        new Map(
          (JSON.parse(canvas.nodes) as { id?: string; data?: { title?: string } }[])
            .filter((node) => node.id && node.data?.title)
            .map((node) => [node.id, node.data!.title!]),
        ),
      ]),
    );
    return records.map((record) => ({
      ...record,
      title: nodeTitles.get(record.canvasId)?.get(record.nodeId) || record.title,
    }));
  }

  async deleteGenerations(ids: string[]) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 500 || ids.some((id) => typeof id !== 'string')) {
      throw new BadRequestException('请选择要删除的生成记录');
    }
    const uniqueIds = [...new Set(ids.map((id) => id.trim()))];
    if (uniqueIds.some((id) => !id)) {
      throw new BadRequestException('生成记录 ID 无效');
    }
    const result = await this.prisma.generationRecord.deleteMany({
      where: { id: { in: uniqueIds } },
    });
    return { success: true, deleted: result.count };
  }

  createGeneration(canvasId: string, body: GenerationInput) {
    if (!body.nodeId || !body.nodeType || !body.url) {
      throw new BadRequestException('Invalid generation record');
    }
    return this.prisma.generationRecord.create({
      data: {
        nodeId: body.nodeId,
        nodeType: body.nodeType,
        title: body.title || body.nodeId,
        model: body.model,
        url: body.url,
        canvasId,
      },
    });
  }
}
