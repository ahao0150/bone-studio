import { normalizeSpineSkins } from './spineCommon';
import type { SpineFeature, SpineInput } from './spineSource';
import type { RuntimeConstraint, SpineRuntime } from './spineRuntimeTypes';

export function inspectSpineFeatures(runtime: SpineRuntime, input: SpineInput): Set<SpineFeature> {
  const { data } = runtime;
  const features = new Set<SpineFeature>();
  const is = (value: object, type: string) => runtime.is(value, type);
  if (data.bones.some((bone) => bone.skinRequired) || data.skins.some((skin) => skin.bones.length || skin.constraints?.length)) features.add('skin');
  if (data.bones.some((bone) => (bone.setupPose?.inherit ?? bone.inherit ?? bone.transformMode ?? 0) > 1)) features.add('inherit');
  if (data.slots.some((slot) => (slot.setupPose ?? slot).darkColor)) features.add('tint');
  if (data.slots.some((slot) => slot.visible === false)) features.add('visibility');
  if (data.events.some((event) => {
    const values = event.setupPose ?? event;
    return values.intValue || values.floatValue || values.stringValue || event.audioPath;
  })) features.add('eventData');

  const ik = [...(data.ikConstraints ?? [])];
  if (data.transformConstraints?.length) features.add('transform');
  if (data.pathConstraints?.length) features.add('path');
  if (data.physicsConstraints?.length) features.add('physics');
  for (const constraint of data.constraints ?? []) {
    if (is(constraint, 'IkConstraintData')) ik.push(constraint);
    else if (is(constraint, 'TransformConstraintData')) features.add('transform');
    else if (is(constraint, 'PathConstraintData')) features.add('path');
    else if (is(constraint, 'PhysicsConstraintData')) features.add('physics');
    else if (is(constraint, 'SliderData')) features.add('slider');
    else features.add('unknown');
  }
  const hasExtraIk = (c: RuntimeConstraint) => c.softness || c.compress || c.stretch || c.uniform || c.scaleY;
  if (ik.some((c) => c.skinRequired || hasExtraIk(c.setupPose ?? c))) features.add('ik');

  for (const skin of data.skins) for (const { attachment: a } of skin.getAttachments()) {
    if (is(a, 'ClippingAttachment')) features.add('clipping');
    if (is(a, 'PathAttachment')) features.add('path');
    if (is(a, 'PointAttachment')) features.add('point');
    if (is(a, 'BoundingBoxAttachment') && a.bones) features.add('weightedBind');
    if (a.getParentMesh?.() || a.getSourceMesh?.()) features.add('linkedMesh');
    if (a.sequence && (a.sequence.hasPathSuffix?.() ?? true)) features.add('sequence');
    if ((is(a, 'RegionAttachment') || is(a, 'MeshAttachment')) && a.color && Object.values(a.color).some((channel) => channel !== 1)) {
      features.add('attachmentColor');
    }
  }

  for (const animation of data.animations) for (const track of animation.timelines) {
    if (is(track, 'InheritTimeline')) features.add('inherit');
    if (is(track, 'DrawOrderFolderTimeline')) features.add('drawOrderFolder');
    if (is(track, 'SequenceTimeline')) features.add('sequence');
    if (is(track, 'TwoColorTimeline') || is(track, 'RGBA2Timeline') || is(track, 'RGB2Timeline')) features.add('tint');
    if (track.events?.some((event) => event.intValue || event.floatValue || event.stringValue)) features.add('eventData');
    if (is(track, 'DeformTimeline') && (track.getAttachment?.() ?? track.attachment)?.bones) features.add('weightedDeform');
  }
  if (!(input instanceof Uint8Array)) {
    const known = new Set(['region', 'mesh', 'linkedmesh', 'clipping', 'path', 'point', 'boundingbox']);
    for (const skin of normalizeSpineSkins(input.skins)) for (const slot of Object.values(skin.attachments ?? {})) {
      if (Object.values(slot).some((attachment) => !known.has(attachment.type ?? 'region'))) features.add('unknown');
    }
    const types = new Set(['ik', 'transform', 'path', 'physics', 'slider']);
    const constraints = (input as { constraints?: Array<{ type: string }> }).constraints;
    if (constraints?.some((constraint) => !types.has(constraint.type))) features.add('unknown');
    const channels = new Set(['bones', 'slots', ...types, 'deform', 'attachments', 'drawOrder', 'draworder', 'drawOrderFolder', 'events']);
    for (const animation of Object.values(input.animations ?? {})) {
      const a = animation as { ik?: Record<string, RuntimeConstraint[]> };
      if (Object.keys(a).some((channel) => !channels.has(channel))) features.add('unknown');
      if (Object.values(a.ik ?? {}).some((keys) => keys.some(hasExtraIk))) features.add('ik');
    }
  }
  return features;
}
