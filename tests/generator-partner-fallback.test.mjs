import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../src/pages/api/generate.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source.replace('import.meta.env.DEV', 'false'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
});

async function generate(content, styles = []) {
  class FakeOpenAI {
    chat = { completions: { create: async () => ({ choices: [{ message: { content } }] }) } };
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
  assert.equal(response.status, 200);
  return (await response.json()).ideas;
}

test('a matched brand uses the tagged Amazon fallback while the partner is unavailable', async () => {
  const ideas = await generate('**1. Be Rooted Planner** A daily planner. _Tag: Stationery_', ['black-owned']);
  assert.equal(ideas.length, 1);
  assert.equal(ideas[0].affiliateType, 'amazon');
  const url = new URL(ideas[0].link);
  assert.equal(url.hostname, 'www.amazon.com');
  assert.equal(url.searchParams.get('tag'), 'bright-gift-20');
});

test('Bookshop remains available and an unparseable response never emits a dead partner URL', async () => {
  const books = await generate('**1. A Gardening Novel** A gift for readers. _Tag: Book_');
  assert.equal(books[0].affiliateType, 'bookshop');
  const empty = await generate('Unparseable', ['black-owned']);
  assert.equal(empty[0].link, '#');
});
