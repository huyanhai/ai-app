const assert = require('node:assert/strict');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { resolve } = require('node:path');

if (!process.argv.includes('--live')) {
  console.error('Run with --live to use the configured text model.');
  process.exit(1);
}
const backendRoot = resolve(__dirname, '..');
process.chdir(backendRoot);
process.env.TS_NODE_PROJECT = resolve(backendRoot, 'tsconfig.json');
require('ts-node/register/transpile-only');
require('tsconfig-paths').register({
  baseUrl: backendRoot,
  paths: { '@/*': ['src/*'] },
});
require('dotenv').config({ quiet: true });
const { PrismaClient } = require('@prisma/client');
const { ModelsService } = require('../src/modules/models/models.service');
const {
  ProductionPlanner,
} = require('../src/modules/production/production.planner');
const {
  ProductionService,
} = require('../src/modules/production/production.service');

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outputDir = resolve(backendRoot, '../output/comedy-live', stamp);
mkdirSync(outputDir, { recursive: true });
const save = (name, data) =>
  writeFileSync(
    resolve(outputDir, `${name}.json`),
    JSON.stringify(data, null, 2),
  );
const db = new PrismaClient();
const idea =
  '请生成45秒、16:9的原创无声搞笑动画。主角是一只过分讲究体面的小刺猬和一只淡定的小蜗牛，场景只有公园的自拍照相亭。小刺猬想在合照前整理好自己的领结，小蜗牛配合拍照，最后两人接受一张意外但开心的合照。用夸张表情、动作蓄势、兑现和反应停顿制造笑点，保留角色与结局。借鉴《倒霉熊》《两只虫子》的喜剧思想，不使用其角色、场景或具体桥段。不要对白、旁白、字幕，其他细节由Agent决定，不再追问。';
let project;
let canvas;
const trace = [];
const reviews = [];
const scripts = [];
const writeStory = (result) =>
  writeFileSync(
    resolve(outputDir, 'story.md'),
    `# ${result.plan.title}\n\n${result.plan.story}\n\n${result.plan.scenes?.length ? `## 剧本\n\n${result.plan.scenes.map((scene) => `### ${scene.title}\n\n${scene.script}`).join('\n\n')}\n` : ''}`,
  );
const prisma = {
  productionProject: {
    create: async ({ data }) => (project = { ...data }),
    findUnique: async () => ({ ...project }),
    update: async ({ data }) => (project = { ...project, ...data }),
  },
  canvasState: {
    findUnique: async () => canvas,
    upsert: async ({ create, update }) =>
      (canvas = canvas ? { ...canvas, ...update } : create),
  },
};
const event = (item) => {
  if (item.type === 'chunk') return;
  trace.push({
    time: new Date().toISOString(),
    type: item.type,
    stage: item.stage,
    status: item.project?.status,
  });
  console.log(JSON.stringify(trace.at(-1)));
};

