import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { writeWorkspaceBytes } from '../lib/binary-fs.js';

async function localFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-image-bytes-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = { displayPath: join(root, 'art.png') };
  const ctx = {
    fs: {
      fileUrl: target => pathToFileURL(target.displayPath).href,
      processPath: target => target.displayPath,
      async stat(target) {
        try {
          const s = await stat(target.displayPath);
          return { type: s.isFile() ? 'file' : 'directory', version: `${s.ino}:${s.size}:${s.mtimeNs ?? s.mtimeMs}` };
        } catch (e) { if (e.code === 'ENOENT') return undefined; throw e; }
      }
    },
    get: () => undefined
  };
  return { root, target, ctx, exec: { signal: new AbortController().signal } };
}

test('local fallback publishes exact bytes and serializes create-only writes', async t => {
  const { root, target, ctx, exec } = await localFixture(t);
  const first = Buffer.from([0, 255, 10, 0, 128]);
  const results = await Promise.allSettled([
    writeWorkspaceBytes(ctx, exec, target, first, { kind: 'createIfAbsent' }),
    writeWorkspaceBytes(ctx, exec, target, Buffer.from('other'), { kind: 'createIfAbsent' })
  ]);
  assert.equal(results[0].status, 'fulfilled');
  assert.equal(results[0].value.operation, 'create');
  assert.equal(results[1].reason.code, 'FS_NOT_OBSERVED');
  assert.deepEqual(await readFile(target.displayPath), first);
  assert.deepEqual(await readdir(root), ['art.png']);
  assert.equal((await stat(target.displayPath)).mode & 0o777, 0o600);
});

test('local fallback preserves observed-version guards and replacement mode', async t => {
  const { target, ctx, exec } = await localFixture(t);
  await writeFile(target.displayPath, 'old', { mode: 0o640 });
  await assert.rejects(writeWorkspaceBytes(ctx, exec, target, Buffer.from('new'), { kind: 'replaceIfVersion', version: 'stale' }), { code: 'FS_STALE_VERSION' });
  assert.equal(await readFile(target.displayPath, 'utf8'), 'old');
  const { version } = await ctx.fs.stat(target);
  const result = await writeWorkspaceBytes(ctx, exec, target, Buffer.from('new'), { kind: 'replaceIfVersion', version });
  assert.equal(result.operation, 'update');
  assert.equal(await readFile(target.displayPath, 'utf8'), 'new');
  assert.equal((await stat(target.displayPath)).mode & 0o777, 0o640);
});

test('local fallback refuses read-only, unavailable policy, escaped targets and cancellation', async t => {
  const { target, ctx, exec, root } = await localFixture(t);
  ctx.fs.sandboxMode = 'workspace-write';
  await assert.rejects(writeWorkspaceBytes(ctx, exec, target, Buffer.from('x')), /policy is unavailable/);
  ctx.get = () => ({ resolve: () => ({ mode: 'read-only', workspaceRoot: root }) });
  await assert.rejects(writeWorkspaceBytes(ctx, exec, target, Buffer.from('x')), { code: 'FS_SANDBOX_DENIED' });
  ctx.get = () => ({ resolve: () => ({ mode: 'workspace-write', workspaceRoot: root }) });
  ctx.fs.resolve = async path => ({ displayPath: path === root ? root : '/outside/art.png' });
  ctx.fs.contains = (parent, child) => child.displayPath.startsWith(`${parent.displayPath}/`);
  await assert.rejects(writeWorkspaceBytes(ctx, exec, target, Buffer.from('x')), { code: 'FS_SANDBOX_DENIED' });
  ctx.get = () => ({ resolve: () => ({ mode: 'danger-full-access' }) });
  await assert.rejects(writeWorkspaceBytes(ctx, { signal: AbortSignal.abort(new Error('cancelled')) }, target, Buffer.from('x')), /cancelled/);
  assert.equal(await ctx.fs.stat(target), undefined);
});
