/**
 * 自研 Spine 骨架状态机：骨骼/槽位姿态、setup 姿态恢复、皮肤切换、世界变换。
 *
 * 数学语义按 Spine 公开的世界变换规则实现（Normal / OnlyTranslation /
 * NoRotationOrReflection / NoScale / NoScaleOrReflection）；不含官方源码。
 */
import type {
  RuntimeAnimation, RuntimeAttachment, RuntimeBone, RuntimeBoneData, RuntimeConstraint,
  RuntimeData, RuntimeSkin, RuntimeSkeleton, RuntimeSlot, RuntimeSlotData, RuntimeSlotPose, SpineColor,
} from '../spineRuntimeTypes';
import { applyTimelines } from './animation';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const cloneColor = (c: SpineColor): SpineColor => ({ r: c.r, g: c.g, b: c.b, a: c.a });

interface PathLike {
  __kind?: string;
  vertices: number[];
  closed?: boolean;
  constantSpeed?: boolean;
  lengths?: number[];
}

export class NativeBone implements RuntimeBone {
  data: RuntimeBoneData;
  parent: NativeBone | null;
  children: NativeBone[] = [];
  /** root 骨骼的骨架原点偏移（Spine 的 skeleton.x / skeleton.y）。 */
  originX = 0;
  originY = 0;
  x = 0; y = 0; rotation = 0; scaleX = 1; scaleY = 1; shearX = 0; shearY = 0;
  inherit = 0;
  a = 1; b = 0; c = 0; d = 1; worldX = 0; worldY = 0;
  ax = 0; ay = 0; arotation = 0; ascaleX = 1; ascaleY = 1; ashearX = 0; ashearY = 0;
  active = true;
  pose: RuntimeBone;
  appliedPose: RuntimeBone;

  constructor(data: RuntimeBoneData, parent: NativeBone | null) {
    this.data = data;
    this.parent = parent;
    parent?.children.push(this);
    this.pose = this;
    this.appliedPose = this;
    this.setToSetup();
  }

  setToSetup(): void {
    const p = this.data.setupPose ?? this.data;
    this.x = p.x; this.y = p.y; this.rotation = p.rotation;
    this.scaleX = p.scaleX; this.scaleY = p.scaleY;
    this.shearX = p.shearX; this.shearY = p.shearY;
    this.inherit = p.inherit ?? this.data.transformMode ?? 0;
  }

  updateWorldTransform(): void {
    this.ax = this.x; this.ay = this.y; this.arotation = this.rotation;
    this.ascaleX = this.scaleX; this.ascaleY = this.scaleY;
    this.ashearX = this.shearX; this.ashearY = this.shearY;
    const parent = this.parent;
    const rx = (this.rotation + this.shearX) * DEG;
    const ry = (this.rotation + 90 + this.shearY) * DEG;
    if (!parent) {
      const sx = this.scaleX;
      const sy = this.scaleY;
      this.a = Math.cos(rx) * sx;
      this.b = Math.cos(ry) * sy;
      this.c = Math.sin(rx) * sx;
      this.d = Math.sin(ry) * sy;
      this.worldX = this.x + this.originX;
      this.worldY = this.y + this.originY;
      return;
    }
    let pa = parent.a, pb = parent.b, pc = parent.c, pd = parent.d;
    this.worldX = pa * this.x + pb * this.y + parent.worldX;
    this.worldY = pc * this.x + pd * this.y + parent.worldY;
    const la = Math.cos(rx) * this.scaleX;
    const lb = Math.cos(ry) * this.scaleY;
    const lc = Math.sin(rx) * this.scaleX;
    const ld = Math.sin(ry) * this.scaleY;
    switch (this.inherit) {
      case 1: // onlyTranslation
        this.a = la; this.b = lb; this.c = lc; this.d = ld;
        break;
      case 2: { // noRotationOrReflection：去掉父级旋转与反射，保留 X 轴长度与 |det|
        // 与 rigby2d inheritWorld 的 noRotationOrReflection 等价：
        // P' = [[|parent.xAxis|, 0], [0, |det| / |parent.xAxis|]]
        const psx = Math.hypot(pa, pc);
        const det = pa * pd - pb * pc;
        const k = psx > 1e-6 ? Math.abs(det) / psx : 0;
        this.a = psx * la;
        this.b = psx * lb;
        this.c = k * lc;
        this.d = k * ld;
        break;
      }
      case 3: case 4: { // noScale / noScaleOrReflection
        const cos = Math.cos(this.rotation * DEG);
        const sin = Math.sin(this.rotation * DEG);
        let za = pa * cos + pb * sin;
        let zc = pc * cos + pd * sin;
        let s = Math.sqrt(za * za + zc * zc);
        if (s > 1e-5) s = 1 / s;
        za *= s; zc *= s;
        s = Math.sqrt(za * za + zc * zc);
        if (this.inherit === 3 && (pa * pd - pb * pc < 0)) s = -s;
        const r2 = Math.PI / 2 + Math.atan2(zc, za);
        const zb = Math.cos(r2) * s;
        const zd = Math.sin(r2) * s;
        const sx = this.shearX * DEG;
        const sy = (90 + this.shearY) * DEG;
        const nla = Math.cos(sx) * this.scaleX;
        const nlb = Math.cos(sy) * this.scaleY;
        const nlc = Math.sin(sx) * this.scaleX;
        const nld = Math.sin(sy) * this.scaleY;
        this.a = za * nla + zb * nlc;
        this.b = za * nlb + zb * nld;
        this.c = zc * nla + zd * nlc;
        this.d = zc * nlb + zd * nld;
        break;
      }
      default: // normal
        this.a = pa * la + pb * lc;
        this.b = pa * lb + pb * ld;
        this.c = pc * la + pd * lc;
        this.d = pc * lb + pd * ld;
        break;
    }
  }
}

