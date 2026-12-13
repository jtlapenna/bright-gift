import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../src/pages/api/generate.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source.replace('import.meta.env.DEV', 'false'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
});

function choice(content, finish_reason = 'stop') {
  return { finish_reason, message: { content } };
}

function ideasReply(...ideas) {
  return choice(JSON.stringify({ ideas }));
}

async function generate(replies, styles = []) {
  const requests = [];
  class FakeOpenAI {
    chat = { completions: { create: async (request) => {
      const reply = replies[requests.length];
      requests.push(request);
      if (reply instanceof Error) throw reply;
      return { choices: reply ? [reply] : [] };
    } } };
  }
  const exports = {};
  vm.runInNewContext(outputText, {
    exports,
    require(id) {
      if (id === 'openai') return FakeOpenAI;
      if (id === '../../utils/promptBuilder.js') return { buildPrompt: () => 'fixture' };
      throw new Error(`Unexpected import: ${id}`);
    },
    Response,
    console,
    process: { env: {} },
  });
  const response = await exports.POST({
    request: new Request('https://bright-gift.com/api/generate/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ recipient: 'friend', interests: 'stationery', budget: 25, styles }),
    }),
    locals: { runtime: { env: { OPENAI_API_KEY: 'fixture' } } },
  });
  return { status: response.status, body: await response.json(), requests };
}

test('a matched brand uses the tagged Amazon fallback while the partner is unavailable', async () => {
  const { status, body: { ideas }, requests } = await generate([
    ideasReply({ title: 'Be Rooted Planner', description: 'A daily planner.', tag: 'Stationery' }),
  ], ['black-owned']);
  assert.equal(status, 200);
  assert.equal(requests[0].response_format.type, 'json_schema');
  assert.equal(requests[0].response_format.json_schema.strict, true);
  assert.equal(ideas.length, 1);
  assert.equal(ideas[0].affiliateType, 'amazon');
  const url = new URL(ideas[0].link);
  assert.equal(url.hostname, 'www.amazon.com');
  assert.equal(url.searchParams.get('tag'), 'bright-gift-20');
});

const gardenBook = { title: 'A Gardening Novel', description: 'A book about gardens & friendship.', tag: 'Book' };

test('unparseable text and empty results advance to a usable Bookshop result', async () => {
  const { status, body, requests } = await generate([
    choice('1. A Gardening Novel'),
    ideasReply(),
    ideasReply(gardenBook),
  ]);
  assert.equal(status, 200);
  assert.equal(requests.length, 3);
  assert.equal(body.ideas[0].affiliateType, 'bookshop');
  assert.equal(body.ideas[0].description, gardenBook.description);
});

test('a truncated completion or unsupported response format advances to another model', async () => {
  const unsupported = Object.assign(new Error('Unsupported format'), { param: 'response_format' });
  const { status, body, requests } = await generate([
    unsupported,
    choice(JSON.stringify({ ideas: [gardenBook] }), 'length'),
    ideasReply({ ...gardenBook, title: '  ' }, gardenBook),
  ]);
  assert.equal(status, 200);
  assert.equal(requests.length, 3);
  assert.equal(body.ideas.length, 1);
  assert.equal(body.ideas[0].title, gardenBook.title);
});

test('exhausted fallback models return a retryable error instead of a shopping card', async () => {
  const { status, body, requests } = await generate([
    choice('Unparseable'),
    ideasReply(),
    ideasReply({ title: 'Test', description: ' ', tag: 'Book' }),
  ], ['black-owned']);
  assert.equal(status, 502);
  assert.match(body.error, /try again/i);
  assert.equal(body.ideas, undefined);
  assert.equal(requests.length, 4);
});

test('a refusal returns a request error without querying another model', async () => {
  const { status, body, requests } = await generate([
    { finish_reason: 'stop', message: { content: null, refusal: 'Request declined.' } },
    ideasReply(gardenBook),
  ]);
  assert.equal(status, 422);
  assert.match(body.error, /differently/i);
  assert.equal(body.ideas, undefined);
  assert.equal(requests.length, 1);
});
