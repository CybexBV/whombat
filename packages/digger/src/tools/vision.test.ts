import { execFileSync } from 'node:child_process';
import { closeSync, constants, openSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decodePng, encodePng } from '../attachments/image';
import { prepareHistory } from '../claude/request';
import { FakeModelTransport } from '../model/fake';
import { createTurnAsker } from './asks';
import { parseToolPolicy } from './policy';
import { executeToolCall, ToolRegistry } from './registry';
import type { ToolContext } from './types';
import {
  createBrowserScreenshotResult,
  createVisionTool,
  isMultimodalToolResult,
  toolResultModelContent,
  VISION_TOOL_NAME,
  VisionRepeatTracker,
} from './vision';
import { noopWriteRecorder } from './writes';

let root = '';
let work = '';
let hermesHome = '';
let outsideDir = '';
/** A named pipe a test made: opened for writing afterwards so a read stuck on it can't outlive the test. */
let pipeToRelease: string | null = null;

function makeRgbaPng(
  width: number,
  height: number,
  pixel: (x: number, y: number) => [number, number, number, number],
): Buffer {
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixel(x, y);
      const off = (y * width + x) * 4;
      rgba[off] = r;
      rgba[off + 1] = g;
      rgba[off + 2] = b;
      rgba[off + 3] = a;
    }
  }
  return encodePng({ width, height, channels: 4, data: rgba });
}

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  const asker = createTurnAsker();
  return {
    signal: new AbortController().signal,
    dispatchId: 'dsp_vis_1',
    attempt: 1,
    cwd: work,
    sandbox: 'workspace-write',
    network: false,
    policy: parseToolPolicy({ rules: [{ tools: VISION_TOOL_NAME, action: 'allow' }], default: 'block' }),
    ask: asker.ask,
    recordWrite: noopWriteRecorder,
    turnSession: 'digger:vis-sess-1',
    hermesHome,
    allowedRoots: [work],
    env: {
      PATH: process.env.PATH,
      HERMES_HOME: hermesHome,
    },
    ...overrides,
  };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'digger-vision-'));
  work = join(root, 'work');
  hermesHome = join(root, 'hermes');
  outsideDir = join(root, 'outside');
  await mkdir(work, { recursive: true });
  await mkdir(join(hermesHome, 'cache', 'whombat-browser'), { recursive: true });
  await mkdir(join(hermesHome, 'memories'), { recursive: true });
  await mkdir(join(hermesHome, 'skills', '.whombat'), { recursive: true });
  await mkdir(outsideDir, { recursive: true });
});

afterEach(async () => {
  if (pipeToRelease) {
    try {
      closeSync(openSync(pipeToRelease, constants.O_WRONLY | constants.O_NONBLOCK));
    } catch {
      // Nobody was waiting on it.
    }
    pipeToRelease = null;
  }
  await rm(root, { recursive: true, force: true });
});