export class NativeSlot implements RuntimeSlot {
  data: RuntimeSlotData;
  bone: NativeBone;
  color: SpineColor;
  darkColor: SpineColor | null;
  deform: number[] = [];
  attachmentName: string | null;
  /** 图像序列当前帧（由 SequenceTimeline 更新）。 */
  sequenceIndex = 0;
  appliedPose: RuntimeSlotPose;
  pose: RuntimeSlotPose;

  constructor(data: RuntimeSlotData, bone: NativeBone) {
    this.data = data;
    this.bone = bone;
    this.attachmentName = data.attachmentName;
    this.color = cloneColor(data.color);
    this.darkColor = data.darkColor ? cloneColor(data.darkColor) : null;
    this.appliedPose = this;
    this.pose = this;
  }

  getAttachment(): RuntimeAttachment | null {
    return this.lookup?.(this.attachmentName) ?? null;
  }

  lookup: ((name: string | null) => RuntimeAttachment | null) | null = null;
}

export class NativeSkeleton implements RuntimeSkeleton {
  bones: NativeBone[];
  slots: NativeSlot[];
  drawOrder: NativeSlot[];
  ikConstraints: Array<RuntimeConstraint & { data: RuntimeConstraint }> = [];
  constraints: Array<RuntimeConstraint & { data: RuntimeConstraint; appliedPose: RuntimeConstraint }> = [];
  /** IK 运行时状态（由 IK 时间轴更新）。 */
  ikStates = new Map<string, { mix: number; softness: number; bendPositive: boolean; compress: boolean; stretch: boolean }>();
  /** 变换约束运行时状态（mix 六分量）。 */
  transformStates = new Map<string, { rotate: number; x: number; y: number; scaleX: number; scaleY: number; shearY: number }>();
  /** 路径约束运行时状态。 */
  pathStates = new Map<string, { position: number; spacing: number; mixRotate: number; mixX: number; mixY: number }>();
  /** 滑块约束运行时状态（time/mix）。 */
  sliderStates = new Map<string, { time: number; mix: number }>();
  physicsParameters = new Map<string, Record<string, number>>();
  private skin: RuntimeSkin | null = null;
  private bySlot = new Map<number, Map<string, RuntimeAttachment>>();
  private indexOf = new Map<NativeBone, number>();
  private boneIndexOf = new Map<RuntimeConstraint, number>();

  constructor(readonly data: RuntimeData) {
    const byData = new Map<RuntimeBoneData, NativeBone>();
    this.bones = data.bones.map((boneData) => {
      const bone = new NativeBone(boneData, boneData.parent ? byData.get(boneData.parent) ?? null : null);
      byData.set(boneData, bone);
      return bone;
    });
    this.bones.forEach((b, i) => this.indexOf.set(b, i));
    for (const bone of this.bones) {
      if (bone.parent) continue;
      bone.originX = data.x ?? 0;
      bone.originY = data.y ?? 0;
    }
    this.slots = data.slots.map((slotData) => {
      const slot = new NativeSlot(slotData, byData.get(slotData.boneData)!);
      slot.lookup = (name) => (name ? this.bySlot.get(slot.data.index)?.get(name) ?? null : null);
      return slot;
    });
    this.ikConstraints = (data.ikConstraints ?? []).map((c) => Object.assign(c, { data: c }) as RuntimeConstraint & { data: RuntimeConstraint });
    this.constraints = (data.constraints ?? []).map((c) => Object.assign(c, { data: c, appliedPose: c }) as RuntimeConstraint & { data: RuntimeConstraint; appliedPose: RuntimeConstraint });
    this.drawOrder = [...this.slots];
    this.setSkin(data.defaultSkin);
    this.initConstraintStates();
    this.setToSetupPose();
  }

