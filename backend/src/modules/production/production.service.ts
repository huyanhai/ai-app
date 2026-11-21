import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { PrismaService } from '@/common/prisma/prisma.service';
import { ModelsService } from '../models/models.service';
import { ImageStorageService } from '../canvas/image-storage.service';
import { genImage } from '@/common/llm/tools/gen-image';
import { genSceneReferenceImage } from '@/common/llm/tools/gen-scene-reference';
import { storyboardImageLayoutPrompt } from '@/common/llm/prompts/storyboard-image';
import { genVideo, queryVideoTask } from '@/common/llm/tools/gen-video';
import { ChunkStatus } from '@/common/utils/ai-stream-utils';
import {
  ProductionPlanner,
  type ProductionPlannerContext,
} from './production.planner';
import {
  buildProductionGraph,
  buildProductionPrevizGraph,
  buildProductionStoryGraph,
} from './production.graph';
import {
  ConfirmProductionDto,
  ConfirmStageDto,
  CreateProductionDto,
  ReviseStageDto,
  RetryProductionNodeDto,
  StartMediaPhaseDto,
} from './dto/production.dto';
import {
  ProductionNode,
  ProductionComedyMode,
  ProductionStreamEvent,
  PRODUCTION_PHASE,
} from './production.types';

const ACTIVE_PHASES = [
  PRODUCTION_PHASE.character,
  PRODUCTION_PHASE.scene,
  PRODUCTION_PHASE.storyboard,
  PRODUCTION_PHASE.video,
];
const IMAGE_CONCURRENCY = 3;
const VIDEO_CONCURRENCY = 3;
const VIDEO_POLL_INTERVAL_MS = 15_000;
const VIDEO_TIMEOUT_MS = 30 * 60_000;