describe('vision_analyze native fast path', () => {
  it('loads a local PNG via executeToolCall, preserves contentBlocks, and serializes through Claude request', async () => {
    const imgPath = join(work, 'chart.png');
    await writeFile(
      imgPath,
      makeRgbaPng(16, 12, () => [40, 120, 220, 255]),
    );

    const tool = createVisionTool();
    const ctx = makeCtx();
    const registry = new ToolRegistry([tool], { policy: ctx.policy, hermesHome });

    const res = await executeToolCall(
      registry,
      {
        id: 'call_vis_1',
        name: VISION_TOOL_NAME,
        input: { image_url: 'chart.png', question: 'What colour is this?' },
      },
      ctx,
    );

    expect(res.ok).toBe(true);
    expect(res.paths).toEqual([imgPath]);
    expect(isMultimodalToolResult(res)).toBe(true);
    if (!isMultimodalToolResult(res)) throw new Error('expected multimodal result');

    expect(res.contentBlocks).toHaveLength(2);
    expect(res.contentBlocks[0]?.type).toBe('text');
    expect(res.contentBlocks[1]).toMatchObject({ type: 'image', mediaType: 'image/png' });

    const prepared = prepareHistory('System', [
      { role: 'user', content: 'Look at chart.png' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [
          {
            id: 'call_vis_1',
            name: VISION_TOOL_NAME,
            input: { image_url: 'chart.png', question: 'What colour?' },
          },
        ],
      },
      { role: 'tool', toolCallId: 'call_vis_1', content: toolResultModelContent(res) },
    ]);

    const lastFrame = prepared.frames[prepared.frames.length - 1];
    const toolResultBlock = lastFrame?.message.content[0] as Record<string, unknown>;
    expect(toolResultBlock.type).toBe('tool_result');
    const nested = toolResultBlock.content as Record<string, unknown>[];
    expect(nested[1]).toMatchObject({
      type: 'image',
      source: { type: 'base64', media_type: 'image/png' },
    });
  });

  it('loads fresh browser screenshots from $HERMES_HOME/cache/whombat-browser and file:// / data: URIs', async () => {
    const shotPath = join(hermesHome, 'cache', 'whombat-browser', 'shot-1.png');
    const png = makeRgbaPng(8, 8, () => [10, 200, 30, 255]);
    await writeFile(shotPath, png);

    const tool = createVisionTool();
    const ctx = makeCtx();

    const fromCache = await tool.run({ image_url: shotPath, question: 'Read the page' }, ctx);
    expect(fromCache.ok).toBe(true);
    expect(isMultimodalToolResult(fromCache)).toBe(true);

    const fromFileUri = await tool.run({ image_url: `file://${shotPath}`, question: 'Again' }, ctx);
    expect(fromFileUri.ok).toBe(true);
    expect(isMultimodalToolResult(fromFileUri)).toBe(true);

    const dataUrl = `data:image/png;base64,${png.toString('base64')}`;
    const fromDataUrl = await tool.run({ image_url: dataUrl, question: 'From data URL' }, ctx);
    expect(fromDataUrl.ok).toBe(true);
    expect(isMultimodalToolResult(fromDataUrl)).toBe(true);
  });

  it('crops region [x1, y1, x2, y2] in original pixel coordinates before downscaling', async () => {
    // 40x20 image: left half red, right half green.
    const imgPath = join(work, 'split.png');
    const png = makeRgbaPng(40, 20, (x) => (x < 20 ? [255, 0, 0, 255] : [0, 255, 0, 255]));
    await writeFile(imgPath, png);

    const tool = createVisionTool();
    const res = await tool.run(
      { image_url: imgPath, question: 'Zoom right half', region: [20, 0, 40, 20] },
      makeCtx(),
    );

    expect(res.ok).toBe(true);
    expect(isMultimodalToolResult(res)).toBe(true);
    if (!isMultimodalToolResult(res)) throw new Error('expected multimodal');

    const imgBlock = res.contentBlocks[1];
    if (imgBlock?.type !== 'image') throw new Error('expected image block');
    const decoded = decodePng(Buffer.from(imgBlock.data, 'base64'));
    if (!decoded) throw new Error('expected valid cropped png');
    expect(decoded.width).toBe(20);
    expect(decoded.height).toBe(20);
    // Every pixel in the right-half crop should be green.
    expect([decoded.data[0], decoded.data[1], decoded.data[2]]).toEqual([0, 255, 0]);
    expect(res.outcome.structured?.scale_note).toContain('cropped');

    const badRegion = await tool.run(
      { image_url: imgPath, question: 'Bad', region: [10, 10, 10, 20] },
      makeCtx(),
    );
    expect(badRegion.ok).toBe(false);
    expect(badRegion.output).toContain('zero area');
  });

  it('downscales oversized images to the history-reuse dimension budget and emits coordinate scale notes', async () => {
    const imgPath = join(work, 'wide.png');
    await writeFile(
      imgPath,
      makeRgbaPng(200, 100, () => [120, 140, 160, 255]),
    );

    const tool = createVisionTool({ embedMaxDimension: 80 });
    const res = await tool.run({ image_url: imgPath, question: 'Inspect' }, makeCtx());

    expect(res.ok).toBe(true);
    expect(isMultimodalToolResult(res)).toBe(true);
    if (!isMultimodalToolResult(res)) throw new Error('expected multimodal');
    const imgBlock = res.contentBlocks[1];
    if (imgBlock?.type !== 'image') throw new Error('expected image block');
    const decoded = decodePng(Buffer.from(imgBlock.data, 'base64'));
    if (!decoded) throw new Error('expected valid resized png');
    expect(decoded.width).toBeLessThanOrEqual(80);
    expect(decoded.height).toBeLessThanOrEqual(40);
    expect(res.outcome.structured?.scale_note).toContain('200x100');
  });

  it('skips re-embedding an image already attached on the current turn unless cropping a region', async () => {
    const imgPath = join(work, 'attached.png');
    await writeFile(
      imgPath,
      makeRgbaPng(24, 24, () => [90, 90, 90, 255]),
    );

    const tool = createVisionTool({ nativeTurnImages: new Set([imgPath]) });
    const first = await tool.run({ image_url: imgPath, question: 'Describe' }, makeCtx());
    expect(first.ok).toBe(true);
    expect(isMultimodalToolResult(first)).toBe(false);
    expect(first.outcome.structured?.already_in_context).toBe(true);

    // Passing a region bypasses the duplicate guard so the model can zoom in.
    const zoomed = await tool.run(
      { image_url: imgPath, question: 'Read corner', region: [0, 0, 12, 12] },
      makeCtx(),
    );
    expect(zoomed.ok).toBe(true);
    expect(isMultimodalToolResult(zoomed)).toBe(true);
  });

  it('enforces per-session repeat cap for subagents and releases slot on failed image decode', async () => {
    const goodPath = join(work, 'photo.png');
    const badPath = join(work, 'corrupt.png');
    await writeFile(
      goodPath,
      makeRgbaPng(10, 10, () => [1, 2, 3, 255]),
    );
    await writeFile(badPath, Buffer.from('not a real png'));

    const tracker = new VisionRepeatTracker();
    const tool = createVisionTool({ isSubagent: true, repeatTracker: tracker, sessionId: 'sub-1' });
    const ctx = makeCtx();

    // Failed decode must not burn repeat slots.
    const fail1 = await tool.run({ image_url: badPath, question: 'Read' }, ctx);
    expect(fail1.ok).toBe(false);
    expect(tracker.count('sub-1', `file:${badPath}`)).toBe(0);

    // Subagent default cap is 3 embeds per image.
    for (let i = 0; i < 3; i++) {
      const ok = await tool.run({ image_url: goodPath, question: `Pass ${i}` }, ctx);
      expect(ok.ok).toBe(true);
    }
    const fourth = await tool.run({ image_url: goodPath, question: 'One too many' }, ctx);
    expect(fourth.ok).toBe(false);
    expect(fourth.outcome.error).toBe('denied');
    expect(fourth.output).toContain('limit = 3');
  });

  it('produces a native multimodal result via createBrowserScreenshotResult', async () => {
    const shotPath = join(hermesHome, 'cache', 'whombat-browser', 'page.png');
    await writeFile(
      shotPath,
      makeRgbaPng(32, 24, () => [15, 30, 45, 255]),
    );

    const res = await createBrowserScreenshotResult(
      { url: 'https://example.com', title: 'Example' },
      shotPath,
    );
    expect(res).not.toBeNull();
    expect(res?.ok).toBe(true);
    expect(res?.contentBlocks).toHaveLength(2);
    expect(res?.contentBlocks[1]).toMatchObject({ type: 'image', mediaType: 'image/png' });

    const disabled = await createBrowserScreenshotResult({ url: 'https://example.com' }, shotPath, {
      nativeVision: false,
    });
    expect(disabled).toBeNull();
  });
});