  private initConstraintStates(): void {
    for (const c of this.data.ikConstraints ?? []) {
      const p = (c.setupPose ?? c) as RuntimeConstraint & { bendDirection?: number };
      this.ikStates.set(c.name, {
        mix: (p as { mix?: number }).mix ?? 1,
        softness: (p as { softness?: number }).softness ?? 0,
        bendPositive: (p as { bendDirection?: number }).bendDirection !== -1,
        compress: Boolean((p as { compress?: boolean }).compress),
        stretch: Boolean((p as { stretch?: boolean }).stretch),
      });
    }
    for (const c of this.data.transformConstraints ?? []) {
      const p = (c.setupPose ?? c) as unknown as Record<string, unknown>;
      this.transformStates.set(c.name, {
        rotate: (p.mixRotate as number) ?? 1, x: (p.mixX as number) ?? 1, y: (p.mixY as number) ?? 1,
        scaleX: (p.mixScaleX as number) ?? 1, scaleY: (p.mixScaleY as number) ?? 1, shearY: (p.mixShearY as number) ?? 1,
      });
    }
    for (const c of this.data.pathConstraints ?? []) {
      const p = (c.setupPose ?? c) as unknown as Record<string, unknown>;
      this.pathStates.set(c.name, {
        position: (p.position as number) ?? 0, spacing: (p.spacing as number) ?? 0,
        mixRotate: (p.mixRotate as number) ?? 1, mixX: (p.mixX as number) ?? 1, mixY: (p.mixY as number) ?? 1,
      });
    }
    for (const c of this.data.constraints ?? []) {
      if ((c as unknown as { __kind?: string }).__kind !== 'SliderData') continue;
      const p = (c.setupPose ?? c) as unknown as Record<string, unknown>;
      this.sliderStates.set(c.name, { time: (p.time as number) ?? 0, mix: (p.mix as number) ?? 1 });
    }
  }

  setSkin(skin: RuntimeSkin | null): void {
    this.skin = skin ?? this.data.defaultSkin;
    this.bySlot.clear();
    const skins = [this.data.defaultSkin, this.skin === this.data.defaultSkin ? null : this.skin];
    for (const entry of skins) {
      for (const { slotIndex, name, attachment } of entry?.getAttachments() ?? []) {
        const map = this.bySlot.get(slotIndex) ?? new Map();
        map.set(name ?? attachment.name, attachment);
        if (!map.has(attachment.name)) map.set(attachment.name, attachment);
        this.bySlot.set(slotIndex, map);
      }
    }
  }

  setToSetupPose(): void {
    this.physicsParameters.clear();
    for (const bone of this.bones) bone.setToSetup();
    for (const slot of this.slots) {
      const setup = slot.data.setupPose;
      slot.color = cloneColor(setup?.color ?? slot.data.color);
      slot.darkColor = (setup?.darkColor ?? slot.data.darkColor) ? cloneColor((setup?.darkColor ?? slot.data.darkColor)!) : null;
      slot.deform = [];
      slot.attachmentName = slot.data.attachmentName;
      slot.sequenceIndex = 0;
    }
    this.initConstraintStates();
    this.drawOrder = [...this.slots];
  }

  setupPose(): void {
    this.setToSetupPose();
  }

  setAnimation(animation: RuntimeAnimation | null, time: number): void {
    if (animation) applyTimelines(this, animation, time);
  }

  updateWorldTransform(delta = 0): void {
    this.physicsDelta = delta;
    for (const bone of this.bones) bone.updateWorldTransform();
    this.solveConstraints();
  }

  private physicsDelta = 0;
  private physicsStates = new Map<string, {
    rest: number; o: number[]; ov: number[]; t: number[]; tv: number[]; lastOrigin: number[]; lastTip: number[];
  }>();

  private boneIndex(boneData: RuntimeBoneData): number {
    return this.data.bones.indexOf(boneData);
  }

  private wrapDegrees(deg: number): number {
    deg %= 360;
    if (deg > 180) deg -= 360;
    if (deg < -180) deg += 360;
    return deg;
  }

  private updateBranch(index: number): void {
    for (let i = Math.max(0, index); i < this.bones.length; i++) this.bones[i].updateWorldTransform();
  }

  /** 约束求解顺序在骨架生命周期内固定，构造时算一次，避免逐帧重建数组与排序。 */
  private constraintSteps: Array<{ kind: 'ik' | 'tr' | 'ph' | 'pa' | 'sl'; c: RuntimeConstraint }> | null = null;

  private buildConstraintSteps(): Array<{ kind: 'ik' | 'tr' | 'ph' | 'pa' | 'sl'; c: RuntimeConstraint }> {
    const steps: Array<{ kind: 'ik' | 'tr' | 'ph' | 'pa' | 'sl'; c: RuntimeConstraint; order: number }> = [];
    for (const c of this.data.ikConstraints ?? []) steps.push({ kind: 'ik', c, order: (c as unknown as { order?: number }).order ?? 0 });
    for (const c of this.data.transformConstraints ?? []) steps.push({ kind: 'tr', c, order: (c as unknown as { order?: number }).order ?? 0 });
    for (const c of this.data.physicsConstraints ?? []) steps.push({ kind: 'ph', c, order: (c as unknown as { order?: number }).order ?? 0 });
    for (const c of this.data.pathConstraints ?? []) steps.push({ kind: 'pa', c, order: (c as unknown as { order?: number }).order ?? 0 });
    for (const c of this.data.constraints ?? []) {
      if ((c as unknown as { __kind?: string }).__kind === 'SliderData') {
        steps.push({ kind: 'sl', c, order: (c as unknown as { order?: number }).order ?? 0 });
      }
    }
    steps.sort((a, b) => a.order - b.order);
    return steps.map(({ kind, c }) => ({ kind, c }));
  }

