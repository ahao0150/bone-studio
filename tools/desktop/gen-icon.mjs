/**
 * 生成 BoneStudio 专属应用图标：
 *   - tools/desktop/icon.png (256x256 RGBA PNG)
 *   - tools/desktop/icon.ico (16/32/48/64/128/256 PNG-in-ICO)
 *   - public/favicon.png     (64x64 RGBA PNG)
 * 纯 Node 实现（仅用 node:fs / node:path / node:zlib），零第三方图像处理依赖。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
const mix = (a, b, t) => a + (b - a) * t;

function sdRoundedBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay || 1;
  const h = clamp((pax * bax + pay * bay) / denom, 0, 1);
  return Math.hypot(pax - bax * h, pay - bay * h);
}

/** 渲染归一化坐标系 [-1, 1]^2 下尺寸为 size x size 的图标 RGBA Buffer */
function renderIconRgba(size) {
  const buf = Buffer.alloc(size * size * 4);
  const aa = 2.2 / size;

  const ax = -0.34; const ay = -0.34;
  const bx = 0.34; const by = 0.34;
  const nodeR = 0.19;
  const innerHoleR = 0.085;
  const linkHalf = 0.056;

  // 右上点缀 AI 微光星芒
  const sx = 0.42; const sy = -0.40;

  for (let y = 0; y < size; y++) {
    const ny = ((y + 0.5) / size) * 2 - 1;
    for (let x = 0; x < size; x++) {
      const nx = ((x + 0.5) / size) * 2 - 1;
      const idx = (y * size + x) * 4;

      const boxD = sdRoundedBox(nx, ny, 0.88, 0.88, 0.38);
      const alphaBg = 1 - smoothstep(-aa, aa, boxD);
      if (alphaBg <= 0.001) continue;

      // 深曜石渐变底色 #0e121e -> #182138 + 中心淡钴蓝光晕
      const diagT = clamp((nx + ny + 1.8) / 3.6, 0, 1);
      let r = mix(15, 25, diagT);
      let g = mix(19, 33, diagT);
      let b = mix(32, 58, diagT);

      const radial = Math.exp(-((nx + 0.1) * (nx + 0.1) + (ny + 0.1) * (ny + 0.1)) * 2.1);
      r = mix(r, 42, radial * 0.45);
      g = mix(g, 76, radial * 0.55);
      b = mix(b, 148, radial * 0.68);

      // 外缘微光描边
      const rim = Math.exp(-Math.pow((boxD + 0.03) / 0.035, 2));
      const topHighlight = clamp((-ny + 0.8) / 1.6, 0.2, 1);
      r = mix(r, 115, rim * 0.34 * topHighlight);
      g = mix(g, 165, rim * 0.40 * topHighlight);
      b = mix(b, 255, rim * 0.55 * topHighlight);

      // 骨骼双圆环 + 连杆 SDF（外轮廓）
      const dSeg = sdSegment(nx, ny, ax, ay, bx, by) - linkHalf;
      const dNodeA = Math.hypot(nx - ax, ny - ay) - nodeR;
      const dNodeB = Math.hypot(nx - bx, ny - by) - nodeR;
      const dBoneOuter = Math.min(dSeg, Math.min(dNodeA, dNodeB));

      // 柔和投影 + 钴蓝发光光晕
      const glow = Math.exp(-Math.max(dBoneOuter, 0) * 6.5);
      r = mix(r, 79, glow * 0.28);
      g = mix(g, 140, glow * 0.36);
      b = mix(b, 255, glow * 0.50);

      // 骨骼环内镂空圆心
      const holeA = innerHoleR - Math.hypot(nx - ax, ny - ay);
      const holeB = innerHoleR - Math.hypot(nx - bx, ny - by);
      const dBone = Math.max(dBoneOuter, Math.max(holeA, holeB));

      const boneCov = 1 - smoothstep(-aa, aa, dBone);
      if (boneCov > 0) {
        const boneT = clamp((nx + ny + 0.9) / 1.8, 0, 1);
        const br = mix(116, 138, boneT); // #74a8ff -> #8a7cff
        const bg = mix(172, 128, boneT);
        const bb = 255;
        // 左上端高光
        const sheen = clamp(1 - Math.hypot(nx - ax + 0.05, ny - ay + 0.05) * 1.4, 0, 1) * 0.25;
        r = mix(r, clamp(br + 70 * sheen, 0, 255), boneCov);
        g = mix(g, clamp(bg + 70 * sheen, 0, 255), boneCov);
        b = mix(b, bb, boneCov);
      }

      // 两个圆环中心亮核点
      const coreA = 1 - smoothstep(-aa, aa, Math.hypot(nx - ax, ny - ay) - 0.038);
      const coreB = 1 - smoothstep(-aa, aa, Math.hypot(nx - bx, ny - by) - 0.038);
      const coreCov = Math.max(coreA, coreB);
      if (coreCov > 0) {
        r = mix(r, 232, coreCov);
        g = mix(g, 242, coreCov);
        b = mix(b, 255, coreCov);
      }

      // 右上四角星 AI 徽记
      const dxS = Math.abs(nx - sx);
      const dyS = Math.abs(ny - sy);
      const starD = (Math.pow(dxS, 0.55) + Math.pow(dyS, 0.55)) - Math.pow(0.145, 0.55);
      const starCov = 1 - smoothstep(-aa * 0.8, aa * 0.8, starD);
      const starGlow = Math.exp(-Math.hypot(nx - sx, ny - sy) * 8.0);
      r = mix(r, 145, starGlow * 0.28);
      g = mix(g, 140, starGlow * 0.28);
      b = mix(b, 255, starGlow * 0.45);
      if (starCov > 0) {
        r = mix(r, 214, starCov);
        g = mix(g, 232, starCov);
        b = mix(b, 255, starCov);
      }

      buf[idx] = Math.round(clamp(r, 0, 255));
      buf[idx + 1] = Math.round(clamp(g, 0, 255));
      buf[idx + 2] = Math.round(clamp(b, 0, 255));
      buf[idx + 3] = Math.round(clamp(alphaBg * 255, 0, 255));
    }
  }
  return buf;
}