describe('vision_analyze path confinement, format validation and SSRF guards', () => {
  it('blocks $HERMES_HOME private files, skills/.whombat, .env, forbiddenPaths, outside paths and escaping symlinks', async () => {
    const png = makeRgbaPng(4, 4, () => [255, 255, 255, 255]);
    const authJson = join(hermesHome, 'auth.json');
    const memoryFile = join(hermesHome, 'memories', 'MEMORY.md');
    const skillsInternal = join(hermesHome, 'skills', '.whombat', 'secret.png');
    const envFile = join(work, '.env');
    const outsideImg = join(outsideDir, 'secret.png');
    const forbiddenDir = join(root, 'forbidden');
    await mkdir(forbiddenDir, { recursive: true });
    const forbiddenImg = join(forbiddenDir, 'token.png');

    await writeFile(authJson, png);
    await writeFile(memoryFile, png);
    await writeFile(skillsInternal, png);
    await writeFile(envFile, png);
    await writeFile(outsideImg, png);
    await writeFile(forbiddenImg, png);

    const workEscapeLink = join(work, 'escape.png');
    await symlink(outsideImg, workEscapeLink);
    const cacheEscapeLink = join(hermesHome, 'cache', 'whombat-browser', 'leak.png');
    await symlink(authJson, cacheEscapeLink);

    const tool = createVisionTool();
    const ctx = makeCtx({ forbiddenPaths: [forbiddenDir] });

    for (const blockedPath of [
      authJson,
      memoryFile,
      skillsInternal,
      envFile,
      outsideImg,
      forbiddenImg,
      workEscapeLink,
      cacheEscapeLink,
    ]) {
      const res = await tool.run({ image_url: blockedPath, question: 'Check' }, ctx);
      expect(res.ok, blockedPath).toBe(false);
      expect(res.outcome.error, blockedPath).toBe('denied');
    }
  });

  it('refuses SVG and non-image files', async () => {
    const svgPath = join(work, 'vector.svg');
    await writeFile(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>');

    const tool = createVisionTool();
    const res = await tool.run({ image_url: svgPath, question: 'Show' }, makeCtx());
    expect(res.ok).toBe(false);
    expect(res.output).toContain('SVG');
  });

  it('refuses a named pipe instead of waiting for someone to write to it', async () => {
    const pipe = join(work, 'camera.png');
    execFileSync('mkfifo', [pipe]);
    pipeToRelease = pipe;

    const res = await createVisionTool().run({ image_url: pipe, question: 'What is shown?' }, makeCtx());
    expect(res.ok).toBe(false);
  });

  it('blocks remote URLs when network is off and blocks SSRF/private targets when network is on', async () => {
    const png = makeRgbaPng(4, 4, () => [10, 20, 30, 255]);
    const tool = createVisionTool({
      dnsLookup: async (host) => {
        if (host === 'internal.example.com') return ['10.100.0.5'];
        if (host === 'cdn.example.com') return ['203.0.113.10'];
        return [];
      },
      fetchUrl: async () => png,
    });

    // Network off -> refused
    const offline = await tool.run(
      { image_url: 'https://cdn.example.com/pic.png', question: 'Check' },
      makeCtx({ network: false }),
    );
    expect(offline.ok).toBe(false);
    expect(offline.outcome.error).toBe('denied');

    // Network on -> SSRF targets refused
    const onlineCtx = makeCtx({ network: true });
    for (const badUrl of [
      'http://localhost/pic.png',
      'http://127.0.0.1/pic.png',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.100.0.5/pic.png',
      'https://internal.example.com/pic.png',
      'https://user:pass@cdn.example.com/pic.png',
    ]) {
      const res = await tool.run({ image_url: badUrl, question: 'Check' }, onlineCtx);
      expect(res.ok, badUrl).toBe(false);
      expect(res.outcome.error, badUrl).toBe('denied');
    }

    // Safe public URL succeeds
    const ok = await tool.run({ image_url: 'https://cdn.example.com/pic.png', question: 'Check' }, onlineCtx);
    expect(ok.ok).toBe(true);
    expect(isMultimodalToolResult(ok)).toBe(true);
  });
});

describe('vision_analyze non-vision auxiliary fallback', () => {
  it('routes through auxiliary ModelTransport when nativeVision is false, and refuses honestly without one', async () => {
    const imgPath = join(work, 'ui.png');
    await writeFile(
      imgPath,
      makeRgbaPng(8, 8, () => [50, 60, 70, 255]),
    );

    const noBackend = createVisionTool({ nativeVision: false });
    const refused = await noBackend.run({ image_url: imgPath, question: 'Read text' }, makeCtx());
    expect(refused.ok).toBe(false);
    expect(refused.output).toContain('no auxiliary vision model');

    const transport = new FakeModelTransport([{ text: 'A solid dark blue-grey square.' }]);
    const withAux = createVisionTool({
      nativeVision: false,
      auxiliaryTransport: transport,
      auxiliaryModel: 'claude-sonnet-4-6',
    });
    const analyzed = await withAux.run({ image_url: imgPath, question: 'What is shown?' }, makeCtx());
    expect(analyzed.ok).toBe(true);
    expect(isMultimodalToolResult(analyzed)).toBe(false);
    expect(analyzed.outcome.structured?.analysis).toContain('blue-grey square');

    expect(transport.requests).toHaveLength(1);
    const reqMsg = transport.requests[0]?.request.messages[0];
    expect(reqMsg?.role).toBe('user');
    expect(Array.isArray(reqMsg?.content)).toBe(true);
    const blocks = reqMsg?.content as readonly { type: string }[];
    expect(blocks.some((b) => b.type === 'image')).toBe(true);
  });
});