async function main() {
  const models = new ModelsService(db);
  const modelIndex = process.argv.indexOf('--model-id');
  const runtime = await models.runtime(
    modelIndex < 0 ? undefined : process.argv[modelIndex + 1],
    'text',
  );
  console.log(JSON.stringify({ model: runtime.modelId, outputDir }));
  save('input', {
    idea,
    model: runtime.modelId,
    startedAt: new Date().toISOString(),
  });
  const planner = new ProductionPlanner(models);
  const getModel = planner.model.bind(planner);
  let rawCalls = 0;
  planner.model = async (...args) => {
    const model = await getModel(...args);
    const stream = model.stream.bind(model);
    model.stream = async (...input) => {
      const call = ++rawCalls;
      const source = await stream(...input);
      return (async function* () {
        let text = '';
        try {
          for await (const chunk of source) {
            text += chunk.text;
            yield chunk;
          }
        } finally {
          writeFileSync(resolve(outputDir, `raw-story-${call}.txt`), text);
        }
      })();
    };
    return model;
  };
  for (const method of ['story', 'reviewStory', 'reviewScript']) {
    const original = planner[method].bind(planner);
    let calls = 0;
    planner[method] = async (...args) => {
      const call = ++calls;
      console.log(JSON.stringify({ method, call, state: 'started' }));
      const started = Date.now();
      try {
        const result = await original(...args);
        save(`${method}-${call}`, result);
        if (method === 'reviewScript')
          scripts.push({ call, review: result, script: args[1] });
        if (method === 'reviewStory') reviews.push({ call, review: result });
        console.log(
          JSON.stringify({
            method,
            call,
            state: 'completed',
            elapsedMs: Date.now() - started,
          }),
        );
        return result;
      } catch (error) {
        save(`${method}-${call}-error`, { message: error.message });
        console.log(
          JSON.stringify({
            method,
            call,
            state: 'failed',
            message: error.message,
          }),
        );
        throw error;
      }
    };
  }
  const service = new ProductionService(prisma, planner, models, {});
  const resumeIndex = process.argv.indexOf('--from-story');
  let result;
  if (resumeIndex >= 0) {
    const seed = JSON.parse(
      readFileSync(resolve(process.argv[resumeIndex + 1]), 'utf8'),
    );
    project = {
      ...seed,
      modelId: runtime.id,
      status: 'story_review',
      error: null,
    };
    for (const key of ['requirements', 'nodes', 'edges', 'events', 'history'])
      project[key] = JSON.stringify(seed[key]);
    project.plan = JSON.stringify({
      ...seed.plan,
      storyReview: undefined,
      autoRepairCount: 0,
    });
    if (process.argv.includes('--revise')) {
      const feedbackIndex = process.argv.indexOf('--feedback-file');
      const feedback =
        feedbackIndex >= 0
          ? readFileSync(
              resolve(process.argv[feedbackIndex + 1]),
              'utf8',
            ).trim()
          : '保留小刺猬、小蜗牛、自拍照相亭和开心接受意外合照的结局。当前正文只有拉领结、松地板、撞支架的一条事故链，蜗牛只是等待和笑，45秒笑点单薄。请只围绕领结整理和自拍操作建立一条观众能提前看懂的规则，演出刺猬过度讲究体面造成的具体选择、失败后主动换办法、小蜗牛淡定但有辨识度的动作反应。把每个关键笑点的蓄势、可见兑现、眼神或身体反应与停顿写进正文；不要用“越急越乱、表情夸张、手忙脚乱”代替描写，不添加地板或支架故障填笑点，压缩重复的看照片、微笑、贴照片收尾。不是增加固定反转数量，重点是可表演和有变化。';
      assert.ok(feedback, 'Revision feedback must not be empty.');
      save('revision-input', { feedback });
      result = await service.reviseStage(
        project.id,
        {
          stage: 'story',
          feedback,
          nodes: seed.nodes,
          edges: seed.edges,
        },
        event,
      );
    } else {
      result = await service.reviewCurrentStory(project.id);
    }
  } else {
    result = await service.create({ idea, modelId: runtime.id }, event);
  }
  save('requirements', result.requirements);
  assert.equal(result.requirements.comedyMode, 'silent-physical');
  if (resumeIndex < 0) {
    assert.equal(result.status, 'requirements_review');
    result = await service.confirmStage(
      result.id,
      { nodes: [], edges: [] },
      event,
    );
  }
  save('story-final', result);
  writeStory(result);
  assert.equal(result.error ?? null, null, result.error);
  assert.equal(result.status, 'story_review');
  assert.ok(result.plan.storyReview);
  assert.ok(
    !result.plan.storyReview.issues.some(
      (issue) => issue.severity === 'blocking',
    ),
  );
  const approvedStory = result.plan.story;
  result = await service.confirmStage(
    result.id,
    { nodes: result.nodes, edges: result.edges },
    event,
  );
  save('script-final', result);
  assert.equal(result.status, 'script_review');
  assert.equal(result.plan.story, approvedStory);
  assert.equal(result.plan.comedyMode, 'silent-physical');
  assert.ok(result.plan.comedyPerformance?.beats.length);
  assert.ok(
    scripts.length &&
      !scripts
        .at(-1)
        .review.issues.some((issue) => issue.severity === 'blocking'),
  );
  const report = {
    pipelinePassed: true,
    model: runtime.modelId,
    storyReviewCount: reviews.length,
    storyRepairCount: result.plan.autoRepairCount ?? 0,
    scriptReviewCount: scripts.length,
    scriptRepairCount: result.plan.scriptAutoRepairCount,
    title: result.plan.title,
    sceneCount: result.plan.scenes.length,
    comedyBeatCount: result.plan.comedyPerformance.beats.length,
  };
  save('result', report);
  writeStory(result);
  console.log(JSON.stringify(report));
}

main()
  .catch((error) => {
    save('failure', { message: error.message });
    save('result', { pipelinePassed: false, error: error.message });
    if (project) save('project-at-failure', project);
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    save('trace', trace);
    save('script-reviews', scripts);
    await db.$disconnect();
    console.log(JSON.stringify({ outputDir }));
  });
