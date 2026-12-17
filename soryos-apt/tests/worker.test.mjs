import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../worker/index.mjs';

const env = {
  METADATA_BASE_URL: 'https://pages.example.test/soryos-apt-pages',
  ASSET_MAP_URL: 'https://pages.example.test/soryos-apt-pages/asset-map.json',
  UPSTREAM_APT_BASE_URL: 'https://lordos.org/apt/',
};

test('routes both Qwen payloads to their existing LordOS pool URLs', async () => {
  for (const name of ['lordos-llm-qwen3-1.7b', 'lordos-llm-qwen3-4b']) {
    const response = await handleRequest(new Request(`https://apt.example/pool/main/l/${name}/${name}_2026.11.23_all.deb`), env);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), `https://lordos.org/apt/pool/main/l/${name}/${name}_2026.11.23_all.deb`);
  }
});

test('routes other package payloads to their mapped GitHub Release asset', async () => {
  let requestedMap = false;
  const response = await handleRequest(new Request('https://apt.example/pool/main/l/librice0/librice0_1.0_amd64.deb'), env, async (url) => {
    requestedMap = String(url) === env.ASSET_MAP_URL;
    return Response.json({ assets: { 'pool/main/l/librice0/librice0_1.0_amd64.deb': 'https://github.com/SoryOS-org/soryos-apt/releases/download/mirror-1/librice0_1.0_amd64.deb' } });
  });
  assert.equal(requestedMap, true);
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), 'https://github.com/SoryOS-org/soryos-apt/releases/download/mirror-1/librice0_1.0_amd64.deb');
});

test('serves APT metadata through Pages and rejects traversal and unknown files', async () => {
  let target = '';
  const response = await handleRequest(new Request('https://apt.example/dists/stable/InRelease'), env, async (url) => {
    target = String(url);
    return new Response('signed metadata', { headers: { 'content-type': 'text/plain' } });
  });
  assert.equal(target, 'https://pages.example.test/soryos-apt-pages/dists/stable/InRelease');
  assert.equal(await response.text(), 'signed metadata');
  assert.equal((await handleRequest(new Request('https://apt.example/pool/main/%2f..%2fprivate.deb'), env)).status, 400);
  assert.equal((await handleRequest(new Request('https://apt.example/unexpected'), env)).status, 404);
});

test('rejects methods other than GET and HEAD', async () => {
  assert.equal((await handleRequest(new Request('https://apt.example/dists/stable/InRelease', { method: 'POST' }), env)).status, 405);
});