@Injectable()
export class ProductionService {
  private readonly active = new Set<string>();
  private readonly writeQueues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly planner: ProductionPlanner,
    private readonly models: ModelsService,
    private readonly images: ImageStorageService,
  ) {}

  private workflowFor(idea: string) {
    if (idea.includes('古诗词真人微剧情'))
      return 'classical-poetry-live-action' as const;
    if (idea.includes('动漫视觉喜剧')) return 'animated-visual-comedy' as const;
    return undefined;
  }

  private plannerContext(project: any, plan?: any): ProductionPlannerContext {
    const requirements = project.requirements
      ? JSON.parse(project.requirements)
      : undefined;
    const currentPlan = plan ?? (project.plan ? JSON.parse(project.plan) : undefined);
    const workflow = currentPlan?.workflow ?? this.workflowFor(project.idea);
    const comedyMode: ProductionComedyMode =
      requirements?.comedyMode ??
      currentPlan?.comedyMode ??
      (workflow === 'animated-visual-comedy' ? 'silent-physical' : 'none');
    return {
      comedyMode,
      workflow,
      ...(currentPlan?.comedyPerformance
        ? { comedyPerformance: currentPlan.comedyPerformance }
        : {}),
    };
  }

  private withTargetDuration<T>(plan: T, idea = ''): T {
    if (!plan || typeof plan !== 'object' || 'targetDuration' in plan)
      return plan;
    const seconds = idea.match(/(\d+(?:\.\d+)?)\s*秒/);
    const minutes = idea.match(/(\d+(?:\.\d+)?)\s*分钟/);
    const targetDuration = seconds
      ? Number(seconds[1])
      : minutes
        ? Number(minutes[1]) * 60
        : undefined;
    return targetDuration ? { ...plan, targetDuration } : plan;
  }

  async create(
    input: CreateProductionDto,
    onEvent?: (event: ProductionStreamEvent) => void,
  ) {
    const started = this.event('requirements', '导演 Agent 正在分析创作需求');
    const project = await this.prisma.productionProject.create({
      data: {
        id: randomUUID(),
        canvasId: input.canvasId || 'default',
        idea: input.idea,
        ...(input.ideaState ? { ideaState: input.ideaState } : {}),
        modelId: input.modelId,
        status: 'requirements_pending',
        plan: '{}',
        nodes: '[]',
        edges: '[]',
        events: JSON.stringify([started]),
        history: '[]',
      },
    });
    onEvent?.({ type: 'start', projectId: project.id, stage: 'requirements' });
    try {
      const idea = input.style
        ? `${input.idea}\n\n用户已明确指定全片视频风格：${input.style}。这是用户的硬性创作要求，请纳入需求摘要，后续剧本、角色、分镜、图片提示词和视频提示词必须统一继承，不要再次询问风格。`
        : input.idea;
      const requirementsModelId = input.files?.some((file) =>
        file.type.startsWith('image/'),
      )
        ? (await this.models.visionRuntime()).id
        : input.modelId;
      const requirements = await this.planner.requirements(
        idea,
        requirementsModelId,
        (data) =>
          onEvent?.({
            type: 'chunk',
            projectId: project.id,
            stage: 'requirements',
            data,
          }),
        input.files,
      );
      if (input.style)
        requirements.brief += `\n\n全片视频风格（用户指定，必须统一继承）：${input.style}`;
      const events = [
        started,
        this.event(
          'requirements',
          requirements.status === 'questions'
            ? '需求仍需补充，等待用户回答'
            : '需求摘要已生成，等待用户确认',
        ),
      ];
      const updated = await this.prisma.productionProject.update({
        where: { id: project.id },
        data: {
          status:
            requirements.status === 'questions'
              ? 'requirements_clarifying'
              : 'requirements_review',
          requirements: JSON.stringify(requirements),
          history: JSON.stringify([
            this.historyEntry('requirements', requirements),
          ]),
          events: JSON.stringify(events),
        },
      });
      const result = this.serialize(updated);
      onEvent?.({ type: 'result', project: result });
      return result;
    } catch (error) {
      await this.prisma.productionProject.update({
        where: { id: project.id },
        data: {
          status: 'failed',
          error: error instanceof Error ? error.message : String(error),
        },
      });
      throw error;
    }
  }

  async latest(canvasId = 'default') {
    const project = await this.prisma.productionProject.findFirst({
      where: { canvasId },
      orderBy: { updatedAt: 'desc' },
    });
    return project ? this.get(project.id) : null;
  }

  async claimLegacy(id: string, canvasId: string, nodeIds: string[]) {
    if (!canvasId || canvasId === 'default') return null;
    const project = await this.find(id);
    if (project.canvasId !== 'default') return null;
    const projectNodeIds = new Set(
      this.parseNodes(project.nodes)
        .filter((node) => node.data?.production)
        .map((node) => node.id),
    );
    if (nodeIds.length && !nodeIds.some((nodeId) => projectNodeIds.has(nodeId)))
      return null;
    await this.prisma.productionProject.update({
      where: { id },
      data: { canvasId },
    });
    return this.get(id);
  }

  async get(id: string) {
    const project = await this.find(id);
    const plan = JSON.parse(project.plan);
    const nodes = this.parseNodes(project.nodes);
    const tableIndex = nodes.findIndex(
      (node) => node.id === 'production-shot-table',
    );
    if (plan.scenes && tableIndex >= 0) {
      const edges = this.parseEdges(project.edges);
      const continuity = edges.some((edge) => edge.data?.kind === 'continuity');
      const merged = this.mergeLayout(
        buildProductionGraph(plan, 'storyboard', continuity),
        nodes,
        edges,
      );
      const nodesChanged =
        JSON.stringify(nodes) !== JSON.stringify(merged.nodes);
      const edgesChanged =
        JSON.stringify(edges) !== JSON.stringify(merged.edges);
      if (nodesChanged || edgesChanged) {
        nodes.splice(0, nodes.length, ...merged.nodes);
        project.nodes = JSON.stringify(nodes);
        project.edges = JSON.stringify(merged.edges);
        const updated = await this.prisma.productionProject.update({
          where: { id },
          data: { nodes: project.nodes, edges: project.edges },
        });
        await this.syncCanvas(
          updated.canvasId ?? project.canvasId,
          nodes,
          merged.edges,
        );
      }
    }
    const stage = this.mediaStage(project.status);
    if (stage && project.status.endsWith('_running'))
      this.schedule(id, this.phaseList(stage));
    return this.serialize(project);
  }

  async confirmStage(
    id: string,
    input: ConfirmStageDto,
    onEvent?: (event: ProductionStreamEvent) => void,
  ) {
    const project = await this.find(id);
    const allowedStages = [
      'requirements_review',
      'story_review',
      'story_pending',
      'script_review',
      'script_pending',
      'characters_review',
      'characters_pending',
      'storyboard_review',
      'storyboard_pending',
      'image_prompts_review',
      'image_prompts_pending',
      'video_prompts_review',
      'video_prompts_pending',
      'references_review',
      'storyboards_review',
      'videos_review',
    ];
    if (!allowedStages.includes(project.status)) {
      throw new BadRequestException('当前阶段不能确认');
    }
    const currentNodes = input.nodes as ProductionNode[];
    let plan = this.withTargetDuration(
      this.mergePlanWithCanvas(JSON.parse(project.plan), currentNodes),
      project.idea,
    );
    if (project.status === 'story_review') {
      if (plan.story !== JSON.parse(project.plan).story)
        throw new BadRequestException('画布故事已修改，请先提交修改并重新审查');
      if (!plan.storyReview)
        return this.reviewStory(id, project, plan, onEvent);
      if (
        plan.storyReview.issues.some((issue) => issue.severity === 'blocking')
      )
        return this.reviewStory(
          id,
          project,
          {
            ...plan,
            ...((plan.autoRepairCount ?? 0) >= 3 ? { autoRepairCount: 0 } : {}),
          },
          onEvent,
        );
    }
    const events = this.parseEvents(project.events);
    if (!project.status.endsWith('_pending'))
      events.push(
        this.event(project.status.split('_')[0], '用户已确认当前阶段'),
      );

    if (
      ['references_review', 'storyboards_review', 'videos_review'].includes(
        project.status,
      )
    ) {
      const nextStatus = {
        references_review:
          project.mediaMode === 'manual'
            ? 'storyboards_ready'
            : 'storyboards_running',
        storyboards_review:
          project.mediaMode === 'manual' ? 'videos_ready' : 'videos_running',
        videos_review: 'media_completed',
      }[project.status];
      const updated = await this.prisma.productionProject.update({
        where: { id },
        data: { status: nextStatus, events: JSON.stringify(events) },
      });
      if (
        project.status === 'references_review' &&
        nextStatus === 'storyboards_running'
      )
        this.schedule(id, [PRODUCTION_PHASE.storyboard]);
      if (
        project.status === 'storyboards_review' &&
        nextStatus === 'videos_running'
      )
        this.schedule(id, [PRODUCTION_PHASE.video]);
      const result = this.serialize(updated);
      onEvent?.({ type: 'result', project: result });
      return result;
    }

    if (project.status === 'video_prompts_review') {
      if (!['auto', 'manual'].includes(input.mediaMode)) {
        throw new BadRequestException('请选择自动或手动媒体模式');
      }
      const auto = input.mediaMode === 'auto';
      const shots = plan.scenes.flatMap((scene) => scene.shots);
      if (
        input.continuity &&
        shots.slice(1).some((shot) => !shot.transitionFromPrevious)
      ) {
        onEvent?.({ type: 'start', projectId: id, stage: 'videoPrompts' });
        events.push(
          this.event('videoPrompts', '导演 Agent 正在补齐相邻镜头转场设计'),
        );
        plan = await this.planner.videoPrompts(plan, project.modelId, (data) =>
          onEvent?.({
            type: 'chunk',
            projectId: id,
            stage: 'videoPrompts',
            data,
          }),
        );
      }
      const graph = this.mergeLayout(
        buildProductionGraph(plan, 'storyboard', input.continuity),
        currentNodes,
        input.edges,
      );
      events.push(
        this.event(
          'references',
          auto
            ? '开始生成角色与场景参考图'
            : input.continuity
              ? '已创建连续衔接节点，等待逐镜手动生成'
              : '等待手动生成角色与场景参考图',
        ),
      );
      const updated = await this.prisma.productionProject.update({
        where: { id },
        data: {
          plan: JSON.stringify(plan),
          nodes: JSON.stringify(graph.nodes),
          edges: JSON.stringify(graph.edges),
          mediaMode: input.mediaMode,
          status: auto ? 'references_running' : 'references_ready',
          events: JSON.stringify(events),
        },
      });
      await this.syncCanvas(project.canvasId, graph.nodes, graph.edges);
      if (auto)
        this.schedule(id, [
          PRODUCTION_PHASE.character,
          PRODUCTION_PHASE.prop,
          PRODUCTION_PHASE.scene,
        ]);
      const result = this.serialize(updated);
      onEvent?.({ type: 'result', project: result });
      return result;
    }

    const nextStage = {
      requirements_review: 'story',
      story_review: 'script',
      story_pending: 'story',
      script_review: 'characters',
      script_pending: 'script',
      characters_review: 'storyboard',
      characters_pending: 'characters',
      storyboard_review: 'imagePrompts',
      storyboard_pending: 'storyboard',
      image_prompts_review: 'videoPrompts',
      image_prompts_pending: 'imagePrompts',
      video_prompts_pending: 'videoPrompts',
    }[project.status];
    const statusStage =
      nextStage === 'imagePrompts'
        ? 'image_prompts'
        : nextStage === 'videoPrompts'
          ? 'video_prompts'
          : nextStage;
    onEvent?.({ type: 'start', projectId: id, stage: nextStage });
    events.push(
      this.event(
        nextStage,
        {
          story: '故事开发 Agent 开始生成完整故事',
          script: '编剧 Agent 开始将故事改编为场景剧本',
          characters: '角色设计师 Agent 开始生成角色设定',
          storyboard: '场景师和分镜师 Agent 开始生成分镜',
          imagePrompts: '分镜图提示词 Agent 开始生成图片提示词',
          videoPrompts: '视频提示词 Agent 开始生成拍摄提示词',
        }[nextStage],
      ),
    );
    await this.prisma.productionProject.update({
      where: { id },
      data: {
        plan: JSON.stringify(plan),
        status: `${statusStage}_pending`,
        events: JSON.stringify(events),
      },
    });
    let stageSaved = false;
    try {
      const onChunk = (data: unknown) =>
        onEvent?.({ type: 'chunk', projectId: id, stage: nextStage, data });
      const nextPlan = await (async () => {
        if (nextStage === 'story') {
          const brief = project.requirements
            ? JSON.parse(project.requirements).brief
            : project.idea;
          const context = this.plannerContext(project, plan);
          const story = this.withTargetDuration(
            await this.planner.story(
              `原始输入：${project.idea}\n已确认需求：${brief}`,
              project.modelId,
              onChunk,
              context,
            ),
            project.idea,
          );
          return story;
        }
        if (nextStage === 'script') {
          const brief = project.requirements
            ? JSON.parse(project.requirements).brief
            : project.idea;
          const context = this.plannerContext(project, plan);
          const approvedStory =
            project.status === 'story_review'
              ? {
                  ...plan,
                  comedyMode: context.comedyMode,
                  storyReview: undefined,
                }
              : null;
          const scriptInput = approvedStory
            ? JSON.stringify({
                originalInput: project.idea,
                approvedRequirements: brief,
                approvedStory,
              })
            : brief;
          const script = await this.planner.script(
            scriptInput,
            project.modelId,
            onChunk,
            context,
          );
          return {
            ...script,
            ...(context.workflow ? { workflow: context.workflow } : {}),
            comedyMode: context.comedyMode,
            ...(approvedStory
              ? {
                  ...approvedStory,
                  storyReview: plan.storyReview,
                  scenes: script.scenes,
                }
              : {}),
            characters: [],
          };
        }
        if (nextStage === 'characters') {
          const assets = await this.planner.characters(
            plan,
            project.modelId,
            onChunk,
          );
          return {
            ...plan,
            characters: assets.characters,
            props: assets.props,
          };
        }
        if (nextStage === 'storyboard')
          return this.planner.storyboard(plan, project.modelId, onChunk);
        if (nextStage === 'imagePrompts')
          return this.planner.imagePrompts(plan, project.modelId, onChunk);
        return this.planner.videoPrompts(plan, project.modelId, onChunk);
      })();
      const graph = this.mergeLayout(
        nextStage === 'story'
          ? buildProductionStoryGraph(nextPlan)
          : buildProductionGraph(
              nextPlan,
              nextStage === 'script' ||
                nextStage === 'characters' ||
                nextStage === 'storyboard'
                ? nextStage
                : 'storyboard',
            ),
        currentNodes,
        input.edges,
      );
      events.push(
        this.event(
          nextStage,
          nextStage === 'story'
            ? '完整故事已生成，开始独立审查'
            : '阶段结果已生成，等待用户确认',
        ),
      );
      const updated = await this.prisma.productionProject.update({
        where: { id },
        data: {
          plan: JSON.stringify(nextPlan),
          nodes: JSON.stringify(graph.nodes),
          edges: JSON.stringify(graph.edges),
          status: `${statusStage}_review`,
          events: JSON.stringify(events),
          history: JSON.stringify([
            ...this.parseHistory(project.history),
            this.historyEntry(nextStage, nextPlan),
          ]),
        },
      });
      stageSaved = true;
      await this.syncCanvas(project.canvasId, graph.nodes, graph.edges);
      if (nextStage === 'story')
        return this.reviewStory(id, updated, nextPlan, onEvent);
      const result = this.serialize(updated);
      onEvent?.({ type: 'result', project: result });
      return result;
    } catch (error) {
      events.push(
        this.event(
          nextStage,
          `执行失败：${error instanceof Error ? error.message : String(error)}`,
        ),
      );
      await this.prisma.productionProject.update({
        where: { id },
        data: {
          ...(!stageSaved && { status: project.status }),
          events: JSON.stringify(events),
        },
      });
      throw error;
    }
  }

  async startMediaPhase(id: string, input: StartMediaPhaseDto) {
    const project = await this.find(id);
    if (project.status !== `${input.phase}_ready`)
      throw new BadRequestException('当前阶段不能手动执行');
    const phases = this.phaseList(input.phase);
    const updated = await this.prisma.productionProject.update({
      where: { id },
      data: { status: `${input.phase}_running` },
    });
    await this.appendEvent(
      id,
      input.phase,
      `手动启动${input.phase === 'references' ? '角色与场景参考图' : input.phase === 'storyboards' ? '分镜图' : '视频'}阶段`,
    );
    this.schedule(id, phases);
    return this.serialize(updated);
  }

  async reviseStage(
    id: string,
    input: ReviseStageDto,
    onEvent?: (event: ProductionStreamEvent) => void,
  ) {
    const project = await this.find(id);
    const statusStage =
      input.stage === 'imagePrompts'
        ? 'image_prompts'
        : input.stage === 'videoPrompts'
          ? 'video_prompts'
          : input.stage;
    const allowed =
      input.stage === 'requirements'
        ? [
            'requirements_clarifying',
            'requirements_review',
            ...(!project.requirements ? ['failed'] : []),
          ]
        : [`${statusStage}_review`];
    if (!allowed.includes(project.status)) {
      throw new BadRequestException('当前阶段不能修改');
    }
    const currentNodes = input.nodes as ProductionNode[];
    const plan = this.withTargetDuration(
      this.mergePlanWithCanvas(JSON.parse(project.plan), currentNodes),
      project.idea,
    );
    const events = this.parseEvents(project.events);
    const displayFeedback =
      input.stage === 'requirements' &&
      input.feedback.startsWith('我授权你根据已知需求自动补充')
        ? '让 Agent 帮我补充'
        : input.feedback;
    events.push(this.event(input.stage, `用户修改意见：${displayFeedback}`));
    events.push(this.event(input.stage, 'Agent 正在根据修改意见重新生成'));
    await this.prisma.productionProject.update({
      where: { id },
      data: {
        status: `${statusStage}_pending`,
        events: JSON.stringify(events),
      },
    });
    onEvent?.({ type: 'start', projectId: id, stage: input.stage });
    let stageSaved = false;
    try {
      const onChunk = (data: unknown) =>
        onEvent?.({ type: 'chunk', projectId: id, stage: input.stage, data });
      if (input.stage === 'requirements') {
        const previous = project.requirements
          ? JSON.parse(project.requirements)
          : null;
        const requirementsModelId = input.files?.some((file) =>
          file.type.startsWith('image/'),
        )
          ? (await this.models.visionRuntime()).id
          : project.modelId;
        const requirements = await this.planner.requirements(
          `原始需求：${project.idea}\n已有需求摘要：${previous?.brief ?? '无'}\n用户补充：${input.feedback}`,
          requirementsModelId,
          onChunk,
          input.files,
        );
        events.push(
          this.event(
            'requirements',
            requirements.status === 'questions'
              ? '仍需补充关键需求'
              : '需求摘要已更新，等待用户确认',
          ),
        );
        const updated = await this.prisma.productionProject.update({
          where: { id },
          data: {
            requirements: JSON.stringify(requirements),
            history: JSON.stringify([
              ...this.parseHistory(project.history),
              this.historyEntry('requirements', requirements, displayFeedback),
            ]),
            status:
              requirements.status === 'questions'
                ? 'requirements_clarifying'
                : 'requirements_review',
            error: null,
            events: JSON.stringify(events),
          },
        });
        const result = this.serialize(updated);
        onEvent?.({ type: 'result', project: result });
        return result;
      }
      const context = this.plannerContext(project, plan);
      const nextPlan =
        input.stage === 'story'
          ? await (async () => {
              const brief = project.requirements
                ? JSON.parse(project.requirements).brief
                : project.idea;
              const story = this.withTargetDuration(
                await this.planner.story(
                  `原始输入：${project.idea}\n已确认需求：${brief}\n当前故事：${JSON.stringify(plan)}\n用户修改意见：${input.feedback}`,
                  project.modelId,
                  onChunk,
                  context,
                ),
                project.idea,
              );
              return story;
            })()
          : input.stage === 'script'
            ? {
                ...(await this.planner.script(
                  `原始创意：${project.idea}\n当前剧本：${JSON.stringify(plan)}\n用户修改意见：${input.feedback}\n保留未要求修改的场景 ID。`,
                  project.modelId,
                  (data) =>
                    onEvent?.({
                      type: 'chunk',
                      projectId: id,
                      stage: input.stage,
                      data,
                    }),
                  context,
                )),
                ...(context.workflow ? { workflow: context.workflow } : {}),
                comedyMode: context.comedyMode,
                ...(plan.storyReview
                  ? {
                      story: plan.story,
                      synopsis: plan.synopsis,
                      storyArc: plan.storyArc,
                      ...(plan.comedyDesign
                        ? { comedyDesign: plan.comedyDesign }
                        : {}),
                      sourceBasis: plan.sourceBasis,
                      creativeAdditions: plan.creativeAdditions,
                      storyReview: plan.storyReview,
                    }
                  : {}),
                characters: [],
              }
            : input.stage === 'characters'
              ? await (async () => {
                  const assets = await this.planner.characters(
                    { ...plan, revisionFeedback: input.feedback },
                    project.modelId,
                    (data) =>
                      onEvent?.({
                        type: 'chunk',
                        projectId: id,
                        stage: input.stage,
                        data,
                      }),
                  );
                  return {
                    ...plan,
                    characters: assets.characters,
                    props: assets.props,
                  };
                })()
              : input.stage === 'storyboard'
                ? await this.planner.storyboard(
                    { ...plan, revisionFeedback: input.feedback },
                    project.modelId,
                    onChunk,
                  )
                : input.stage === 'imagePrompts'
                  ? await this.planner.imagePrompts(
                      { ...plan, revisionFeedback: input.feedback },
                      project.modelId,
                      onChunk,
                    )
                  : await this.planner.videoPrompts(
                      { ...plan, revisionFeedback: input.feedback },
                      project.modelId,
                      onChunk,
                    );
      const graph = this.mergeLayout(
        input.stage === 'story'
          ? buildProductionStoryGraph(nextPlan)
          : buildProductionGraph(
              nextPlan,
              ['script', 'characters', 'storyboard'].includes(input.stage)
                ? input.stage
                : 'storyboard',
            ),
        currentNodes,
        input.edges,
      );
      events.push(this.event(input.stage, '修改结果已生成，等待用户再次确认'));
      const updated = await this.prisma.productionProject.update({
        where: { id },
        data: {
          plan: JSON.stringify(nextPlan),
          nodes: JSON.stringify(graph.nodes),
          edges: JSON.stringify(graph.edges),
          status: `${statusStage}_review`,
          events: JSON.stringify(events),
          history: JSON.stringify([
            ...this.parseHistory(project.history),
            this.historyEntry(input.stage, nextPlan, displayFeedback),
          ]),
          error: null,
        },
      });
      stageSaved = true;
      await this.syncCanvas(project.canvasId, graph.nodes, graph.edges);
      if (input.stage === 'story')
        return this.reviewStory(id, updated, nextPlan, onEvent);
      const result = this.serialize(updated);
      onEvent?.({ type: 'result', project: result });
      return result;
    } catch (error) {
      events.push(
        this.event(
          input.stage,
          `修改失败：${error instanceof Error ? error.message : String(error)}`,
        ),
      );
      await this.prisma.productionProject.update({
        where: { id },
        data: {
          ...(!stageSaved && { status: project.status }),
          events: JSON.stringify(events),
        },
      });
      throw error;
    }
  }

  async confirm(id: string, input: ConfirmProductionDto) {
    const project = await this.find(id);
    if (
      ![
        'media_ready',
        'media_paused',
        'media_completed',
        'completed_with_errors',
        'references_ready',
        'references_paused',
        'storyboards_ready',
        'storyboards_paused',
        'videos_ready',
        'videos_paused',
      ].includes(project.status)
    ) {
      throw new BadRequestException('请先完成并确认剧本、角色和分镜');
    }
    if (!Array.isArray(input.nodes) || !Array.isArray(input.edges)) {
      throw new BadRequestException('画布数据无效');
    }
    const nodes = input.nodes.map((node) => ({
      ...node,
      data: {
        ...node.data,
        ...(node.data.production
          ? { production: { ...node.data.production } }
          : {}),
      },
    })) as ProductionNode[];
    const sourceHashOf = this.sourceHashes(nodes, input.edges);
    nodes.forEach((node) => {
      if (!this.isMediaNode(node)) return;
      const sourceHash = sourceHashOf(node.id);
      if (node.data.production?.sourceHash) {
        node.data.production.sourceHash = this.normalizeSourceHash(
          node.data.production.sourceHash,
        );
      }
      if (
        node.data.status === ChunkStatus.SUCCESS &&
        node.data.production?.sourceHash &&
        node.data.production.sourceHash !== sourceHash
      ) {
        node.data.production.stale = true;
        delete node.data.status;
        delete node.data.production.taskId;
      } else if (node.data.status !== ChunkStatus.SUCCESS) {
        delete node.data.status;
        delete node.data.error;
      }
    });
    const stage = this.mediaStage(project.status);
    const updated = await this.prisma.productionProject.update({
      where: { id: project.id },
      data: {
        nodes: JSON.stringify(nodes),
        edges: JSON.stringify(input.edges),
        status: stage ? `${stage}_running` : 'media_running',
        error: null,
      },
    });
    await this.syncCanvas(project.canvasId, nodes, input.edges);
    if (stage) this.schedule(id, this.phaseList(stage));
    else this.schedule(id);
    return this.serialize(updated);
  }

  async pause(id: string) {
    const current = await this.find(id);
    const stage = this.mediaStage(current.status);
    if (!stage || !current.status.endsWith('_running'))
      throw new BadRequestException('当前没有可暂停的媒体任务');
    const project = await this.prisma.productionProject.update({
      where: { id },
      data: { status: `${stage}_paused` },
    });
    return this.serialize(project);
  }

  async reviewCurrentStory(id: string) {
    const project = await this.find(id);
    const plan = JSON.parse(project.plan);
    if (!plan.story)
      throw new BadRequestException('当前项目还没有可审查的故事');
    return this.reviewStory(id, project, plan);
  }

  async createPreviz(id: string, input: ConfirmProductionDto) {
    const project = await this.find(id);
    if (
      project.status.endsWith('_running') ||
      project.status.endsWith('_pending')
    )
      throw new BadRequestException('请等待当前任务结束后再创建草图故事板');
    const plan = JSON.parse(project.plan);
    if (!plan.scenes?.some((scene: any) => scene.shots?.length))
      throw new BadRequestException('请先生成并确认分镜表');
    const currentById = new Map<string, ProductionNode>(
      [
        ...this.parseNodes(project.nodes),
        ...(input.nodes as ProductionNode[]),
      ].map((node) => [node.id, node]),
    );
    const currentNodes = [...currentById.values()];
    const previz = buildProductionPrevizGraph(plan, currentNodes);
    if (!previz.nodes.length) return this.serialize(project);
    const nodes = [...currentNodes, ...previz.nodes];
    const edgeById = new Map(
      [...this.parseEdges(project.edges), ...input.edges, ...previz.edges].map(
        (edge) => [edge.id, edge],
      ),
    );
    const edges = [...edgeById.values()];
    const updated = await this.prisma.productionProject.update({
      where: { id },
      data: {
        nodes: JSON.stringify(nodes),
        edges: JSON.stringify(edges),
        events: JSON.stringify([
          ...this.parseEvents(project.events),
          this.event(
            'previz',
            `已创建 ${previz.nodes.length} 个草图节点，可逐镜手动生成`,
          ),
        ]),
      },
    });
    await this.syncCanvas(project.canvasId, nodes, edges);
    return this.serialize(updated);
  }

  async retry(id: string, nodeId: string, input: RetryProductionNodeDto = {}) {
    const project = await this.find(id);
    if (
      !this.mediaStage(project.status) &&
      !project.status.startsWith('media_') &&
      project.status !== 'completed_with_errors'
    ) {
      throw new BadRequestException('当前阶段不能重试媒体任务');
    }
    const nodes = this.parseNodes(project.nodes);
    const node = nodes.find((item) => item.id === nodeId);
    if (!node || !this.isMediaNode(node))
      throw new NotFoundException('生成节点不存在');
    await this.appendEvent(
      id,
      this.mediaStage(project.status) ?? 'media',
      `开始生成：${node.data.title ?? node.id}`,
    );
    const stage =
      node.data.production.kind === PRODUCTION_PHASE.video
        ? 'videos'
        : node.data.production.kind === PRODUCTION_PHASE.storyboard
          ? 'storyboards'
          : 'references';
    delete node.data.status;
    delete node.data.error;
    delete node.data.url;
    if (node.data.production) {
      delete node.data.production.taskId;
      delete node.data.production.lastFrameUrl;
      delete node.data.production.continuityError;
    }
    const edges = this.parseEdges(project.edges).filter(
      (edge) =>
        !input.independent ||
        edge.target !== nodeId ||
        edge.data?.kind !== 'continuity',
    );
    if (input.independent) delete node.data.production.continuity;
    const updated = await this.prisma.productionProject.update({
      where: { id },
      data: {
        nodes: JSON.stringify(nodes),
        edges: JSON.stringify(edges),
        status: `${stage}_running`,
        error: null,
      },
    });
    await this.syncCanvas(project.canvasId, nodes, edges);
    this.schedule(id, [node.data.production.kind], nodeId);
    return this.serialize(updated);
  }

  private async find(id: string) {
    const project = await this.prisma.productionProject.findUnique({
      where: { id },
    });
    if (!project) throw new NotFoundException('制作项目不存在');
    return project;
  }

  private serialize(project: any) {
    return {
      ...project,
      plan: JSON.parse(project.plan),
      requirements: project.requirements
        ? JSON.parse(project.requirements)
        : null,
      history: this.parseHistory(project.history),
      events: this.parseEvents(project.events),
      nodes: this.parseNodes(project.nodes),
      edges: this.parseEdges(project.edges),
    };
  }

  private parseNodes(value: string): ProductionNode[] {
    return JSON.parse(value);
  }

  private parseEdges(value: string) {
    return JSON.parse(value) as Record<string, any>[];
  }

  private parseEvents(value?: string) {
    return value ? JSON.parse(value) : [];
  }

  private parseHistory(value?: string) {
    return value ? JSON.parse(value) : [];
  }

  private historyEntry(stage: string, data: unknown, feedback?: string) {
    return {
      id: randomUUID(),
      stage,
      data,
      feedback,
      createdAt: new Date().toISOString(),
    };
  }

  private async reviewStory(
    id: string,
    project: any,
    plan: any,
    onEvent?: (event: ProductionStreamEvent) => void,
  ) {
    let currentProject = project;
    let currentPlan = plan;
    let storyReview = currentPlan.storyReview;
    let repairCount = currentPlan.autoRepairCount ?? 0;
    const events = this.parseEvents(project.events);
    const brief = project.requirements
      ? JSON.parse(project.requirements).brief
      : project.idea;
    const review = async () => {
      onEvent?.({ type: 'start', projectId: id, stage: 'storyReview' });
      events.push(this.event('storyReview', '正在自动审查故事'));
      try {
        const context = this.plannerContext(currentProject, currentPlan);
        return await this.planner.reviewStory(
          `原始输入：${project.idea}\n已确认需求：${brief}`,
          currentPlan,
          project.modelId,
          context,
        );
      } catch {
        events.push(this.event('storyReview', '审查连接中断，正在自动重试'));
        const context = this.plannerContext(currentProject, currentPlan);
        return this.planner.reviewStory(
          `原始输入：${project.idea}\n已确认需求：${brief}`,
          currentPlan,
          project.modelId,
          context,
        );
      }
    };
    try {
      storyReview ??= await review();
      while (
        storyReview.issues.some((issue) => issue.severity === 'blocking')
      ) {
        if (repairCount >= 3) {
          events.push(
            this.event('storyReview', '自动优化暂未通过，请重新生成故事'),
          );
          const updated = await this.prisma.productionProject.update({
            where: { id },
            data: {
              plan: JSON.stringify({
                ...currentPlan,
                storyReview,
                autoRepairCount: repairCount,
              }),
              status: 'story_review',
              events: JSON.stringify(events),
              error: '自动优化暂未通过，请重新生成故事',
            },
          });
          const result = this.serialize(updated);
          onEvent?.({ type: 'result', project: result });
          return result;
        }
        repairCount += 1;
        const blockingIssues = storyReview.issues.filter(
          (issue) => issue.severity === 'blocking',
        );
        const context = this.plannerContext(currentProject, currentPlan);
        events.push(
          this.event('story', `正在自动优化故事（第 ${repairCount} 轮）`),
        );
        await this.prisma.productionProject.update({
          where: { id },
          data: { events: JSON.stringify(events), status: 'story_review' },
        });
        onEvent?.({ type: 'start', projectId: id, stage: 'story' });
        const revised = this.withTargetDuration(
          await this.planner.story(
            `原始输入：${project.idea}\n已确认需求：${brief}\n当前故事：${JSON.stringify(currentPlan)}\n自动审查修订意见：${JSON.stringify(blockingIssues)}\n必须同步修改故事正文、storyArc、comedyDesign、表演节拍和时长预算，不能只修改结构字段。`,
            project.modelId,
            (data) =>
              onEvent?.({ type: 'chunk', projectId: id, stage: 'story', data }),
            context,
          ),
          project.idea,
        );
        currentPlan = { ...revised, autoRepairCount: repairCount };
        const graph = this.mergeLayout(
          buildProductionStoryGraph(currentPlan),
          this.parseNodes(currentProject.nodes),
          this.parseEdges(currentProject.edges),
        );
        events.push(
          this.event('story', `第 ${repairCount} 轮优化已生成，正在复审`),
        );
        currentProject = await this.prisma.productionProject.update({
          where: { id },
          data: {
            plan: JSON.stringify(currentPlan),
            nodes: JSON.stringify(graph.nodes),
            edges: JSON.stringify(graph.edges),
            status: 'story_review',
            events: JSON.stringify(events),
            history: JSON.stringify([
              ...this.parseHistory(currentProject.history),
              this.historyEntry(
                'story',
                currentPlan,
                `自动优化第 ${repairCount} 轮`,
              ),
            ]),
            error: null,
          },
        });
        await this.syncCanvas(
          currentProject.canvasId,
          graph.nodes,
          graph.edges,
        );
        storyReview = await review();
      }
      events.push(this.event('storyReview', '故事自动优化完成，等待用户确认'));
      const updated = await this.prisma.productionProject.update({
        where: { id },
        data: {
          plan: JSON.stringify({
            ...currentPlan,
            storyReview,
            autoRepairCount: repairCount,
          }),
          status: 'story_review',
          events: JSON.stringify(events),
          error: null,
        },
      });
      const result = this.serialize(updated);
      onEvent?.({ type: 'result', project: result });
      return result;
    } catch {
      events.push(this.event('storyReview', '自动优化暂时失败，请重新执行'));
      const preservedPlan = { ...currentPlan, storyReview: undefined };
      const updated = await this.prisma.productionProject.update({
        where: { id },
        data: {
          plan: JSON.stringify({
            ...preservedPlan,
            autoRepairCount: repairCount,
          }),
          status: 'story_review',
          events: JSON.stringify(events),
          error: '故事已保存，自动优化暂时失败，请重新执行',
        },
      });
      const result = this.serialize(updated);
      onEvent?.({ type: 'result', project: result });
      return result;
    }
  }

  private event(stage: string, message: string) {
    return {
      id: randomUUID(),
      stage,
      message,
      createdAt: new Date().toISOString(),
    };
  }

  private async appendEvent(id: string, stage: string, message: string) {
    await this.serializedWrite(id, async () => {
      const project = await this.find(id);
      const events = [
        ...this.parseEvents(project.events),
        this.event(stage, message),
      ];
      await this.prisma.productionProject.update({
        where: { id },
        data: { events: JSON.stringify(events) },
      });
    });
  }

  private mergePlanWithCanvas(plan: any, nodes: ProductionNode[]) {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    return {
      ...plan,
      ...(plan.storyReview &&
      !plan.scenes?.length &&
      byId.get('production-story')?.data.production?.kind === 'story'
        ? { story: byId.get('production-story')?.data.text ?? plan.story }
        : {}),
      characters: (plan.characters ?? []).map((character: any) => ({
        ...character,
        name: byId.get(`subject-${character.id}`)?.data.name ?? character.name,
        description:
          byId.get(`subject-${character.id}`)?.data.description ??
          character.description,
      })),
      scenes: (plan.scenes ?? []).map((scene: any) => ({
        ...scene,
        script: byId.get(`text-${scene.id}`)?.data.text ?? scene.script,
      })),
    };
  }

  private mergeLayout(
    graph: { nodes: ProductionNode[]; edges: any[] },
    currentNodes: ProductionNode[],
    currentEdges: any[] = [],
  ) {
    const current = new Map(currentNodes.map((node) => [node.id, node]));
    const generatedIds = new Set(graph.nodes.map((node) => node.id));
    const preserved = currentNodes.filter(
      (node) =>
        node.data.production?.kind === PRODUCTION_PHASE.previz &&
        !generatedIds.has(node.id),
    );
    const preservedIds = new Set(preserved.map((node) => node.id));
    const availableIds = new Set([...generatedIds, ...preservedIds]);
    const edgeIds = new Set(graph.edges.map((edge) => edge.id));
    const preservedEdges = currentEdges.filter(
      (edge) =>
        !edgeIds.has(edge.id) &&
        (preservedIds.has(edge.source) || preservedIds.has(edge.target)) &&
        availableIds.has(edge.source) &&
        availableIds.has(edge.target),
    );
    return {
      ...graph,
      edges: [...graph.edges, ...preservedEdges],
      nodes: graph.nodes
        .map((node) => {
          const existing = current.get(node.id);
          if (!existing) return node;
          if (node.data.production?.kind === 'story')
            return { ...node, position: existing.position, data: node.data };
          const prompt = node.data.production?.prompt;
          const promptChanged = Boolean(
            prompt &&
            existing.data.production?.prompt &&
            existing.data.production.prompt !== prompt,
          );
          const data =
            node.type === 'shotTableNode'
              ? node.data
              : prompt
                ? {
                    ...existing.data,
                    title: node.data.title ?? existing.data.title,
                    draftText: node.data.draftText ?? prompt,
                    draftState: promptChanged
                      ? undefined
                      : existing.data.draftState,
                    ...(promptChanged
                      ? { url: '', status: undefined, error: null }
                      : {}),
                    production: {
                      ...existing.data.production,
                      ...node.data.production,
                      prompt,
                      stale: promptChanged || existing.data.production?.stale,
                    },
                  }
                : existing.data;
          return {
            ...node,
            position: existing.position,
            data,
          };
        })
        .concat(preserved),
    };
  }

  private schedule(
    id: string,
    phases: string[] = ACTIVE_PHASES,
    targetNodeId?: string,
  ) {
    if (this.active.has(id)) return;
    this.active.add(id);
    setImmediate(() => {
      void this.run(id, phases, targetNodeId).finally(() =>
        this.active.delete(id),
      );
    });
  }

  private mediaStage(status: string) {
    return ['references', 'storyboards', 'videos'].find((stage) =>
      status.startsWith(`${stage}_`),
    );
  }

  private phaseList(stage: string) {
    return stage === 'references'
      ? [
          PRODUCTION_PHASE.character,
          PRODUCTION_PHASE.prop,
          PRODUCTION_PHASE.scene,
        ]
      : stage === 'storyboards'
        ? [PRODUCTION_PHASE.storyboard]
        : [PRODUCTION_PHASE.video];
  }

  private async run(id: string, phases: string[], targetNodeId?: string) {
    const initial = await this.find(id);
    const stage =
      this.mediaStage(initial.status) ??
      (phases.includes(PRODUCTION_PHASE.video)
        ? 'videos'
        : phases.includes(PRODUCTION_PHASE.storyboard)
          ? 'storyboards'
          : 'references');
    const running =
      initial.status === 'media_running' ? 'media_running' : `${stage}_running`;
    try {
      for (const phase of phases) {
        let project = await this.find(id);
        if (project.status !== running) return;
        const nodeIds = this.parseNodes(project.nodes)
          .filter(
            (node) =>
              node.data.production?.kind === phase &&
              (!targetNodeId || node.id === targetNodeId),
          )
          .map((node) => node.id);
        const runNode = async (nodeId: string) => {
          const current = await this.find(id);
          if (current.status !== running) return false;
          const node = this.parseNodes(current.nodes).find(
            (item) => item.id === nodeId,
          );
          if (!node || node.data.status === ChunkStatus.SUCCESS) return true;
          if (!this.dependenciesReady(node, current.nodes, current.edges)) {
            await this.failNode(
              id,
              nodeId,
              node.data.production?.continuity
                ? '请先成功生成上一镜，或选择使用本分镜图独立生成'
                : '上游内容尚未生成成功',
            );
            return true;
          }
          try {
            if (phase === PRODUCTION_PHASE.video)
              await this.generateVideo(id, nodeId);
            else await this.generateImage(id, nodeId);
          } catch (error) {
            await this.failNode(
              id,
              nodeId,
              error instanceof Error ? error.message : String(error),
            );
          }
          return true;
        };
        if (phase === PRODUCTION_PHASE.video) {
          const pending = new Set(nodeIds);
          const inFlight = new Map<string, Promise<void>>();
          const edges = this.parseEdges(project.edges);
          let stopped = false;
          while (pending.size || inFlight.size) {
            for (const nodeId of pending) {
              if (inFlight.size >= VIDEO_CONCURRENCY || stopped) break;
              if (
                edges.some(
                  (edge) =>
                    edge.target === nodeId &&
                    (pending.has(edge.source) || inFlight.has(edge.source)),
                )
              )
                continue;
              pending.delete(nodeId);
              const generating = runNode(nodeId)
                .then((keepRunning) => {
                  if (!keepRunning) stopped = true;
                })
                .finally(() => {
                  inFlight.delete(nodeId);
                });
              inFlight.set(nodeId, generating);
            }
            if (inFlight.size) await Promise.race(inFlight.values());
            else if (pending.size) {
              // A cycle or missing upstream result cannot become ready in this batch.
              for (const nodeId of pending) {
                if (!(await runNode(nodeId))) {
                  stopped = true;
                  break;
                }
              }
              pending.clear();
            }
            if (stopped) {
              await Promise.all(inFlight.values());
              return;
            }
          }
        } else {
          let nextIndex = 0;
          const worker = async () => {
            while (nextIndex < nodeIds.length) {
              const nodeId = nodeIds[nextIndex++];
              if (!(await runNode(nodeId))) return false;
            }
            return true;
          };
          const results = await Promise.all(
            Array.from(
              { length: Math.min(IMAGE_CONCURRENCY, nodeIds.length) },
              worker,
            ),
          );
          if (results.includes(false)) return;
        }
      }
      const project = await this.find(id);
      if (project.status !== running) return;
      const failed = this.parseNodes(project.nodes).some(
        (node) =>
          this.isMediaNode(node) && node.data.status === ChunkStatus.FAILED,
      );
      await this.prisma.productionProject.update({
        where: { id },
        data: { status: `${stage}_review` },
      });
      await this.appendEvent(
        id,
        stage,
        failed
          ? '当前媒体批次已结束，存在失败项，等待用户处理'
          : '当前媒体批次已生成，等待用户确认',
      );
    } catch (error) {
      await this.prisma.productionProject
        .update({
          where: { id },
          data: {
            status: 'failed',
            error: error instanceof Error ? error.message : String(error),
          },
        })
        .catch(() => undefined);
    }
  }

  private dependenciesReady(
    node: ProductionNode,
    rawNodes: string,
    rawEdges: string,
  ) {
    const nodes = this.parseNodes(rawNodes);
    const edges = this.parseEdges(rawEdges);
    return edges
      .filter((edge) => edge.target === node.id)
      .map((edge) => nodes.find((item) => item.id === edge.source))
      .filter((source) => source && this.isMediaNode(source))
      .every(
        (source) =>
          source.data.status === ChunkStatus.SUCCESS && source.data.url,
      );
  }

  private async generateImage(id: string, nodeId: string) {
    await this.patchNode(id, nodeId, {
      status: ChunkStatus.PROCESSING,
      error: null,
    });
    const project = await this.find(id);
    const nodes = this.parseNodes(project.nodes);
    const node = nodes.find((item) => item.id === nodeId);
    const incoming = this.parseEdges(project.edges)
      .filter(
        (edge) =>
          edge.target === nodeId && edge.data?.kind !== 'sceneMembership',
      )
      .map((edge) => nodes.find((item) => item.id === edge.source))
      .filter(Boolean) as ProductionNode[];
    const sceneReference =
      node.data.production?.kind === PRODUCTION_PHASE.scene;
    const propReference = node.data.production?.kind === PRODUCTION_PHASE.prop;
    const references =
      sceneReference || propReference
        ? []
        : incoming
            .filter(
              (item, index, items) =>
                this.isMediaNode(item) &&
                item.data.url &&
                items.findIndex((candidate) => candidate.id === item.id) ===
                  index,
            )
            .slice(0, 8);
    const context = incoming
      .flatMap((item) => {
        if (sceneReference) return [];
        if (
          propReference &&
          (item.type !== 'subjectNode' ||
            item.data.production?.propId !== node.data.production?.propId) &&
          item.type !== 'textNode'
        )
          return [];
        if (item.type === 'textNode') return [item.data.text];
        if (item.type === 'subjectNode')
          return [`${item.data.name}：${item.data.description}`];
        return [];
      })
      .filter(Boolean);
    const plan = JSON.parse(project.plan);
    const storyboard = [PRODUCTION_PHASE.storyboard, PRODUCTION_PHASE.previz].includes(
      node.data.production?.kind,
    );
    const prompt = [
      node.data.draftText || node.data.production.prompt,
      ...context,
      storyboard && storyboardImageLayoutPrompt(node.data.draftText || node.data.production.prompt),
      references.length
        ? `参考图映射（编号与后续图片一一对应，禁止互换身份或混合物体结构）：\n${references
            .map(
              (item, index) =>
                `图片${index + 1}＝${item.data.title ?? item.id}`,
            )
            .join('\n')}`
        : '',
      `整体视觉风格：${plan.visualStyle}`,
      !sceneReference &&
        '保持所有参考角色外貌、年龄、服装、关键道具和场景风格一致。角色三视图是身份、面容、体型和服装结构的统一依据。关键道具三视图中的材质、形状、组成部件、尺寸比例、标记和已有文字不得重新设计。',
      storyboard &&
      references.some(
        (item) => item.data.production?.kind === PRODUCTION_PHASE.scene,
      )
        ? '场景参考图只提供地点、空间布局、材质、光线与色彩，不继承其无人空景状态、机位、构图或生成提示词；当前分镜的角色、动作、机位和构图以当前提示词为准。'
        : '',
      sceneReference
        ? '这是干净空景资产：只保留拍摄场地，不合成任何角色、道具资产或剧情表演。'
        : propReference
          ? '这是独立道具资产：只绘制物体或固定连接组件，不合成任何角色、动物、人体局部、角色操作或剧情表演。'
          : '',
    ]
      .filter(Boolean)
      .join('\n');
    const runtimeModel = await this.models.runtime(undefined, 'image');
    const imageInput = {
      runtimeModel,
      message: [
        { type: 'text', text: prompt },
        ...references.map((item) => ({
          type: 'image_url',
          image_url: item.data.url,
        })),
      ] as any,
      textList: [],
      config: {
        ratio: node.data.config?.ratio || plan.ratio,
        resolution: node.data.config?.resolution || '2K',
        count: 1,
        edit: references.length > 0,
      },
    };
    const result = sceneReference
      ? await genSceneReferenceImage(
          imageInput,
          await this.models.visionRuntime(),
        )
      : await genImage(imageInput);
    const image = result.content[0]?.image;
    if (!image) throw new Error('图片生成接口未返回结果');
    const url = image.startsWith('data:image/')
      ? await this.images.upload(image)
      : image;
    await this.patchNode(id, nodeId, {
      url,
      status: ChunkStatus.SUCCESS,
      error: null,
    });
    await this.patchProduction(id, nodeId, {
      sourceHash: this.sourceHash(
        nodeId,
        nodes,
        this.parseEdges(project.edges),
      ),
      stale: false,
    });
    await this.appendEvent(
      id,
      'media',
      `已完成：${node.data.title ?? node.id}`,
    );
  }

  private async generateVideo(id: string, nodeId: string) {
    let project = await this.find(id);
    const nodes = this.parseNodes(project.nodes);
    const node = nodes.find((item) => item.id === nodeId);
    const edges = this.parseEdges(project.edges);
    const firstFrame = edges
      .filter((edge) => edge.target === nodeId)
      .map((edge) => nodes.find((item) => item.id === edge.source))
      .find(
        (item) =>
          item?.type === 'imageNode' &&
          item.data.status === ChunkStatus.SUCCESS,
      );
    if (!firstFrame) throw new Error('缺少已完成的分镜图');
    const continuity = node.data.production.continuity;
    const previousVideo = continuity?.previousVideoId
      ? nodes.find((item) => item.id === continuity.previousVideoId)
      : undefined;
    if (
      continuity &&
      (!previousVideo ||
        previousVideo.data.status !== ChunkStatus.SUCCESS ||
        !previousVideo.data.url)
    )
      throw new Error('请先成功生成上一镜，或选择使用本分镜图独立生成');
    if (continuity && !previousVideo.data.production?.lastFrameUrl)
      throw new Error(
        previousVideo.data.production?.continuityError ||
          '上一镜尾帧尚未准备好，请重试或选择独立生成',
      );
    const firstFrameUrl = continuity
      ? previousVideo.data.production.lastFrameUrl
      : firstFrame.data.url;
    const lastFrameUrl = continuity
      ? undefined
      : node.data.config?.lastFrameUrl;
    const prompt = [
      node.data.draftText || node.data.production.prompt,
      continuity?.prompt,
      node.data.production.outgoingContinuity?.prompt,
    ]
      .filter(Boolean)
      .join('\n\n');
    const runtimeModel = await this.models.runtime(
      node.data.config?.model,
      'video',
    );
    let taskId = node.data.production.taskId as string | undefined;
    await this.appendEvent(
      id,
      'media',
      `开始生成：${node.data.title ?? node.id}`,
    );
    await this.patchNode(id, nodeId, {
      status: ChunkStatus.PROCESSING,
      error: null,
      config: { ...node.data.config, firstFrameUrl, lastFrameUrl },
    });
    if (!taskId) {
      const task = await genVideo({
        runtimeModel,
        message: [
          {
            type: 'text',
            text: prompt,
          },
        ],
        textList: [],
        config: {
          ...node.data.config,
          firstFrameUrl,
          lastFrameUrl,
          promptExtend: !(
            continuity || node.data.production.outgoingContinuity
          ),
          videoMode: 'imageToVideo',
        },
      });
      taskId = task.task_id;
      await this.patchProduction(id, nodeId, { taskId });
    }
    const deadline = Date.now() + VIDEO_TIMEOUT_MS;
    while (true) {
      project = await this.find(id);
      if (
        project.status !== 'videos_running' &&
        project.status !== 'media_running'
      )
        return;
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('视频生成等待超时，请稍后重试');
      let timeout: ReturnType<typeof setTimeout>;
      const { output } = await Promise.race([
        queryVideoTask(taskId, runtimeModel),
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(
            () => reject(new Error('视频生成等待超时，请稍后重试')),
            remaining,
          );
        }),
      ]).finally(() => clearTimeout(timeout));
      if (output?.task_status === 'SUCCEEDED') {
        await this.patchNode(id, nodeId, {
          url: output.video_url,
          status: ChunkStatus.SUCCESS,
          error: null,
        });
        await this.patchProduction(id, nodeId, {
          sourceHash: this.sourceHash(
            nodeId,
            nodes,
            this.parseEdges(project.edges),
          ),
          stale: false,
        });
        if (
          edges.some(
            (edge) =>
              edge.source === nodeId && edge.data?.kind === 'continuity',
          )
        ) {
          try {
            const lastFrameUrl = await this.images.extractLastFrame(
              output.video_url,
            );
            await this.patchProduction(id, nodeId, { lastFrameUrl });
          } catch (error) {
            const continuityError = `尾帧提取失败：${error instanceof Error ? error.message : String(error)}`;
            await this.patchProduction(id, nodeId, { continuityError });
            await this.appendEvent(id, 'media', continuityError);
          }
        }
        await this.appendEvent(
          id,
          'media',
          `已完成：${node.data.title ?? node.id}`,
        );
        return;
      }
      if (output?.task_status === 'FAILED') {
        throw new Error(output.message || '视频生成任务失败');
      }
      await new Promise((resolve) =>
        setTimeout(
          resolve,
          Math.min(VIDEO_POLL_INTERVAL_MS, Math.max(0, deadline - Date.now())),
        ),
      );
    }
  }

  private async failNode(id: string, nodeId: string, error: string) {
    await this.patchNode(id, nodeId, { status: ChunkStatus.FAILED, error });
    await this.appendEvent(id, 'media', `生成失败：${error}`);
  }

  private async patchProduction(
    id: string,
    nodeId: string,
    production: Record<string, any>,
  ) {
    await this.serializedWrite(id, async () => {
      const project = await this.find(id);
      const nodes = this.parseNodes(project.nodes);
      const node = nodes.find((item) => item.id === nodeId);
      node.data.production = { ...node.data.production, ...production };
      await this.saveGraph(id, nodes, this.parseEdges(project.edges));
    });
  }

  private async patchNode(
    id: string,
    nodeId: string,
    data: Record<string, any>,
  ) {
    await this.serializedWrite(id, async () => {
      const project = await this.find(id);
      const nodes = this.parseNodes(project.nodes);
      const node = nodes.find((item) => item.id === nodeId);
      if (!node) throw new NotFoundException('生成节点不存在');
      node.data = { ...node.data, ...data };
      if (data.error === null) delete node.data.error;
      await this.saveGraph(id, nodes, this.parseEdges(project.edges));
    });
  }

  private async serializedWrite<T>(id: string, write: () => Promise<T>) {
    const previous = this.writeQueues.get(id) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(write);
    this.writeQueues.set(id, current);
    try {
      return await current;
    } finally {
      if (this.writeQueues.get(id) === current) this.writeQueues.delete(id);
    }
  }

  private async saveGraph(
    id: string,
    nodes: ProductionNode[],
    edges: Record<string, any>[],
  ) {
    const updated = await this.prisma.productionProject.update({
      where: { id },
      data: { nodes: JSON.stringify(nodes), edges: JSON.stringify(edges) },
    });
    await this.syncCanvas(updated.canvasId, nodes, edges);
  }

  private async syncCanvas(canvasId: string, nodes: any[], edges: any[]) {
    const existing = await this.prisma.canvasState.findUnique({
      where: { id: canvasId },
    });
    const currentNodes = existing ? this.parseNodes(existing.nodes) : [];
    const currentEdges = existing ? this.parseEdges(existing.edges) : [];
    const incomingNodes = new Map(nodes.map((node) => [node.id, node]));
    const managedNodeIds = new Set([
      ...incomingNodes.keys(),
      ...currentNodes
        .filter((node) => node.data?.production)
        .map((node) => node.id),
    ]);
    const currentNodeIds = new Set(currentNodes.map((node) => node.id));
    const mergedNodes = currentNodes
      .filter((node) => !node.data?.production || incomingNodes.has(node.id))
      .map((node) => {
        const incoming = incomingNodes.get(node.id);
        if (!incoming) return node;
        if (node.data?.url && 'url' in incoming.data && !incoming.data.url) {
          return {
            ...node,
            ...incoming,
            position: node.position,
            data: {
              ...incoming.data,
              url: node.data.url,
              status: node.data.status,
              error: node.data.error,
            },
          };
        }
        return { ...node, ...incoming, position: node.position };
      });
    const mergedNodeIds = new Set([
      ...mergedNodes.map((node) => node.id),
      ...incomingNodes.keys(),
    ]);
    const mergedEdges = currentEdges.filter(
      (edge) =>
        mergedNodeIds.has(edge.source) &&
        mergedNodeIds.has(edge.target) &&
        !(managedNodeIds.has(edge.source) && managedNodeIds.has(edge.target)),
    );
    const values = {
      nodes: JSON.stringify([
        ...mergedNodes,
        ...nodes.filter((node) => !currentNodeIds.has(node.id)),
      ]),
      edges: JSON.stringify([...mergedEdges, ...edges]),
    };
    await this.prisma.canvasState.upsert({
      where: { id: canvasId },
      create: { id: canvasId, ...values },
      update: values,
    });
  }

  private sourceHash(
    nodeId: string,
    nodes: ProductionNode[],
    edges: Record<string, any>[],
  ): string {
    return this.sourceHashes(nodes, edges)(nodeId);
  }

  private sourceHashes(nodes: ProductionNode[], edges: Record<string, any>[]) {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const incomingById = new Map<string, Record<string, any>[]>();
    for (const edge of edges) {
      if (edge.data?.kind === 'sceneMembership') continue;
      const incoming = incomingById.get(edge.target) ?? [];
      incoming.push(edge);
      incomingById.set(edge.target, incoming);
    }
    for (const incoming of incomingById.values())
      incoming.sort((left, right) => left.source.localeCompare(right.source));
    const hashes = new Map<string, string>();
    const visiting = new Set<string>();
    const hash = (nodeId: string): string => {
      if (visiting.has(nodeId)) return '';
      const cached = hashes.get(nodeId);
      if (cached) return cached;
      const node = byId.get(nodeId);
      if (!node) return '';
      visiting.add(nodeId);
      const incoming = (incomingById.get(nodeId) ?? []).map((edge) => {
        const continuationFrame =
          edge.data?.kind === 'continuity'
            ? byId.get(edge.source)?.data.production?.lastFrameUrl
            : undefined;
        return `${hash(edge.source)}:${continuationFrame ?? ''}`;
      });
      const config = { ...node.data.config };
      delete config.firstFrameUrl;
      delete config.lastFrameUrl;
      const value = this.hashSourceSignature({
        text: node.data.text,
        name: node.data.name,
        description: node.data.description,
        prompt: node.data.draftText || node.data.production?.prompt,
        config,
        incoming,
      });
      visiting.delete(nodeId);
      hashes.set(nodeId, value);
      return value;
    };
    return hash;
  }

  private hashSourceSignature(signature: unknown) {
    return `sha256:${createHash('sha256').update(JSON.stringify(signature)).digest('hex')}`;
  }

  private normalizeSourceHash(signature: string): string {
    if (!signature.startsWith('{')) return signature;
    try {
      const value = JSON.parse(signature);
      if (!Array.isArray(value.incoming)) return signature;
      // Fold old nested JSON signatures so unchanged paid outputs survive the migration.
      value.incoming = value.incoming.map((incoming: string) => {
        if (!incoming.startsWith('{')) return incoming;
        let depth = 0;
        let quoted = false;
        let escaped = false;
        for (let index = 0; index < incoming.length; index++) {
          const char = incoming[index];
          if (quoted) {
            if (escaped) escaped = false;
            else if (char === '\\') escaped = true;
            else if (char === '"') quoted = false;
          } else if (char === '"') quoted = true;
          else if (char === '{') depth++;
          else if (char === '}' && --depth === 0) {
            const end = index + 1;
            if (incoming[end] !== ':')
              throw new Error('Invalid legacy signature');
            return (
              this.normalizeSourceHash(incoming.slice(0, end)) +
              incoming.slice(end)
            );
          }
        }
        throw new Error('Invalid legacy signature');
      });
      return this.hashSourceSignature(value);
    } catch {
      return signature;
    }
  }

  private isMediaNode(node: ProductionNode) {
    return node.type === 'imageNode' || node.type === 'videoNode';
  }
}
