import { useCallback, useRef } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { Player } from '../../core/player';
import type { DbTextureAtlasData } from '../../core/types';
import { mergeSkeletonDoc } from '../../core/armatureEdit';
import { importImageIntoAtlas } from '../../core/assetImport';
import { encodeDbbin } from '../../core/export/dbbin';
import { serializeSpineAtlas } from '../../core/export/atlas';
import { serializeSpineSkeleton } from '../../core/export/spine';
import { exportSpine4 } from '../../core/export/spine4';
import { buildZip } from '../../core/export/zip';
import { decodeDbbin } from '../../core/parse/dbbinDecode';
import { serializeSkeletonData } from '../../core/parse/ske';
import { serializeDbproj, wrapSkeletonAsProject } from '../../core/project/dbproj';
import { pushRecent, type RecentEntry } from '../../core/project/settings';
import { assertWritable } from '../../core/readonlyGuard';
import { apply, IDENTITY, invert } from '../../core/runtime/math';
import { isSheetArmature } from '../../core/sheetEdit';
import { addSlot, slotData } from '../../core/slotEdit';
import type { ExportRequest } from '../exportFormats';
import { decodeImageFileInBrowser, decodePngInBrowser, encodePngInBrowser } from '../pngBrowser';
import {
  blobToDataUrl, directoryPicker, downloadBinary, downloadBlob, downloadJson,
  writeDirectoryFile, type OpenDocument, type WorkspaceSaveResult,
} from './appHelpers';

export interface UseExportAndImportParams {
  playerRef: MutableRefObject<Player | null>;
  activeDocId: string | null;
  atlasUrl: string | null;
  setAtlasUrl: Dispatch<SetStateAction<string | null>>;
  textureData: DbTextureAtlasData | null;
  setTextureData: Dispatch<SetStateAction<DbTextureAtlasData | null>>;
  setDocuments: Dispatch<SetStateAction<OpenDocument[]>>;
  projectRef: MutableRefObject<Record<string, unknown> | null>;
  projectNameRef: MutableRefObject<string>;
  workspaceRef: MutableRefObject<string>;
  fileInputRef: MutableRefObject<HTMLInputElement | null>;
  setSelectedBone: Dispatch<SetStateAction<string | null>>;
  setSelectedBones: Dispatch<SetStateAction<Set<string>>>;
  setSelectedSlot: Dispatch<SetStateAction<string | null>>;
  setSelectedSlots: Dispatch<SetStateAction<Set<string>>>;
  setModelVersion: Dispatch<SetStateAction<number>>;
  setRecents: Dispatch<SetStateAction<RecentEntry[]>>;
  pushHistory: (snapshotOverride?: string | null) => void;
  refresh: () => void;
  flash: (message: string, duration?: number) => void;
  setNotice: Dispatch<SetStateAction<string | null>>;
  postWorkspaceSave: (
    name: string,
    skeleton: unknown,
    texture: DbTextureAtlasData | null,
    imageUrl: string | null,
    overwrite: boolean,
  ) => Promise<WorkspaceSaveResult>;
  noticeSaveFailure: (result: Extract<WorkspaceSaveResult, { ok: false }>) => void;
  refreshAiProjects: () => Promise<void>;
  addSheetImage: (armatureName: string, image: string) => void;
}

