import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { addBook, readRegistry } from '../src/library.js';
import { startServer } from '../src/server.js';
import { renderWav, synthesizeToFile } from '../src/synthesize.js';

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

async function synthesizeMarked(text, destination, mark) {
  const wav = Buffer.from(renderWav(text));
  wav.writeUInt32LE(mark >>> 0, 44);
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, wav);
  return wav.length;
}

async function wavFiles(dir) {
  const found = [];
  async function walk(current) {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else found.push(full);
    }
  }
  await walk(path.join(dir, 'audio'));
  return found;
}

async function withServer(fn, synthesizer) {
  const dir = await mkdtemp(path.join(tmpdir(), 'audiobook-segment-'));
  const server = await startServer({ libraryDir: dir, synthesizer });
  try {
    await fn({ base: server.url, dir });
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
}

async function postJson(base, pathname, payload) {
  const response = await fetch(`${base}${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  });
  const body = await response.json();
  return { response, body };
}

function segmentFile(dir, segment) {
  return path.join(dir, segment.audio.relativePath);
}

describe('segment edit and voice hash', { concurrency: false, timeout: 30000 }, () => {
  test('editing the middle segment resynthesizes only that id and rejects text over 500', async () => {
    let calls = 0;
    let watch = null;
    await withServer(async ({ base, dir }) => {
      const created = await addBook(dir, {
        title: 'Segments',
        source: { kind: 'web', label: 'segments.html' },
        chapters: [{ title: 'Chapter', text: '左段。\n\n中段。\n\n右段。' }],
      });
      const chapter = created.chapters[0];
      assert.equal(chapter.segments.length, 3);
      const ids = chapter.segments.map((segment) => segment.id);

      const generated = await postJson(base, `/api/books/${created.id}/chapters/${chapter.id}/generate`, {});
      assert.equal(generated.response.status, 200);
      assert.equal(calls, 3);

      const before = await readRegistry(dir);
      const segments = before.books[0].chapters[0].segments;
      assert.deepEqual(segments.map((segment) => segment.id), ids);
      const hashes = [];
      for (const segment of segments) {
        assert.equal(segment.audio.status, 'ready');
        hashes.push(sha256(await readFile(segmentFile(dir, segment))));
      }

      watch = { file: segmentFile(dir, segments[1]), hash: hashes[1] };
      const edited = await postJson(
        base,
        `/api/books/${created.id}/chapters/${chapter.id}/segments/${ids[1]}`,
        { text: '改后的中段。' },
      );
      assert.equal(edited.response.status, 200);
      assert.equal(calls, 4);
      assert.equal(watch, null);
      assert.equal(edited.body.book.chapters[0].segments[1].id, ids[1]);
      assert.equal(edited.body.book.chapters[0].segments[1].fullText, '改后的中段。');

      const after = await readRegistry(dir);
      const next = after.books[0].chapters[0].segments;
      assert.equal(next.length, 3);
      assert.deepEqual(next.map((segment) => segment.id), ids);
      assert.equal(next[1].text, '改后的中段。');
      assert.equal(next[1].audio.status, 'ready');
      assert.ok(next[1].audio.bytes > 0);
      assert.equal(next[0].audio.status, 'ready');
      assert.equal(next[2].audio.status, 'ready');
      assert.equal(next[0].audio.bytes, segments[0].audio.bytes);
      assert.equal(next[2].audio.bytes, segments[2].audio.bytes);
      assert.equal(sha256(await readFile(segmentFile(dir, next[0]))), hashes[0]);
      assert.notEqual(sha256(await readFile(segmentFile(dir, next[1]))), hashes[1]);
      assert.equal(sha256(await readFile(segmentFile(dir, next[2]))), hashes[2]);
      assert.equal((await wavFiles(dir)).length, 3);

      const tooLong = await postJson(
        base,
        `/api/books/${created.id}/chapters/${chapter.id}/segments/${ids[1]}`,
        { text: '字'.repeat(501) },
      );
      assert.equal(tooLong.response.status, 400);
      assert.match(tooLong.body.error, /500/);
      assert.equal(calls, 4);
      const unchanged = await readRegistry(dir);
      assert.equal(unchanged.books[0].chapters[0].segments.length, 3);
      assert.equal(unchanged.books[0].chapters[0].segments[1].text, '改后的中段。');
      assert.deepEqual(unchanged.books[0].chapters[0].segments.map((segment) => segment.id), ids);

      const blank = await postJson(
        base,
        `/api/books/${created.id}/chapters/${chapter.id}/segments/${ids[1]}`,
        { text: '   ' },
      );
      assert.equal(blank.response.status, 400);
      assert.equal(calls, 4);

      const unsplit = `${'甲'.repeat(200)}。${'乙'.repeat(200)}`;
      const kept = await postJson(
        base,
        `/api/books/${created.id}/chapters/${chapter.id}/segments/${ids[1]}`,
        { text: unsplit },
      );
      assert.equal(kept.response.status, 200);
      assert.equal(calls, 5);
      const merged = await readRegistry(dir);
      assert.equal(merged.books[0].chapters[0].segments.length, 3);
      assert.equal(merged.books[0].chapters[0].segments[1].text, unsplit);
      assert.deepEqual(merged.books[0].chapters[0].segments.map((segment) => segment.id), ids);
      assert.equal(sha256(await readFile(segmentFile(dir, merged.books[0].chapters[0].segments[0]))), hashes[0]);
      assert.equal(sha256(await readFile(segmentFile(dir, merged.books[0].chapters[0].segments[2]))), hashes[2]);
    }, async (text, destination) => {
      calls += 1;
      const written = await synthesizeMarked(text, destination, calls);
      if (watch) {
        const still = await readFile(watch.file);
        assert.equal(sha256(still), watch.hash);
        assert.notEqual(path.resolve(destination), path.resolve(watch.file));
        watch = null;
      }
      return written;
    });
  });

  test('deleting the voice keeps wav files and marks them stale until purge', async () => {
    let calls = 0;
    await withServer(async ({ base, dir }) => {
      const created = await addBook(dir, {
        title: 'Voice keep',
        source: { kind: 'web', label: 'voice.html' },
        chapters: [{ title: 'Chapter', text: '第一段。\n\n第二段。' }],
      });
      const wav = renderWav('keep-voice');
      const uploaded = await postJson(base, '/api/voice', {
        filename: 'lydia.wav',
        wavBase64: wav.toString('base64'),
      });
      assert.equal(uploaded.response.status, 200);
      assert.equal(calls, 0);
      const chapter = created.chapters[0];
      const generated = await postJson(base, `/api/books/${created.id}/chapters/${chapter.id}/generate`, {});
      assert.equal(generated.response.status, 200);
      assert.equal(calls, 2);

      const before = await readRegistry(dir);
      const segments = before.books[0].chapters[0].segments;
      const hashes = [];
      for (const segment of segments) {
        assert.equal(segment.audio.voiceSha256, sha256(wav));
        hashes.push(sha256(await readFile(segmentFile(dir, segment))));
      }
      const fileCount = (await wavFiles(dir)).length;
      assert.equal(fileCount, 2);

      const removed = await fetch(`${base}/api/voice`, { method: 'DELETE' });
      assert.equal(removed.status, 200);
      assert.equal(calls, 2);
      assert.equal((await wavFiles(dir)).length, fileCount);
      await assert.rejects(readFile(path.join(dir, 'voice-ref.wav')), { code: 'ENOENT' });
      const tts = JSON.parse(await readFile(path.join(dir, 'tts.json'), 'utf8'));
      assert.equal(tts.voiceSha256, undefined);
      for (let index = 0; index < segments.length; index += 1) {
        assert.equal(sha256(await readFile(segmentFile(dir, segments[index]))), hashes[index]);
      }

      const listed = await fetch(`${base}/api/library`);
      const library = await listed.json();
      for (const segment of library.books[0].chapters[0].segments) {
        assert.equal(segment.audio.status, 'ready');
        assert.equal(segment.audio.voiceStale, true);
      }
      assert.equal(library.voiceConfigured, false);

      const purged = await postJson(base, '/api/voice/purge', {});
      assert.equal(purged.response.status, 200);
      assert.deepEqual(purged.body, { purged: true });
      assert.equal(calls, 2);
      assert.equal((await wavFiles(dir)).length, 0);
      const after = await fetch(`${base}/api/library`).then((response) => response.json());
      for (const segment of after.books[0].chapters[0].segments) {
        assert.equal(segment.audio.status, 'pending');
        assert.equal(segment.audio.voiceStale, undefined);
      }
    }, async (text, destination) => {
      calls += 1;
      return synthesizeToFile(text, destination);
    });
  });

  test('reuploading the same voice does nothing and a new voice resynthesizes only mismatched segments', async () => {
    let calls = 0;
    let watch = null;
    await withServer(async ({ base, dir }) => {
      const created = await addBook(dir, {
        title: 'Voice hash',
        source: { kind: 'web', label: 'hash.html' },
        chapters: [{ title: 'Chapter', text: '甲段文字。\n\n乙段文字。' }],
      });
      const chapter = created.chapters[0];
      const wavA = renderWav('a'.repeat(40));
      const wavB = renderWav('b'.repeat(160));
      const hashA = sha256(wavA);
      const hashB = sha256(wavB);
      assert.notEqual(hashA, hashB);

      await postJson(base, '/api/voice', { filename: 'a.wav', wavBase64: wavA.toString('base64') });
      assert.equal(calls, 0);
      const ttsA = JSON.parse(await readFile(path.join(dir, 'tts.json'), 'utf8'));
      assert.equal(ttsA.voiceSha256, hashA);

      const generated = await postJson(base, `/api/books/${created.id}/chapters/${chapter.id}/generate`, {});
      assert.equal(generated.response.status, 200);
      assert.equal(calls, 2);
      const ready = await readRegistry(dir);
      const segments = ready.books[0].chapters[0].segments;
      assert.equal(segments[0].audio.voiceSha256, hashA);
      assert.equal(segments[1].audio.voiceSha256, hashA);
      const ids = segments.map((segment) => segment.id);
      const hashes = [];
      for (const segment of segments) hashes.push(sha256(await readFile(segmentFile(dir, segment))));

      await postJson(base, '/api/voice', { filename: 'a.wav', wavBase64: wavA.toString('base64') });
      assert.equal(calls, 2);
      const again = await postJson(base, `/api/books/${created.id}/chapters/${chapter.id}/generate`, {});
      assert.equal(again.response.status, 200);
      assert.equal(again.body.pending, 0);
      assert.equal(calls, 2);
      assert.equal(sha256(await readFile(segmentFile(dir, segments[0]))), hashes[0]);
      assert.equal(sha256(await readFile(segmentFile(dir, segments[1]))), hashes[1]);

      const live = await readRegistry(dir);
      live.books[0].chapters[0].segments[0].audio.voiceSha256 = hashB;
      await writeFile(path.join(dir, 'library.json'), `${JSON.stringify(live, null, 2)}\n`);
      const seen = await readRegistry(dir);
      assert.equal(seen.books[0].chapters[0].segments[0].audio.voiceSha256, hashB);

      watch = { file: segmentFile(dir, segments[1]), hash: hashes[1] };
      const changed = await postJson(base, '/api/voice', {
        filename: 'b.wav',
        wavBase64: wavB.toString('base64'),
      });
      assert.equal(changed.response.status, 200);
      assert.equal(calls, 3);
      assert.equal(watch, null);
      const ttsB = JSON.parse(await readFile(path.join(dir, 'tts.json'), 'utf8'));
      assert.equal(ttsB.voiceSha256, hashB);

      const mixed = await readRegistry(dir);
      const next = mixed.books[0].chapters[0].segments;
      assert.deepEqual(next.map((segment) => segment.id), ids);
      assert.equal(next[0].audio.status, 'ready');
      assert.equal(next[1].audio.status, 'ready');
      assert.equal(next[0].audio.voiceSha256, hashB);
      assert.equal(next[1].audio.voiceSha256, hashB);
      assert.equal(sha256(await readFile(segmentFile(dir, next[0]))), hashes[0]);
      assert.notEqual(sha256(await readFile(segmentFile(dir, next[1]))), hashes[1]);
      assert.equal(next[1].audio.voiceStale, undefined);

      const listed = await fetch(`${base}/api/library`).then((response) => response.json());
      assert.equal(listed.books[0].chapters[0].segments[0].audio.voiceStale, undefined);
      assert.equal(listed.books[0].chapters[0].segments[0].audio.status, 'ready');
      assert.equal(listed.books[0].chapters[0].segments[1].audio.status, 'ready');

      const idle = await postJson(base, `/api/books/${created.id}/chapters/${chapter.id}/generate`, {});
      assert.equal(idle.response.status, 200);
      assert.equal(idle.body.pending, 0);
      assert.equal(calls, 3);
    }, async (text, destination) => {
      calls += 1;
      const written = await synthesizeMarked(text, destination, calls);
      if (watch) {
        assert.equal(sha256(await readFile(watch.file)), watch.hash);
        assert.notEqual(path.resolve(destination), path.resolve(watch.file));
        watch = null;
      }
      return written;
    });
  });
});
