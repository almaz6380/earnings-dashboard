import test from 'node:test';
import assert from 'node:assert/strict';

const { stosseSammelnAn } = await import('../anstoss.js');

test('Anstoß: ohne Token nichts, mit Token workflow_dispatch auf main, Fehler mit Anleitung', async () => {
  const alt = { t: process.env.SAMMELN_TOKEN, r: process.env.SAMMELN_REPO };
  try {
    delete process.env.SAMMELN_TOKEN;
    let gerufen = 0;
    assert.deepEqual(await stosseSammelnAn({ fetchFn: async () => { gerufen++; } }), { status: 'nicht_eingerichtet' });
    assert.equal(gerufen, 0);

    process.env.SAMMELN_TOKEN = 'github_pat_test';
    process.env.SAMMELN_REPO = 'eigner/repo';
    const anfragen = [];
    const r = await stosseSammelnAn({ fetchFn: async (url, init) => { anfragen.push({ url, init }); return new Response(null, { status: 204 }); } });
    assert.equal(r.status, 'angestossen');
    assert.equal(anfragen[0].url, 'https://api.github.com/repos/eigner/repo/actions/workflows/sammeln.yml/dispatches');
    assert.equal(anfragen[0].init.headers.authorization, 'Bearer github_pat_test');
    assert.ok(anfragen[0].init.headers['user-agent'], 'GitHub lehnt Anfragen ohne User-Agent ab');
    assert.deepEqual(JSON.parse(anfragen[0].init.body), { ref: 'main' });

    const f = await stosseSammelnAn({ fetchFn: async () => new Response('{}', { status: 403 }) });
    assert.equal(f.status, 'fehler');
    assert.match(f.meldung, /Actions: Read and write/);
    const n = await stosseSammelnAn({ fetchFn: async () => { throw new Error('offline'); } });
    assert.equal(n.status, 'fehler');
  } finally {
    if (alt.t === undefined) delete process.env.SAMMELN_TOKEN; else process.env.SAMMELN_TOKEN = alt.t;
    if (alt.r === undefined) delete process.env.SAMMELN_REPO; else process.env.SAMMELN_REPO = alt.r;
  }
});

test('Anstoß: höchstens einer in fünf Minuten, ein gescheiterter gibt die Sperre frei', async () => {
  const alt = { url: process.env.KV_REST_API_URL, tok: process.env.KV_REST_API_TOKEN, t: process.env.SAMMELN_TOKEN, r: process.env.SAMMELN_REPO };
  process.env.KV_REST_API_URL = 'https://redis.example';
  process.env.KV_REST_API_TOKEN = 'geheim';
  process.env.SAMMELN_TOKEN = 'github_pat_test';
  process.env.SAMMELN_REPO = 'eigner/repo';
  const daten = new Map();
  const fetchAlt = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const [cmd, ...args] = JSON.parse(init.body);
    let result = null;
    if (cmd === 'SET') { if (args.includes('NX') && daten.has(args[0])) result = null; else { daten.set(args[0], args[1]); result = 'OK'; } }
    else if (cmd === 'DEL') { daten.delete(args[0]); result = 1; }
    return new Response(JSON.stringify({ result }), { status: 200 });
  };
  try {
    const nein = async () => new Response('{}', { status: 401 });
    const ja = async () => new Response(null, { status: 204 });
    assert.equal((await stosseSammelnAn({ fetchFn: nein })).status, 'fehler');
    assert.equal((await stosseSammelnAn({ fetchFn: ja })).status, 'angestossen', 'nach einem Fehler sofort wieder');
    assert.equal((await stosseSammelnAn({ fetchFn: ja })).status, 'gerade_erst');
  } finally {
    globalThis.fetch = fetchAlt;
    for (const [k, v] of [['KV_REST_API_URL', alt.url], ['KV_REST_API_TOKEN', alt.tok], ['SAMMELN_TOKEN', alt.t], ['SAMMELN_REPO', alt.r]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});