  private solveConstraints(): void {
    const steps = (this.constraintSteps ??= this.buildConstraintSteps());
    for (const step of steps) {
      if (step.kind === 'ik') this.solveIk(step.c);
      else if (step.kind === 'tr') this.solveTransform(step.c);
      else if (step.kind === 'ph') this.solvePhysics(step.c);
      else if (step.kind === 'pa') this.solvePath(step.c);
      else this.solveSlider(step.c);
    }
  }

  /** 滑块约束：用另一条动画按滑块时间驱动当前姿态（参考 rigby2d solveSlider）。 */
  private solveSlider(c: RuntimeConstraint): void {
    const extra = c as unknown as {
      animation?: string; bone?: string; property?: string; scale?: number; offset?: number; loop?: boolean;
    };
    const anim = extra.animation ? this.data.animations.find((a) => a.name === extra.animation) : undefined;
    if (!anim) return;
    const state = this.sliderStates.get(c.name);
    if (!state || state.mix <= 0) return;
    let time = state.time;
    if (extra.bone) {
      const boneData = this.data.bones.find((b) => b.name === extra.bone);
      const bone = boneData ? this.bones[this.boneIndex(boneData)] : undefined;
      if (bone) {
        const property = extra.property ?? 'x';
        const value = property === 'x' ? bone.x : property === 'y' ? bone.y : bone.rotation;
        time = value * (extra.scale ?? 1) + (extra.offset ?? 0);
      }
    }
    const duration = anim.duration;
    if (duration > 0) {
      time = extra.loop ? ((time % duration) + duration) % duration : Math.min(duration, Math.max(0, time));
    }
    applyTimelines(this, anim, time);
    for (let i = 0; i < this.bones.length; i++) this.bones[i].updateWorldTransform();
  }

  private solvePhysics(c: RuntimeConstraint): void {
    const p = (c.setupPose ?? c) as unknown as Record<string, number | boolean | RuntimeBoneData | undefined>;
    const boneData = ((c as unknown as { bone?: RuntimeBoneData }).bone ?? (p.bone as RuntimeBoneData | undefined));
    if (!boneData) return;
    const bi = this.boneIndex(boneData);
    const bone = this.bones[bi];
    if (!bone) return;
    const keyed = this.physicsParameters.get(c.name);
    const parameter = (field: string, fallback: number) => keyed?.[field] ?? (p[field] as number | undefined) ?? fallback;
    const mix = parameter('mix', 1);
    const mixX = parameter('mixX', 0) * mix;
    const mixY = parameter('mixY', 0) * mix;
    const mixRotate = parameter('mixRotate', 0) * mix;
    const mixScaleX = parameter('mixScaleX', 0) * mix;
    const axis = Math.hypot(bone.a, bone.c) || 1;
    const len = Math.max(10, (boneData.length ?? 0) * axis);
    const origin = [bone.worldX, bone.worldY];
    const tip = [origin[0] + (bone.a / axis) * len, origin[1] + (bone.c / axis) * len];
    let sim = this.physicsStates.get(c.name);
    if (!sim) {
      sim = { rest: 0, o: [0, 0], ov: [0, 0], t: [0, 0], tv: [0, 0], lastOrigin: origin, lastTip: tip };
      this.physicsStates.set(c.name, sim);
    }
    if (this.physicsDelta > 0) {
      const fps = (p.fps as number) ?? 60;
      const step = 1 / Math.max(1, fps);
      sim.rest += this.physicsDelta;
      let steps = Math.floor(sim.rest / step);
      sim.rest -= steps * step;
      steps = Math.min(steps, Math.max(1, fps));
      const inertia = parameter('inertia', 0.5);
      const strength = parameter('strength', 100);
      const damping = parameter('damping', 0.85);
      const mass = parameter('mass', 1);
      const wind = parameter('wind', 0);
      const gravity = parameter('gravity', 0);
      const limit = (p.limit as number) ?? 1;
      if (steps > 0) {
        for (let k = 0; k < 2; k++) {
          sim.o[k] -= (origin[k] - sim.lastOrigin[k]) * inertia;
          sim.t[k] -= (tip[k] - sim.lastTip[k]) * inertia;
        }
        const massInv = mass > 0 ? 1 / mass : 1;
        const keep = Math.pow(Math.min(1, Math.max(0, damping)), 60 * step);
        const force = [wind * 100, -gravity * 100];
        for (let n = 0; n < steps; n++) {
          for (const [pos, vel] of [[sim.o, sim.ov], [sim.t, sim.tv]] as Array<[number[], number[]]>) {
            for (let k = 0; k < 2; k++) vel[k] = (vel[k] + (force[k] - strength * pos[k]) * massInv * step) * keep;
            const speed = Math.hypot(vel[0], vel[1]);
            if (speed > limit) {
              vel[0] *= limit / speed;
              vel[1] *= limit / speed;
            }
            pos[0] += vel[0] * step;
            pos[1] += vel[1] * step;
          }
        }
        sim.lastOrigin = origin;
        sim.lastTip = tip;
      }
    }
    const from = [tip[0] - origin[0], tip[1] - origin[1]];
    const to = [from[0] + sim.t[0], from[1] + sim.t[1]];
    const angle = this.wrapDegrees(
      (Math.atan2(to[1], to[0]) - Math.atan2(from[1], from[0])) * 180 / Math.PI,
    );
    bone.x += sim.o[0] * mixX;
    bone.y += sim.o[1] * mixY;
    bone.rotation += angle * mixRotate;
    if (mixScaleX) {
      const f = (Math.hypot(to[0], to[1]) / len - 1) * mixScaleX + 1;
      bone.scaleX *= f;
    }
    this.updateBranch(bi);
  }