/** 打包多分辨率 PNG-in-ICO（Windows Vista/10/11 原生支持） */
function buildIco(pngFrames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = ICO
  header.writeUInt16LE(pngFrames.length, 4);

  const entries = [];
  let offset = 6 + pngFrames.length * 16;
  for (const frame of pngFrames) {
    const entry = Buffer.alloc(16);
    entry[0] = frame.size >= 256 ? 0 : frame.size;
    entry[1] = frame.size >= 256 ? 0 : frame.size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);  // color planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(frame.png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += frame.png.length;
    entries.push(entry);
  }
  return Buffer.concat([header, ...entries, ...pngFrames.map((f) => f.png)]);
}

const sizes = [16, 32, 48, 64, 128, 256];
const frames = sizes.map((size) => ({ size, png: encodePng(size, size, renderIconRgba(size)) }));
const png256 = frames.find((f) => f.size === 256).png;
const png64 = frames.find((f) => f.size === 64).png;
const ico = buildIco(frames);

const desktopDir = join(ROOT, 'tools', 'desktop');
const publicDir = join(ROOT, 'public');
mkdirSync(desktopDir, { recursive: true });
mkdirSync(publicDir, { recursive: true });

writeFileSync(join(desktopDir, 'icon.png'), png256);
writeFileSync(join(desktopDir, 'icon.ico'), ico);
writeFileSync(join(publicDir, 'favicon.png'), png64);

console.log(JSON.stringify({
  iconPngBytes: png256.length,
  iconIcoBytes: ico.length,
  faviconPngBytes: png64.length,
}));
