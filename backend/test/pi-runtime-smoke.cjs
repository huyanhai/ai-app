const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { resolve } = require('node:path');

const backendRoot = resolve(__dirname, '..');
process.env.TS_NODE_PROJECT = resolve(backendRoot, 'tsconfig.json');
require('ts-node/register/transpile-only');
require('tsconfig-paths').register({
  baseUrl: backendRoot,
  paths: { '@/*': ['src/*'] },
});
const { PiChatModel } = require('../src/common/llm/pi/model');
const { createAgent } = require('../src/common/llm/pi/agent');
const { tool } = require('../src/common/llm/pi/tools');
const {
  SystemMessage,
  HumanMessage,
} = require('../src/common/llm/pi/messages');
const z = require('zod');

const requests = [];
const server = createServer(async (req, res) => {
  try {
    let data = '';
    for await (const chunk of req) data += chunk;
    const body = JSON.parse(data);
    requests.push({ path: req.url, body });
    assert.equal(req.headers.authorization, 'Bearer fake-local-key');
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`);
    if (req.url === '/v1/responses') {
      const name = body.tools?.[0]?.name;
      const item = name
        ? {
            type: 'function_call',
            id: 'fc_smoke',
            call_id: 'call_smoke',
            name,
            arguments: JSON.stringify({ title: 'smoke', count: 1 }),
          }
        : {
            type: 'message',
            id: 'msg_smoke',
            role: 'assistant',
            content: [
              { type: 'output_text', text: 'hello smoke', annotations: [] },
            ],
          };
      send({ type: 'response.created', response: { id: 'resp_smoke' } });
      send({ type: 'response.output_item.added', output_index: 0, item });
      send({
        type: name
          ? 'response.function_call_arguments.delta'
          : 'response.output_text.delta',
        output_index: 0,
        delta: name ? item.arguments : 'hello smoke',
      });
      send({ type: 'response.output_item.done', output_index: 0, item });
      send({
        type: 'response.completed',
        response: { id: 'resp_smoke', status: 'completed', output: [item] },
      });
    } else {
      assert.equal(req.url, '/v1/chat/completions');
      const name = body.tools?.[0]?.function?.name;
      const chunk = (delta, finish_reason = null) =>
        send({
          id: 'smoke',
          object: 'chat.completion.chunk',
          created: 1,
          model: body.model,
          choices: [{ index: 0, delta, finish_reason }],
        });
      if (name && !body.messages.some((message) => message.role === 'tool')) {
        chunk({
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'call_smoke',
              type: 'function',
              function: {
                name,
                arguments: JSON.stringify(
                  name === 'structured_output'
                    ? { title: 'smoke', count: 1 }
                    : { value: 'smoke' },
                ),
              },
            },
          ],
        });
        chunk({}, 'tool_calls');
      } else {
        chunk({ role: 'assistant', content: 'hello smoke' });
        chunk({}, 'stop');
      }
    }
    res.end('data: [DONE]\n\n');
  } catch (error) {
    res.destroy(error);
  }
});

async function main() {
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const baseURL = `http://127.0.0.1:${server.address().port}/v1`;
  const model = (api) =>
    new PiChatModel({
      id: 'smoke',
      provider: 'openai',
      modelId: 'smoke-model',
      baseURL,
      apiKey: 'fake-local-key',
      params: JSON.stringify({ api }),
    });
  try {
    for (const api of ['completions', 'responses']) {
      const chat = model(api);
      const input = [
        new SystemMessage('Keep this system prompt'),
        new HumanMessage('hi'),
      ];
      assert.equal((await chat.invoke(input)).text, 'hello smoke');
      const request = requests.at(-1).body;
      assert.match(JSON.stringify(request), /Keep this system prompt/);
      let text = '';
      for await (const message of await chat.stream(input))
        text += message.text;
      assert.equal(text, 'hello smoke');
      const schema = z.object({ title: z.string(), count: z.number() });
      assert.deepEqual(await chat.withStructuredOutput(schema).invoke(input), {
        title: 'smoke',
        count: 1,
      });
      assert.equal(requests.at(-1).body.tools.length, 1);
    }
    let called = false;
    const echo = tool(
      ({ value }) => {
        called = true;
        return value;
      },
      {
        name: 'echo',
        description: 'echo',
        schema: z.object({ value: z.string() }),
      },
    );
    const agent = createAgent({
      model: model('completions'),
      tools: [echo],
      skillIds: ['smoke-no-skills'],
      systemPrompt: 'Agent system prompt',
    });
    const run = await agent.run({ messages: 'call echo' });
    const texts = [];
    const tools = [];
    const [, , output] = await Promise.all([
      (async () => {
        for await (const message of run.messages) {
          let text = '';
          for await (const delta of message.text) text += delta;
          texts.push(text);
        }
      })(),
      (async () => {
        for await (const call of run.toolCalls) {
          tools.push(call.name);
          await call.output;
        }
      })(),
      run.output,
    ]);
    assert.ok(called);
    assert.deepEqual(tools, ['echo']);
    assert.ok(texts.includes('hello smoke'));
    assert.equal(output.messages.at(-1).text, 'hello smoke');
    assert.match(JSON.stringify(requests.at(-1).body), /Agent system prompt/);
    console.log(
      'Pi runtime smoke passed: completions, responses, structured output, agent tools',
    );
  } finally {
    await new Promise((done) => server.close(done));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