export function useExportAndImport(params: UseExportAndImportParams) {
  const {
    playerRef, activeDocId, atlasUrl, setAtlasUrl, textureData, setTextureData,
    setDocuments, projectRef, projectNameRef, workspaceRef, fileInputRef,
    setSelectedBone, setSelectedBones, setSelectedSlot, setSelectedSlots,
    setModelVersion, setRecents, pushHistory, refresh, flash, setNotice,
    postWorkspaceSave, noticeSaveFailure, refreshAiProjects, addSheetImage,
  } = params;

  const assetInputRef = useRef<HTMLInputElement>(null);
  const assetTargetRef = useRef<'stage' | 'library'>('library');

  const openFileDialog = useCallback(() => fileInputRef.current?.click(), [fileInputRef]);

  const openAssetDialog = useCallback((target: 'stage' | 'library') => {
    assetTargetRef.current = target;
    assetInputRef.current?.click();
  }, []);

  const importAssetFiles = useCallback(async (files: FileList | null) => {
    if (!assertWritable('importAssetFiles')) return;
    const current = playerRef.current;
    const file = files?.[0];
    if (!current || !file) return;
    try {
      const target = assetTargetRef.current;
      const incoming = await decodePngInBrowser(new Uint8Array(await file.arrayBuffer()));
      let atlas = current.atlas;
      let baseRaster = null;
      if (atlas && atlasUrl) {
        baseRaster = await decodePngInBrowser(new Uint8Array(await (await fetch(atlasUrl)).arrayBuffer()));
      } else {
        atlas = null;
      }
      const result = importImageIntoAtlas({ atlas, baseRaster, raster: incoming, name: file.name });
      pushHistory();
      current.atlases[0] = result.atlas;
      setTextureData(result.json);
      const pngBlob = await encodePngInBrowser(result.page);
      setAtlasUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return URL.createObjectURL(pngBlob);
      });
      if (target === 'stage') {
        const bone = current.skeleton.bones[0]?.name ?? 'root';
        const slotName = addSlot(current, bone, result.name);
        if (slotName) {
          const armature = current.skeleton.armature;
          const slotEntry = armature.skin?.[0]?.slot.find((entry) => entry.name === slotName);
          slotEntry?.display.push({ name: result.name, path: result.name, type: 'image' });
          const slot = armature.slot.find((entry) => entry.name === slotName);
          if (slot) slot.displayIndex = 0;
          current.rebuildSkeleton();
        }
        flash(`已导入「${result.name}」到舞台（新建槽位 ${slotName ?? '-'}）`);
      } else {
        current.rebuildSkeleton();
        flash(`已导入「${result.name}」到资源库（图集切片 ${result.atlas.regions.length} 个）`);
      }
      setModelVersion((value) => value + 1);
      refresh();
    } catch (error) {
      setNotice(`导入资源失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }, [atlasUrl, flash, playerRef, pushHistory, refresh, setAtlasUrl, setModelVersion, setNotice, setTextureData]);

  const dropImageFilesOnStage = useCallback(async (files: File[], world: { x: number; y: number }) => {
    if (!assertWritable('dropImageFilesOnStage')) return;
    const current = playerRef.current;
    if (!current || !files.length) return;
    const armature = current.skeleton.armature;
    const isSheet = isSheetArmature(armature);
    const rootBone = armature.bone[0];
    if (!isSheet && !rootBone) { flash('这个工程没有骨骼，无法新建插槽'); return; }
    try {
      let atlas = current.atlas ?? null;
      let baseRaster = (atlas && atlasUrl)
        ? await decodeImageFileInBrowser(await (await fetch(atlasUrl)).blob())
        : null;
      if (!baseRaster) atlas = null;
      let lastJson: DbTextureAtlasData | null = null;
      let lastPage = baseRaster;
      const createdSlots: string[] = [];
      const addedRegions: string[] = [];
      if (!isSheet) pushHistory();
      const bone = !isSheet && rootBone ? current.skeleton.bones.find((entry) => entry.name === rootBone.name) : undefined;
      const toLocal = bone ? invert(bone.world) : IDENTITY;
      const rotation = bone ? -Math.atan2(bone.world[1], bone.world[0]) * 180 / Math.PI : 0;
      for (let i = 0; i < files.length; i++) {
        const incoming = await decodeImageFileInBrowser(files[i]);
        const result = importImageIntoAtlas({ atlas, baseRaster, raster: incoming, name: files[i].name });
        atlas = result.atlas;
        baseRaster = result.page;
        lastJson = result.json;
        lastPage = result.page;
        addedRegions.push(result.name);
        if (!isSheet && rootBone) {
          const slotName = addSlot(current, rootBone.name, result.name);
          if (slotName) {
            const [lx, ly] = apply(toLocal, world.x + i * 20, world.y + i * 20);
            const skinSlot = armature.skin?.[0]?.slot.find((entry) => entry.name === slotName);
            skinSlot?.display.push({
              name: result.name, path: result.name, type: 'image',
              transform: { x: lx, y: ly, skX: rotation, skY: rotation },
            });
            const slot = slotData(armature, slotName);
            if (slot) slot.displayIndex = 0;
            createdSlots.push(slotName);
          }
        }
      }
      if (!atlas || !lastJson || !lastPage) return;
      current.atlases[0] = atlas;
      setTextureData(lastJson);
      const pngBlob = await encodePngInBrowser(lastPage);
      const nextUrl = URL.createObjectURL(pngBlob);
      setAtlasUrl((prev) => {
        if (prev?.startsWith('blob:')) URL.revokeObjectURL(prev);
        return nextUrl;
      });
      setDocuments((prev) => prev.map((entry) => (
        entry.id === activeDocId ? { ...entry, atlasUrl: nextUrl, texture: lastJson } : entry
      )));
      if (isSheet) {
        for (const region of addedRegions) addSheetImage(armature.name, region);
        flash(`已拖入 ${addedRegions.length} 张图片到序列帧「${armature.name}」`);
        return;
      }
      current.rebuildSkeleton();
      const lastSlot = createdSlots[createdSlots.length - 1] ?? null;
      if (lastSlot) {
        setSelectedSlot(lastSlot);
        setSelectedSlots(new Set(createdSlots));
        setSelectedBone(null);
        setSelectedBones(new Set());
      }
      setModelVersion((value) => value + 1);
      refresh();
      flash(createdSlots.length === 1
        ? `已拖入「${addedRegions[0]}」到舞台（新建插槽 ${createdSlots[0]}）`
        : `已拖入 ${createdSlots.length} 张图片到舞台（新建插槽 ${createdSlots.join('、')}）`);
    } catch (error) {
      setNotice(`拖入图片失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }, [activeDocId, addSheetImage, atlasUrl, flash, playerRef, pushHistory, refresh, setAtlasUrl, setDocuments, setModelVersion, setNotice, setSelectedBone, setSelectedBones, setSelectedSlot, setSelectedSlots, setTextureData]);

  const importDataIntoProject = useCallback(async (files: FileList | null) => {
    if (!assertWritable('importDataIntoProject')) return;
    const current = playerRef.current;
    const file = files?.[0];
    if (!current || !file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const parsed = /\.dbbin$/i.test(file.name)
        ? decodeDbbin(bytes).json
        : JSON.parse(new TextDecoder().decode(bytes));
      pushHistory();
      const added = mergeSkeletonDoc(current.doc, parsed);
      if (added.length === 0) {
        setNotice('导入数据到项目：这份文件里没有元件');
        return;
      }
      current.setArmature(added[0]);
      setSelectedBone(null);
      setSelectedSlot(null);
      setModelVersion((value) => value + 1);
      refresh();
      flash(`已导入 ${added.length} 个元件：${added.slice(0, 3).join('、')}${added.length > 3 ? '…' : ''}`);
    } catch (error) {
      setNotice(`导入数据到项目失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }, [flash, playerRef, pushHistory, refresh, setModelVersion, setNotice, setSelectedBone, setSelectedSlot]);

  const runExport = useCallback(async (request: ExportRequest): Promise<boolean> => {
    if (!assertWritable('runExport')) return false;
    const current = playerRef.current;
    if (!current) return false;
    const { name, type } = request;
    const atlas = current.atlas;
    const files: Array<{ name: string; blob: Blob }> = [];
    const json = (text: string) => new Blob([text], { type: 'application/json' });
    try {
      const png = request.texture && atlasUrl ? await fetch(atlasUrl).then((response) => response.blob()) : null;
      if (type === 'spine' && (request.version ?? '4.2') !== '3.6.52') {
        const doc = JSON.parse(serializeSkeletonData(current.doc));
        let tex = textureData ? { ...textureData, imagePath: `${name}.png` } : null;
        if (tex && png && !(tex.width && tex.height)) {
          const bitmap = await createImageBitmap(png);
          tex = { ...tex, width: bitmap.width, height: bitmap.height };
        }
        const result = exportSpine4(doc, {
          armature: current.skeleton.armature.name, version: request.version === '4.1' ? '4.1' : '4.2', texture: tex, images: './',
        });
        if (request.data) files.push({ name: `${name}.json`, blob: json(JSON.stringify(result.json)) });
        if (png && tex) {
          files.push({ name: `${name}.atlas`, blob: new Blob([result.atlas], { type: 'text/plain' }) });
          files.push({ name: `${name}.png`, blob: png });
        }
      } else if (type === 'spine') {
        if (request.data) {
          const armature = current.skeleton.armature;
          const spine = serializeSpineSkeleton({ armature: [armature] } as never, {
            regionOf: (path) => {
              const region = atlas?.byName.get(path) ?? atlas?.regions.find((entry) => entry.name === path);
              return region ? { width: region.width, height: region.height } : null;
            },
          });
          files.push({ name: `${name}.json`, blob: json(JSON.stringify(spine.spines[0])) });
        }
        if (png && atlas) {
          const bitmap = atlas.width > 0 && atlas.height > 0 ? null : await createImageBitmap(png);
          const packed = {
            width: bitmap?.width ?? atlas.width,
            height: bitmap?.height ?? atlas.height,
            placements: atlas.regions.map((region) => ({
              name: region.name, x: region.x, y: region.y, width: region.width, height: region.height,
              frameWidth: region.frameWidth, frameHeight: region.frameHeight, frameX: region.frameX, frameY: region.frameY,
            })),
          };
          files.push({ name: `${name}.atlas`, blob: new Blob([serializeSpineAtlas(packed, `${name}.png`)], { type: 'text/plain' }) });
          files.push({ name: `${name}.png`, blob: png });
        }
      } else {
        if (request.data) {
          const text = serializeSkeletonData(current.doc);
          if (type === 'dbbin') {
            const bytes = encodeDbbin(JSON.parse(text));
            files.push({ name: `${name}_ske.dbbin`, blob: new Blob([bytes as unknown as BlobPart], { type: 'application/octet-stream' }) });
          } else {
            files.push({ name: `${name}_ske.json`, blob: json(text) });
          }
        }
        if (png) {
          const tex = textureData ? { ...textureData, imagePath: `${name}_tex.png` } : null;
          if (tex) files.push({ name: `${name}_tex.json`, blob: json(JSON.stringify(tex, null, 1)) });
          files.push({ name: `${name}_tex.png`, blob: png });
        }
      }
    } catch (error) {
      setNotice(`导出失败：${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
    if (files.length === 0) {
      setNotice('导出失败：没有可生成的文件');
      return false;
    }
    let output = files;
    if (request.zip) {
      const entries = await Promise.all(files.map(async (file) => ({ name: file.name, data: new Uint8Array(await file.blob.arrayBuffer()) })));
      output = [{ name: `${name}.zip`, blob: new Blob([buildZip(entries) as unknown as BlobPart], { type: 'application/zip' }) }];
    }
    if (request.toDirectory) {
      const pick = directoryPicker();
      if (!pick) {
        setNotice('当前浏览器不支持选择导出目录（需要 Chrome 的 File System Access API）；请改用「浏览器下载」。');
        return false;
      }
      try {
        const dir = await pick();
        for (const file of output) await writeDirectoryFile(dir, file.name, file.blob);
      } catch (error) {
        if ((error as { name?: string })?.name === 'AbortError') return false;
        setNotice(`导出到目录失败：${error instanceof Error ? error.message : String(error)}`);
        return false;
      }
    } else {
      for (const file of output) downloadBlob(file.blob, file.name);
    }
    flash(`已导出：${output.map((file) => file.name).join(' / ')}`);
    return true;
  }, [atlasUrl, flash, playerRef, setNotice, textureData]);

  const saveProject = useCallback((asNew = false) => {
    if (!assertWritable('saveProject')) return;
    const current = playerRef.current;
    if (!current) {
      setNotice('保存失败：当前没有打开的工程');
      return;
    }
    const workspace = workspaceRef.current;
    if (workspace && !asNew) {
      void (async () => {
        try {
          const skeleton = JSON.parse(serializeSkeletonData(current.doc)) as Record<string, unknown>;
          const saved = await postWorkspaceSave(workspace, skeleton, textureData, atlasUrl, true);
          if (!saved.ok) { noticeSaveFailure(saved); return; }
          flash(`已保存到项目 ${workspace}`);
        } catch (error) {
          setNotice(`保存到项目失败：${error instanceof Error ? error.message : String(error)}`);
        }
      })();
      return;
    }
    try {
      const doc = JSON.parse(serializeSkeletonData(current.doc)) as Record<string, unknown>;
      const existing = projectRef.current;
      const project = existing && !asNew
        ? { ...existing, dragonBones: { ...doc, armature: doc.armature } }
        : (wrapSkeletonAsProject(doc) as unknown as Record<string, unknown>);
      const bytes = serializeDbproj(project, true);
      const armatures = (doc.armature ?? []) as Array<{ name?: string }>;
      const base = (asNew ? '' : projectNameRef.current) || armatures[0]?.name || 'project';
      downloadBinary(bytes, `${base}.dbproj`);
      projectRef.current = project;
      if (!asNew) projectNameRef.current = base;
      flash(`已保存 ${base}.dbproj（${Math.max(1, Math.round(bytes.length / 1024))} KB，JSON 形态；DragonBones 可直接打开）`);
    } catch (error) {
      setNotice(`保存 .dbproj 失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }, [atlasUrl, flash, noticeSaveFailure, playerRef, postWorkspaceSave, projectNameRef, projectRef, setNotice, textureData, workspaceRef]);

  const saveProjectAs = useCallback(() => {
    const current = playerRef.current;
    if (!current) {
      setNotice('另存为失败：当前没有打开的工程');
      return;
    }
    const workspace = workspaceRef.current;
    const suggested = workspace || projectNameRef.current || current.skeleton.armature.name || 'project';
    const input = window.prompt(workspace ? '另存为新项目（工程名，保存到 projects/）' : '项目另存为（文件名，不含扩展名）', suggested);
    if (!input || !input.trim()) return;
    const name = input.trim();
    if (workspace) {
      void (async () => {
        try {
          const skeleton = JSON.parse(serializeSkeletonData(current.doc)) as Record<string, unknown>;
          const saved = await postWorkspaceSave(name, skeleton, textureData, atlasUrl, false);
          if (!saved.ok) { noticeSaveFailure(saved); return; }
          workspaceRef.current = name;
          projectNameRef.current = name;
          setDocuments((prev) => prev.map((doc) => (doc.id === activeDocId ? { ...doc, workspaceName: name, projectName: name, name } : doc)));
          await refreshAiProjects();
          setRecents(pushRecent(window.localStorage, { kind: 'workspace', name }));
          flash(`已另存为项目 ${name}`);
        } catch (error) {
          setNotice(`另存为项目失败：${error instanceof Error ? error.message : String(error)}`);
        }
      })();
      return;
    }
    projectNameRef.current = name;
    saveProject(false);
  }, [activeDocId, atlasUrl, flash, noticeSaveFailure, playerRef, postWorkspaceSave, projectNameRef, refreshAiProjects, saveProject, setDocuments, setNotice, setRecents, textureData, workspaceRef]);

  const exportProject = useCallback(async () => {
    if (!assertWritable('exportProject')) return;
    const current = playerRef.current;
    if (!current) return;
    const imagePath = textureData?.imagePath ?? current.atlas?.imagePath ?? 'atlas.png';
    const images: Record<string, string> = {};
    if (atlasUrl) {
      const dataUrl = await blobToDataUrl(atlasUrl);
      if (dataUrl) images[imagePath] = dataUrl;
    }
    downloadJson({
      format: 'bone-studio-project',
      formatVersion: 1,
      skeleton: current.doc.raw,
      textures: textureData ? [textureData] : [],
      images,
    }, `${current.skeleton.armature.name || 'project'}.bonestudio.json`);
    flash('已导出 BoneStudio 工程文件（含骨架、图集与贴图）');
  }, [atlasUrl, flash, playerRef, textureData]);

  return {
    assetInputRef,
    openFileDialog,
    openAssetDialog,
    importAssetFiles,
    dropImageFilesOnStage,
    importDataIntoProject,
    runExport,
    saveProject,
    saveProjectAs,
    exportProject,
  };
}
