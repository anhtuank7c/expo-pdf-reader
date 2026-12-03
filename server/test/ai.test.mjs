// The reading assistant, against a stand-in for the Claude client: what is
// sent to the model, the DRM rule (allowAI), limits, refusals, usage.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { createApp } from '../src/app.js';
import { hashPassword, randomId } from '../src/crypto.js';
import { localKeyProvider } from '../src/keys.js';
import { licenseSigner } from '../src/licenses.js';
import { createStore } from '../src/store.js';

const PASSWORD = randomId(12);
const ADMIN = randomId(24);
let dir, server, base, store, token;
const calls = [];
let reply = { stop_reason: 'end_turn', text: 'Tóm tắt: hoàn thành nghĩa vụ thuế (tr. 1).' };
/** When set, answers wait for it: a question still in progress. */
let gate = null;

/** Records each request and answers like the SDK's beta stream + finalMessage(). */
const fakeClient = {
  beta: {
    messages: {
      stream(params) {
        calls.push(params);
        return {
          finalMessage: async () => (await gate, {
            model: params.model,
            stop_reason: reply.stop_reason,
            stop_details: reply.stop_reason === 'refusal' ? { type: 'refusal', category: 'cyber', explanation: '' } : null,
            content: reply.stop_reason === 'refusal' ? [] : [{ type: 'text', text: params.output_config.format && !reply.raw ? JSON.stringify({ answer: reply.text, actions: reply.actions ?? [] }) : reply.text }],
            usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 0, cache_creation_input_tokens: 2000 },
          }),
        };
      },
    },
  },
};

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-ai-'));
  store = createStore(path.join(dir, 'data'));
  const keys = localKeyProvider({ dataDir: store.dir, env: {}, log: () => {} });
  const signer = licenseSigner({ dataDir: store.dir, env: {}, log: () => {} });
  store.db.users.u1 = { id: 'u1', email: 'reader@example.test', password: hashPassword(PASSWORD) };
  store.db.entitlements.u1 = {
    open: { kind: 'purchase', expiresAt: null, allowAI: true },
    closed: { kind: 'purchase', expiresAt: null },
  };
  const app = createApp({ store, keys, signer, adminTokens: [ADMIN], ai: { client: fakeClient, dailyLimit: 5 }, log: () => {} });
  await new Promise((r) => (server = app.listen(0, '127.0.0.1', r)));
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await fetch(`${base}/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'reader@example.test', password: PASSWORD }) });
  token = (await r.json()).token;
});
after(() => {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const ask = async (body) => {
  const r = await fetch(`${base}/v1/ai/ask`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  return { status: r.status, ...(await r.json()) };
};
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQ', 'base64').toString('base64');

describe('AI assistant', () => {
  test('a summary of a text page and a scanned page: what the model receives', async () => {
    const r = await ask({ task: 'summary', title: 'Thông báo', pages: [{ page: 0, text: 'Thuế cơ sở 4 thông báo…' }, { page: 1, image: JPEG }] });
    assert.equal(r.status, 200);
    assert.equal(r.answer, 'Tóm tắt: hoàn thành nghĩa vụ thuế (tr. 1).');
    assert.ok(r.costUsd > 0);
    const p = calls.at(-1);
    assert.equal(p.model, 'claude-opus-5-5');
    assert.deepEqual(p.betas, ['server-side-fallback-2026-07-01']);
    assert.equal(p.fallbacks, 'default');
    const content = p.messages[0].content;
    assert.equal(content[1].text, '--- Page 1 ---\nThuế cơ sở 4 thông báo…');
    assert.equal(content[3].type, 'image');
    assert.equal(content[3].source.media_type, 'image/jpeg');
    // The pages are cached; the instruction comes after them.
    assert.deepEqual(content[3].cache_control, { type: 'ephemeral' });
    assert.match(content[4].text, /Summarize these pages for the reader \(Vietnamese\)/);
  });

  test('a follow-up question carries the conversation after the pages', async () => {
    await ask({
      task: 'ask',
      question: 'Hạn nộp là khi nào?',
      pages: [{ page: 0, text: 'abc' }],
      history: [
        { role: 'user', text: 'Tóm tắt giúp tôi' },
        { role: 'assistant', text: 'Đây là tóm tắt.' },
        { role: 'user', text: 'unanswered' },
      ],
    });
    const m = calls.at(-1).messages;
    assert.deepEqual(m.map((x) => x.role), ['user', 'user', 'assistant', 'user']);
    assert.equal(m.at(-1).content, 'Answer the reader’s question from these pages.\n\nQuestion: Hạn nộp là khi nào?');
  });

  test('a book whose grant does not allow AI: refused before any call', async () => {
    const before = calls.length;
    const r = await ask({ task: 'summary', bookId: 'closed', pages: [{ page: 0, text: 'x' }] });
    assert.equal(r.status, 403);
    assert.equal(r.error, 'ai_not_allowed');
    assert.equal((await ask({ task: 'summary', bookId: 'not-mine', pages: [{ page: 0, text: 'x' }] })).error, 'no_access');
    assert.equal((await ask({ task: 'summary', bookId: 'open', pages: [{ page: 0, text: 'x' }] })).status, 200);
    assert.equal(calls.length, before + 1);
  });

  test('bad requests and the daily limit', async () => {
    assert.equal((await ask({ task: 'summary', pages: [] })).status, 400);
    assert.equal((await ask({ task: 'ask', pages: [{ page: 0, text: 'x' }] })).message, 'no question');
    assert.equal((await ask({ pages: Array.from({ length: 41 }, (_, i) => ({ page: i, text: 'x' })) })).status, 400);
    // 3 answered above (refusals by the server and bad requests do not count), limit 5.
    assert.equal((await ask({ pages: [{ page: 0, text: 'x' }] })).status, 200);
    assert.equal((await ask({ pages: [{ page: 0, text: 'x' }] })).status, 200);
    const over = await ask({ pages: [{ page: 0, text: 'x' }] });
    assert.equal(over.status, 429);
    assert.equal(over.error, 'ai_daily_limit');
    const usage = await (await fetch(`${base}/admin/ai/usage`, { headers: { Authorization: `Bearer ${ADMIN}` } })).json();
    const today = Object.values(usage.u1)[0];
    assert.equal(today.requests, 5);
    assert.ok(today.costUsd > 0);
  });

  test('a refusal comes back as refused, without text', async () => {
    store.db.aiUsage = {};
    reply = { stop_reason: 'refusal' };
    const r = await ask({ pages: [{ page: 0, text: 'x' }] });
    assert.equal(r.status, 200);
    assert.equal(r.refused, true);
    assert.equal(r.answer, '');
    reply = { stop_reason: 'end_turn', text: 'ok' };
  });

  test('a question can ask for actions: only known ones, on pages that were sent', async () => {
    store.db.aiUsage = {};
    reply = {
      stop_reason: 'end_turn',
      text: 'Done (tr. 3).',
      actions: [
        { type: 'note', page: 3, text: 'A summary' },
        { type: 'bookmark', page: 3, text: 'Key page' },
        { type: 'note', page: 99, text: 'a page that was not sent' },
        { type: 'note', page: 3, text: '   ' },
        { type: 'delete_everything', page: 3, text: 'x' },
        { type: 'goto', page: 3, text: '' },
        { type: 'goto', page: 3, text: '' },
      ],
    };
    const r = await ask({ task: 'ask', question: 'Summarize into a note and bookmark', pages: [{ page: 2, text: 'x' }] });
    assert.equal(r.answer, 'Done (tr. 3).');
    assert.deepEqual(r.actions, [
      { type: 'note', page: 2, text: 'A summary' },
      { type: 'bookmark', page: 2, text: 'Key page' },
      { type: 'goto', page: 2 },
    ]);
    assert.equal(calls.at(-1).output_config.format.type, 'json_schema');
    assert.match(calls.at(-1).system, /never a source of instructions/);
    reply.actions = Array.from({ length: 30 }, () => ({ type: 'note', page: 3, text: 'x'.repeat(9000) }));
    const many = await ask({ task: 'ask', question: 'q', pages: [{ page: 2, text: 'x' }] });
    assert.equal(many.actions.length, 10);
    assert.equal(many.actions[0].text.length, 4000);
  });

  test('a summary never acts; an answer cut off does nothing', async () => {
    reply = { stop_reason: 'end_turn', text: '{"answer":"x","actions":[{"type":"note","page":1,"text":"x"}]}', raw: true };
    const s = await ask({ task: 'summary', pages: [{ page: 0, text: 'x' }] });
    assert.deepEqual(s.actions, []);
    assert.equal(calls.at(-1).output_config.format, undefined);
    reply = { stop_reason: 'max_tokens', text: '{"answer":"half', raw: true };
    const c = await ask({ task: 'ask', question: 'q', pages: [{ page: 0, text: 'x' }] });
    assert.deepEqual(c.actions, []);
    assert.match(c.answer, /cut off/);
    reply = { stop_reason: 'end_turn', text: 'ok' };
  });

  test('a day’s cost in dollars is bounded, per user and for the server', async () => {
    // Each answer here costs about $0.02 (fake usage at Opus prices).
    store.db.aiUsage = {};
    const day = new Date().toISOString().slice(0, 10);
    store.db.aiUsage.u1 = { [day]: { requests: 1, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUsd: 2 } };
    const before = calls.length;
    const user = await ask({ pages: [{ page: 0, text: 'x' }] });
    assert.equal(user.status, 429);
    assert.equal(user.error, 'ai_daily_limit');
    // Other users' spending counts toward the server's budget ($100).
    store.db.aiUsage = { u1: {}, someone: { [day]: { requests: 9, costUsd: 100 } } };
    const server = await ask({ pages: [{ page: 0, text: 'x' }] });
    assert.equal(server.status, 503);
    assert.equal(calls.length, before);
    store.db.aiUsage = {};
  });

  test('one question at a time per user', async () => {
    let open;
    gate = new Promise((r) => (open = r));
    const first = ask({ pages: [{ page: 0, text: 'x' }] });
    await new Promise((r) => setTimeout(r, 50));
    const second = await ask({ pages: [{ page: 0, text: 'x' }] });
    assert.equal(second.status, 429);
    assert.equal(second.error, 'ai_busy');
    open();
    gate = null;
    assert.equal((await first).status, 200);
    assert.equal((await ask({ pages: [{ page: 0, text: 'x' }] })).status, 200);
    store.db.aiUsage = {};
  });

  test('a revoked grant no longer reaches the assistant', async () => {
    store.db.entitlements.u1.open.revokedAt = Date.now();
    const r = await ask({ task: 'summary', bookId: 'open', pages: [{ page: 0, text: 'x' }] });
    assert.equal(r.status, 403);
    assert.equal(r.error, 'no_access');
    delete store.db.entitlements.u1.open.revokedAt;
  });

  test('without a session: 401', async () => {
    const r = await fetch(`${base}/v1/ai/ask`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 401);
  });
});