  private solveIk(c: RuntimeConstraint): void {
    const state = this.ikStates.get(c.name);
    if (!state || state.mix <= 0) return;
    const targetBone = this.bones[this.boneIndex(c.target)];
    if (!targetBone) return;
    const bones = c.bones.map((bd) => this.bones[this.boneIndex(bd)]).filter(Boolean);
    if (!bones.length) return;
    const target = { x: targetBone.worldX, y: targetBone.worldY };
    const sign = (b: NativeBone): number => (b.parent && b.parent.a * b.parent.d - b.parent.b * b.parent.c < 0 ? -1 : 1);
    const tipOf = (b: NativeBone): { x: number; y: number } => ({
      x: b.a * (this.data.bones[this.boneIndex(b.data)]?.length ?? 0) + b.worldX,
      y: b.c * (this.data.bones[this.boneIndex(b.data)]?.length ?? 0) + b.worldY,
    });
    const angle = (from: { x: number; y: number }, to: { x: number; y: number }) =>
      (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI;
    const origin = (b: NativeBone) => ({ x: b.worldX, y: b.worldY });

    if (bones.length === 1) {
      const b = bones[0];
      const i = this.boneIndex(b.data);
      const delta = this.wrapDegrees(angle(origin(b), target) - angle(origin(b), tipOf(b)));
      b.rotation += delta * state.mix * sign(b);
      this.updateBranch(i);
      const len = this.data.bones[i].length * Math.hypot(b.a, b.c);
      const dist = Math.hypot(target.x - b.worldX, target.y - b.worldY);
      if (len > 1e-4 && ((state.compress && dist < len) || (state.stretch && dist > len))) {
        const s = (dist / len - 1) * state.mix + 1;
        b.scaleX *= s;
        this.updateBranch(i);
      }
      return;
    }

    const p = bones[0];
    const ch = bones[bones.length - 1];
    const pi = this.boneIndex(p.data);
    const ci = this.boneIndex(ch.data);
    const P = origin(p);
    const C = origin(ch);
    const tip = tipOf(ch);
    const a = Math.hypot(C.x - P.x, C.y - P.y);
    const bLen = Math.hypot(tip.x - C.x, tip.y - C.y);
    if (a < 1e-4 || bLen < 1e-4) {
      const delta = this.wrapDegrees(angle(P, target) - angle(P, C));
      p.rotation += delta * state.mix * sign(p);
      this.updateBranch(pi);
      return;
    }
    let d = Math.hypot(target.x - P.x, target.y - P.y);
    if (state.stretch && d > a + bLen) {
      const delta = this.wrapDegrees(angle(P, target) - angle(P, C));
      p.rotation += delta * state.mix * sign(p);
      this.updateBranch(pi);
      this.finishTwoBone(target, ch, ci, state.mix, sign);
      const s = (d / (a + bLen) - 1) * state.mix + 1;
      p.scaleX *= s;
      this.updateBranch(pi);
      return;
    }
    if (state.softness > 0 && d > a + bLen - state.softness) {
      const soft = state.softness;
      d = a + bLen - soft * Math.exp(-(d - (a + bLen - soft)) / soft);
    }
    d = Math.min(Math.max(d, Math.abs(a - bLen) + 1e-6), a + bLen - 1e-6);
    const cosA = Math.min(1, Math.max(-1, (a * a + d * d - bLen * bLen) / (2 * a * d)));
    const A = (Math.acos(cosA) * 180) / Math.PI;
    const bend = (state.bendPositive ? 1 : -1) * (p.a * p.d - p.b * p.c < 0 ? -1 : 1);
    const desired = angle(target, P) - bend * A;
    const delta = this.wrapDegrees(desired - angle(C, P));
    p.rotation += delta * state.mix * sign(p);
    this.updateBranch(pi);
    this.finishTwoBone(target, ch, ci, state.mix, sign);
  }

  private finishTwoBone(target: { x: number; y: number }, ch: NativeBone, ci: number, mix: number, sign: (b: NativeBone) => number): void {
    const from = { x: ch.worldX, y: ch.worldY };
    const len = this.data.bones[ci]?.length ?? 0;
    const tip = { x: ch.a * len + ch.worldX, y: ch.c * len + ch.worldY };
    const angle = (a: { x: number; y: number }, b: { x: number; y: number }) =>
      (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    const delta = this.wrapDegrees(angle(from, target) - angle(from, tip));
    ch.rotation += delta * mix * sign(ch);
    this.updateBranch(ci);
  }

  /** 路径约束：把骨骼链放到路径点上（位置按 mix 混合，旋转按切线/链式）。 */
  private solvePath(c: RuntimeConstraint): void {
    const state = this.pathStates.get(c.name);
    if (!state) return;
    if (state.mixRotate === 0 && state.mixX === 0 && state.mixY === 0) return;
    const slotName = (c as unknown as { slot?: string }).slot;
    const slot = slotName ? this.slots.find((s) => s.data.name === slotName) : undefined;
    if (!slot) return;
    const att = slot.getAttachment() as unknown as PathLike | null;
    if (!att || att.__kind !== 'PathAttachment') return;
    const verts: number[] = [];
    const bone = slot.bone;
    for (let i = 0; i + 1 < att.vertices.length; i += 2) {
      const x = att.vertices[i];
      const y = att.vertices[i + 1];
      verts.push(bone.a * x + bone.b * y + bone.worldX, bone.c * x + bone.d * y + bone.worldY);
    }
    const path = buildPath(verts, att);
    if (!path) return;
    const bones = c.bones.map((bd) => this.bones[this.boneIndex(bd)]).filter(Boolean);
    const n = bones.length;
    if (!n) return;
    const rotationMode = (c as unknown as { rotationMode?: string }).rotationMode ?? 'tangent';
    const tangents = rotationMode === 'tangent';
    const chainScale = rotationMode === 'chainScale';
    const count = tangents ? n : n + 1;
    const lengths = bones.map((b) => (b.data.length ?? 0) * Math.hypot(b.a, b.c));
    const spaces = new Array(count).fill(0);
    const spacingMode = (c as unknown as { spacingMode?: string }).spacingMode ?? 'length';
    for (let i = 0; i < count - 1; i++) {
      const len = lengths[i];
      if (spacingMode === 'percent' || spacingMode === 'fixed') spaces[i + 1] = state.spacing;
      else if (spacingMode === 'proportional') spaces[i + 1] = len;
      else spaces[i + 1] = len < 1e-4 ? 0 : len + state.spacing;
    }
    if (spacingMode === 'proportional') {
      const sum = spaces.reduce((s, v) => s + v, 0);
      if (sum > 1e-4) for (let i = 1; i < count; i++) spaces[i] *= (path.length * (1 - Math.min(1, state.spacing))) / sum;
    }
    let position = state.position;
    if (((c as unknown as { positionMode?: string }).positionMode ?? 'percent') === 'percent') position *= path.length;
    const points: Array<[number, number, number]> = [];
    let at = position;
    for (let i = 0; i < count; i++) {
      at += spacingMode === 'percent' ? spaces[i] * path.length : spaces[i];
      points.push(path.at(at));
    }
    const offsetRotation = (c as unknown as { offsetRotation?: number }).offsetRotation ?? 0;
    for (let i = 0; i < n; i++) {
      const b = bones[i];
      const bi = this.boneIndex(b.data);
      const [tx, ty, tangle] = points[i];
      const wx = b.worldX + (tx - b.worldX) * state.mixX;
      const wy = b.worldY + (ty - b.worldY) * state.mixY;
      const local = this.worldToLocal(b, wx, wy);
      b.x = local.x;
      b.y = local.y;
      if (state.mixRotate > 0) {
        let r: number;
        if (tangents) {
          r = tangle;
        } else {
          const [nx, ny] = points[i + 1];
          const dx = nx - wx;
          const dy = ny - wy;
          if (chainScale && lengths[i] > 1e-4) {
            const s = (Math.hypot(dx, dy) / lengths[i] - 1) * state.mixRotate + 1;
            b.scaleX *= s;
          }
          r = Math.hypot(dx, dy) > 1e-4 ? (Math.atan2(dy, dx) * 180) / Math.PI : tangle;
        }
        const det = b.parent ? b.parent.a * b.parent.d - b.parent.b * b.parent.c : 1;
        const current = (Math.atan2(b.c, b.a) * 180) / Math.PI;
        b.rotation += this.wrapDegrees(r - current + offsetRotation * (det < 0 ? -1 : 1)) * state.mixRotate;
      }
      this.updateBranch(bi);
    }
  }

  private worldToLocal(bone: NativeBone, wx: number, wy: number): { x: number; y: number } {
    const p = bone.parent;
    if (!p) return { x: wx, y: wy };
    const det = p.a * p.d - p.b * p.c;
    if (Math.abs(det) < 1e-10) return { x: bone.x, y: bone.y };
    const dx = wx - p.worldX;
    const dy = wy - p.worldY;
    return { x: (p.d * dx - p.b * dy) / det, y: (-p.c * dx + p.a * dy) / det };
  }

  /** 变换约束：按 mix 把源骨骼的世界属性混合进受约束骨骼（world 语义 + applyWorld 反解）。 */
  private solveTransform(c: RuntimeConstraint): void {
    const state = this.transformStates.get(c.name);
    if (!state) return;
    const si = this.boneIndex(c.target);
    const src = this.bones[si];
    if (!src) return;
    const p = (c.setupPose ?? c) as unknown as Record<string, unknown>;
    const offsetRotate = (p.rotate as number) ?? 0;
    const offsetX = (p.x as number) ?? 0;
    const offsetY = (p.y as number) ?? 0;
    const offsetScaleX = (p.scaleX as number) ?? 1;
    const offsetScaleY = (p.scaleY as number) ?? 1;
    const offsetShearY = (p.shearY as number) ?? 0;
    const srcAngle = (Math.atan2(src.c, src.a) * 180) / Math.PI;
    const srcScaleX = Math.hypot(src.a, src.c);
    const srcScaleY = Math.hypot(src.b, src.d);
    const srcShearY = (Math.atan2(src.d, src.b) * 180) / Math.PI - srcAngle - 90;
    // 约束的 x/y 是源骨骼局部空间的偏移：先经源世界矩阵变换到世界
    const tgtX = src.a * offsetX + src.b * offsetY + src.worldX;
    const tgtY = src.c * offsetX + src.d * offsetY + src.worldY;

    for (const bd of c.bones) {
      const bi = this.boneIndex(bd);
      const b = this.bones[bi];
      if (!b) continue;
      let wRot = (Math.atan2(b.c, b.a) * 180) / Math.PI;
      let wScaleX = Math.hypot(b.a, b.c);
      let wScaleY = Math.hypot(b.b, b.d);
      let wShearY = (Math.atan2(b.d, b.b) * 180) / Math.PI - wRot - 90;
      let wtx = b.worldX;
      let wty = b.worldY;
      if (state.rotate) wRot += this.wrapDegrees(srcAngle + offsetRotate - wRot) * state.rotate;
      if (state.x) wtx += (tgtX - wtx) * state.x;
      if (state.y) wty += (tgtY - wty) * state.y;
      if (state.scaleX) wScaleX += (srcScaleX * offsetScaleX - wScaleX) * state.scaleX;
      if (state.scaleY) wScaleY += (srcScaleY * offsetScaleY - wScaleY) * state.scaleY;
      if (state.shearY) wShearY += this.wrapDegrees(srcShearY + offsetShearY - wShearY) * state.shearY;
      const rot = (wRot * Math.PI) / 180;
      const sy = ((wRot + 90 + wShearY) * Math.PI) / 180;
      this.applyWorld(
        b, bi,
        Math.cos(rot) * wScaleX, Math.cos(sy) * wScaleY,
        Math.sin(rot) * wScaleX, Math.sin(sy) * wScaleY,
        wtx, wty,
      );
    }
  }

  /** 由期望的世界矩阵反解局部变换并写回骨骼，然后重算子分支。 */
  private applyWorld(
    bone: NativeBone, index: number,
    wa: number, wb: number, wc: number, wd: number, wtx: number, wty: number,
  ): void {
    const p = bone.parent;
    let la: number, lb: number, lc: number, ld: number, ltx: number, lty: number;
    if (!p) {
      la = wa; lb = wb; lc = wc; ld = wd;
      ltx = wtx - bone.originX;
      lty = wty - bone.originY;
    } else {
      const det = p.a * p.d - p.b * p.c;
      if (Math.abs(det) < 1e-10) return;
      const dx = wtx - p.worldX;
      const dy = wty - p.worldY;
      la = (p.d * wa - p.b * wc) / det;
      lb = (p.d * wb - p.b * wd) / det;
      lc = (-p.c * wa + p.a * wc) / det;
      ld = (-p.c * wb + p.a * wd) / det;
      ltx = (p.d * dx - p.b * dy) / det;
      lty = (-p.c * dx + p.a * dy) / det;
    }
    bone.x = ltx;
    bone.y = lty;
    const rot = (Math.atan2(lc, la) * 180) / Math.PI;
    bone.rotation = rot;
    bone.scaleX = Math.hypot(la, lc);
    bone.scaleY = Math.hypot(lb, ld);
    bone.shearX = 0;
    bone.shearY = (Math.atan2(ld, lb) * 180) / Math.PI - rot - 90;
    bone.updateWorldTransform();
    this.updateBranch(index + 1);
  }

  update(_delta: number): void {}

  /** 清空物理模拟状态（时间回退/重放时使用）。 */
  resetPhysics(): void {
    this.physicsStates.clear();
  }

  /** 供动画 timeline 使用：按索引取骨骼/槽位。 */
  boneAt(index: number): NativeBone | undefined {
    return this.bones[index];
  }

  indexOfBone(bone: NativeBone): number {
    return this.indexOf.get(bone) ?? -1;
  }
}

const PATH_SEGMENTS = 64;

function pathCubic(p0: number, p1: number, p2: number, p3: number, u: number): number {
  const v = 1 - u;
  return v * v * v * p0 + 3 * v * v * u * p1 + 3 * v * u * u * p2 + u * u * u * p3;
}

/** 由世界顶点（每点 6 个数：in、point、out）构建路径求值器（参考 rigby2d constraints.js 的 buildPath）。 */
export function buildPath(
  verts: number[], att: PathLike,
): { length: number; at(dist: number): [number, number, number] } | null {
  const pointCount = Math.floor(verts.length / 6);
  if (pointCount < 2 && !(att.closed && pointCount >= 1)) return null;
  const curves: number[][] = [];
  const curveCount = att.closed ? pointCount : pointCount - 1;
  for (let i = 0; i < curveCount; i++) {
    const o = 6 * i;
    const next = att.closed && i === pointCount - 1 ? 0 : o + 6;
    curves.push([verts[o + 2], verts[o + 3], verts[o + 4], verts[o + 5], verts[next], verts[next + 1], verts[next + 2], verts[next + 3]]);
  }
  const tables: number[][] = curves.map((cv) => {
    const t = [0];
    let px = cv[0];
    let py = cv[1];
    for (let s = 1; s <= PATH_SEGMENTS; s++) {
      const u = s / PATH_SEGMENTS;
      const x = pathCubic(cv[0], cv[2], cv[4], cv[6], u);
      const y = pathCubic(cv[1], cv[3], cv[5], cv[7], u);
      t.push(t[s - 1] + Math.hypot(x - px, y - py));
      px = x;
      py = y;
    }
    return t;
  });
  const ends: number[] = [];
  if (att.constantSpeed || !att.lengths?.length) {
    let sum = 0;
    for (const t of tables) ends.push((sum += t[PATH_SEGMENTS]));
  } else {
    for (let i = 0; i < curveCount; i++) ends.push(att.lengths[i] ?? ends[i - 1] ?? 0);
  }
  const length = ends[ends.length - 1] ?? 0;
  if (length < 1e-4) return null;
  const evaluate = (i: number, u: number): [number, number, number] => {
    const cv = curves[i];
    const x = pathCubic(cv[0], cv[2], cv[4], cv[6], u);
    const y = pathCubic(cv[1], cv[3], cv[5], cv[7], u);
    const d = (p0: number, p1: number, p2: number, p3: number) =>
      3 * (1 - u) * (1 - u) * (p1 - p0) + 6 * (1 - u) * u * (p2 - p1) + 3 * u * u * (p3 - p2);
    let dx = d(cv[0], cv[2], cv[4], cv[6]);
    let dy = d(cv[1], cv[3], cv[5], cv[7]);
    if (Math.hypot(dx, dy) < 1e-6) {
      dx = cv[6] - cv[0];
      dy = cv[7] - cv[1];
    }
    return [x, y, (Math.atan2(dy, dx) * 180) / Math.PI];
  };
  const at = (dist: number): [number, number, number] => {
    if (att.closed) {
      dist %= length;
      if (dist < 0) dist += length;
    } else if (dist < 0) {
      const cv = curves[0];
      const ang = (Math.atan2(cv[3] - cv[1], cv[2] - cv[0]) * 180) / Math.PI;
      return [cv[0] + (Math.cos((ang * Math.PI) / 180) * dist), cv[1] + (Math.sin((ang * Math.PI) / 180) * dist), ang];
    } else if (dist > length) {
      const cv = curves[curves.length - 1];
      const ang = (Math.atan2(cv[7] - cv[5], cv[6] - cv[4]) * 180) / Math.PI;
      const over = dist - length;
      return [cv[6] + (Math.cos((ang * Math.PI) / 180) * over), cv[7] + (Math.sin((ang * Math.PI) / 180) * over), ang];
    }
    let i = 0;
    while (i < ends.length - 1 && dist > ends[i]) i++;
    const start = i > 0 ? ends[i - 1] : 0;
    const span = ends[i] - start;
    const f = span > 1e-6 ? (dist - start) / span : 0;
    if (!(att.constantSpeed || !att.lengths?.length)) return evaluate(i, f);
    const t = tables[i];
    const target = f * t[PATH_SEGMENTS];
    let s = 1;
    while (s < PATH_SEGMENTS && t[s] < target) s++;
    const segLen = t[s] - t[s - 1];
    const u = (s - 1 + (segLen > 1e-6 ? (target - t[s - 1]) / segLen : 0)) / PATH_SEGMENTS;
    return evaluate(i, u);
  };
  return { length, at };
}
