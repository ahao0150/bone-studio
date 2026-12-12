import { useCallback, useRef } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { Player } from '../../core/player';
import type { DbArmatureData, DbTextureAtlasData } from '../../core/types';
import { mergeSkeletonDoc } from '../../core/armatureEdit';
import { importImageIntoAtlas } from '../../core/assetImport';
import { beginAtlasHistory, recordAtlasVersion } from '../../core/atlasHistory';
import { snapshotArmature } from '../../core/editing';
import { encodeDbbin } from '../../core/export/dbbin';
import { serializeSpineAtlas } from '../../core/export/atlas';
import { serializeSpineSkeleton } from '../../core/export/spine';
import { exportSpineAsset } from '../../core/export/spineAsset';
import { assertDragonBonesExport, serializeDragonBonesExport, type SpineVersion } from '../../core/import/spineSource';
import { buildZip } from '../../core/export/zip';
import { serializeSkeletonData } from '../../core/parse/ske';
import { parseTextureAtlas, type TextureAtlas } from '../../core/parse/texture';
import { coverKey } from '../../core/project/covers';
import { buildDbprojForSave, serializeDbproj } from '../../core/project/dbproj';
import type { RecentInput } from '../../core/project/settings';
import { getDesktopBridge } from './desktopBridge';
import { assertWritable } from '../../core/readonlyGuard';
import { apply, IDENTITY, invert } from '../../core/runtime/math';
import { isSheetArmature } from '../../core/sheetEdit';
import { addSlot, addSpineSlots, slotData } from '../../core/slotEdit';
import type { ExportRequest } from '../exportFormats';
import type { ImportDataCommit } from '../ImportDataDialog';
import { validateFileBaseName, validateWorkspaceProjectName, type PromptRequest } from '../PromptDialog';
import { inheritLibraryGroups, loadDbprojLibraryFiles, loadImportPackage, loadLibraryAssets, mergeIncomingTextureAtlas } from '../packageImport';
import { ACCEPT_IMPORT_ASSET, buildAccept, FILE_EXTENSIONS } from '../fileTypes';
import { decodeImageFileInBrowser, encodePngInBrowser } from '../pngBrowser';
import {
  blobToDataUrl, computeDocumentSignature, directoryPicker, downloadBinary, downloadBlob, downloadJson, historyTopSig,
  writeDirectoryFile, type OpenDocument, type PendingLoad, type WorkspaceSaveResult,
} from './appHelpers';

function placeSpineImages(player: Player, atlas: TextureAtlas, names: string[], world?: { x: number; y: number }): string[] {
  const bone = player.skeleton.bones[0];
  if (!bone) throw new Error('请先创建一根骨骼');
  const local = invert(bone.world);
  const rotation = -Math.atan2(bone.world[1], bone.world[0]) * 180 / Math.PI;
  const requests = names.map((name, index) => {
    const region = atlas.byName.get(name);
    if (!region) throw new Error(`找不到图集切片 ${name}`);
    if (!world) return { name, region };
    const [x, y] = apply(local, world.x + index * 20, world.y + index * 20);
    return { name, region, transform: { x, y, skX: rotation, skY: rotation } };
  });
  const created = addSpineSlots(player, bone.name, requests);
  if (created.length !== names.length) throw new Error('新插槽未能写入 Spine 源数据');
  return created;
}

export interface UseExportAndImportParams {
  playerRef: MutableRefObject<Player | null>;
  documents: OpenDocument[];
  activeDocId: string | null;
  atlasUrl: string | null;
  setAtlasUrl: Dispatch<SetStateAction<string | null>>;
  textureData: DbTextureAtlasData | null;
  setTextureData: Dispatch<SetStateAction<DbTextureAtlasData | null>>;
  setDocuments: Dispatch<SetStateAction<OpenDocument[]>>;
  pending: MutableRefObject<PendingLoad>;
  coverTargetRef: MutableRefObject<string | null>;
  projectRef: MutableRefObject<Record<string, unknown> | null>;
  projectNameRef: MutableRefObject<string>;
  workspaceRef: MutableRefObject<string>;
  externalPathRef: MutableRefObject<string>;
  fileInputRef: MutableRefObject<HTMLInputElement | null>;
  folderInputRef: MutableRefObject<HTMLInputElement | null>;
  setSelectedBone: Dispatch<SetStateAction<string | null>>;
  setSelectedBones: Dispatch<SetStateAction<Set<string>>>;
  setSelectedSlot: Dispatch<SetStateAction<string | null>>;
  setSelectedSlots: Dispatch<SetStateAction<Set<string>>>;
  setModelVersion: Dispatch<SetStateAction<number>>;
  recordRecent: (entry: RecentInput) => void;
  openExternalFromDisk: (req: { paths?: string[]; dirPath?: string }) => Promise<{ ok: boolean }>;
  buildPlayer: (next: PendingLoad) => void;
  pushHistory: (snapshotOverride?: string | null) => void;
  refresh: () => void;
  flash: (message: string, duration?: number) => void;
  setNotice: Dispatch<SetStateAction<string | null>>;
  setPromptAsk: Dispatch<SetStateAction<PromptRequest | null>>;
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
  setLibraryHighlight: Dispatch<SetStateAction<string | null>>;
  setLibraryNode: Dispatch<SetStateAction<string | null>>;
}

export function useExportAndImport(params: UseExportAndImportParams) {
  const {
    playerRef, documents, activeDocId, atlasUrl, setAtlasUrl, textureData, setTextureData,
    setDocuments, pending, coverTargetRef, projectRef, projectNameRef, workspaceRef, externalPathRef,
    fileInputRef, folderInputRef,
    setSelectedBone, setSelectedBones, setSelectedSlot, setSelectedSlots,
    setModelVersion, recordRecent, openExternalFromDisk, buildPlayer, pushHistory, refresh, flash, setNotice, setPromptAsk,
    postWorkspaceSave, noticeSaveFailure, refreshAiProjects, addSheetImage, setLibraryHighlight, setLibraryNode,
  } = params;

  const assetInputRef = useRef<HTMLInputElement>(null);
  const assetTargetRef = useRef<'stage' | 'library'>('library');
  const folderModeRef = useRef<'open' | 'attach-library'>('open');

  const replaceActiveAtlasUrl = useCallback((nextUrl: string, nextTexture: DbTextureAtlasData) => {
    const current = playerRef.current;
    if (current?.atlas) recordAtlasVersion(current, current.atlas, nextTexture, nextUrl);
    const sharedByOther = documents.some((doc) => doc.id !== activeDocId && doc.atlasUrl === atlasUrl);
    setAtlasUrl((prev) => {
      if (prev && prev !== nextUrl && prev.startsWith('blob:') && !sharedByOther) {
        URL.revokeObjectURL(prev);
      }
      return nextUrl;
    });
    setTextureData(nextTexture);
    setDocuments((prev) => prev.map((entry) => (
      entry.id === activeDocId ? { ...entry, atlasUrl: nextUrl, texture: nextTexture } : entry
    )));
  }, [activeDocId, atlasUrl, documents, playerRef, setAtlasUrl, setDocuments, setTextureData]);

  const openFileDialog = useCallback(() => {
    const bridge = getDesktopBridge();
    if (bridge) {
      void bridge.openProjectFiles().then((paths) => {
        if (paths && paths.length > 0) {
          void openExternalFromDisk({ paths }).then((res) => {
            if (!res.ok) setNotice('打开所选项目文件失败');
          });
        }
      });
      return;
    }
    fileInputRef.current?.click();
  }, [fileInputRef, openExternalFromDisk, setNotice]);

  const openFolderDialog = useCallback(() => {
    const bridge = getDesktopBridge();
    if (bridge) {
      void bridge.openProjectFolder().then((dirPath) => {
        if (dirPath) {
          void openExternalFromDisk({ dirPath }).then((res) => {
            if (!res.ok) setNotice('所选文件夹中没有可识别的骨骼工程或动画数据');
          });
        }
      });
      return;
    }
    folderModeRef.current = 'open';
    folderInputRef.current?.click();
  }, [folderInputRef, openExternalFromDisk, setNotice]);

  const openLibraryFolderDialog = useCallback(() => {
    folderModeRef.current = 'attach-library';
    folderInputRef.current?.click();
  }, [folderInputRef]);

  const attachLibraryFiles = useCallback(async (files: FileList | File[] | null) => {
    if (!assertWritable('attachLibraryFiles')) return;
    const current = playerRef.current;
    const list = files ? Array.from(files) : [];
    if (!current || list.length === 0) return;
    try {
      const loaded = await loadDbprojLibraryFiles(
        list,
        current.doc.raw as unknown as Record<string, unknown>,
        projectRef.current,
        projectNameRef.current || current.doc.name || 'project',
      );
      if (!loaded || !loaded.imageUrl) {
        setNotice('所选文件夹中未找到纹理图集（texture.json / *_tex.json）或 PNG 贴图');
        return;
      }
      current.atlases[0] = parseTextureAtlas(loaded.texture);
      replaceActiveAtlasUrl(loaded.imageUrl, loaded.texture);
      current.rebuildSkeleton();
      current.applyPose();
      setModelVersion((value) => value + 1);
      refresh();
      setNotice(null);
      flash(`已加载贴图（${loaded.regionCount} 个切片）`);
    } catch (error) {
      setNotice(`加载贴图失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }, [flash, playerRef, projectNameRef, projectRef, refresh, replaceActiveAtlasUrl, setModelVersion, setNotice]);

  const handleFolderInputFiles = useCallback(async (
    files: FileList | null,
    onOpenFiles: (files: FileList | File[] | null) => Promise<void>,
  ) => {
    if (!files || files.length === 0) return;
    if (folderModeRef.current === 'attach-library') {
      folderModeRef.current = 'open';
      await attachLibraryFiles(files);
      return;
    }
    await onOpenFiles(files);
  }, [attachLibraryFiles]);

  const openAssetDialog = useCallback((target: 'stage' | 'library') => {
    assetTargetRef.current = target;
    const input = assetInputRef.current;
    if (!input) return;
    input.accept = target === 'library'
      ? buildAccept([...FILE_EXTENSIONS.image, ...FILE_EXTENSIONS.texture])
      : ACCEPT_IMPORT_ASSET;
    input.click();
  }, []);

  const importAssetFiles = useCallback(async (files: FileList | File[] | null, targetOverride?: 'stage' | 'library') => {
    if (!assertWritable('importAssetFiles')) return;
    const current = playerRef.current;
    const list = files ? Array.from(files) : [];
    if (!current || list.length === 0) return;
    try {
      const target = targetOverride ?? assetTargetRef.current;
      const armature = current.skeleton.armature;
      const isSheet = isSheetArmature(armature);
      const spineStage = target === 'stage' && current.nativeSpine;
      if (spineStage && armature.spineSource?.format === 'skel') { flash('请打开同版本 Spine JSON 后导入图片'); return; }
      const initialAtlas = current.atlas;
      let atlas = current.atlas ?? null;
      const originalPng = atlas && atlasUrl ? await (await fetch(atlasUrl)).blob() : null;
      if (target === 'library') {
        if (initialAtlas?.regions.length && (!textureData || !originalPng)) {
          throw new Error('请先补齐原图集的图片，再导入新资源');
        }
        const base = textureData && originalPng ? { data: textureData, image: originalPng } : null;
        const { texture, imageBlob, added } = await loadLibraryAssets(list, base);
        if (playerRef.current !== current || current.skeleton.armature !== armature || !assertWritable('importAssetFiles')) return;
        if (current.atlas !== initialAtlas) throw new Error('图集已更新，请重新导入资源');
        if (base && initialAtlas) beginAtlasHistory(current, initialAtlas, base.data, base.image);
        pushHistory();
        current.atlases[0] = parseTextureAtlas(texture);
        replaceActiveAtlasUrl(URL.createObjectURL(imageBlob), texture);
        current.rebuildSkeleton();
        const last = added[added.length - 1];
        setLibraryHighlight(last);
        setLibraryNode(`img:${armature.name}:${last}`);
        setModelVersion((value) => value + 1);
        refresh();
        setNotice(null);
        const summary = added.length === 1 ? `「${last}」` : `${added.length} 个切片`;
        flash(`已导入${summary}到资源库（图集切片 ${texture.SubTexture.length} 个）`);
        return;
      }
      let baseRaster = originalPng ? await decodeImageFileInBrowser(originalPng) : null;
      if (!baseRaster) atlas = null;
      let lastJson: DbTextureAtlasData | null = null;
      let lastPage = baseRaster;
      const addedRegions: string[] = [];
      const createdSlots: string[] = [];

      if (!isSheet && !spineStage) {
        if (!armature.skin || armature.skin.length === 0) armature.skin = [{ name: '', slot: [] }];
      }
      if (!spineStage) pushHistory();
      for (const file of list) {
        const incoming = await decodeImageFileInBrowser(file);
        const result = importImageIntoAtlas({ atlas, baseRaster, raster: incoming, name: file.name,
          basePremultiplied: atlas === initialAtlas && textureData?.pma });
        atlas = result.atlas;
        baseRaster = result.page;
        lastJson = result.json;
        lastPage = result.page;
        addedRegions.push(result.name);
        if (!isSheet && !spineStage) {
          const bone = current.skeleton.bones[0]?.name ?? armature.bone[0]?.name;
          if (bone) {
            const slotName = addSlot(current, bone, result.name);
            if (slotName) {
              const skinSlot = armature.skin?.[0]?.slot.find((entry) => entry.name === slotName);
              skinSlot?.display.push({ name: result.name, path: result.name, type: 'image' });
              const slot = slotData(armature, slotName);
              if (slot) slot.displayIndex = 0;
              createdSlots.push(slotName);
            }
          }
        }
      }
      if (!atlas || !lastJson || !lastPage) return;
      const pngBlob = await encodePngInBrowser(lastPage);
      if (playerRef.current !== current || current.skeleton.armature !== armature) return;
      if (spineStage) {
        if (current.atlas !== initialAtlas) throw new Error('图集已更新，请重新导入图片');
        if (initialAtlas && textureData && originalPng) beginAtlasHistory(current, initialAtlas, textureData, originalPng);
        const before = snapshotArmature(current);
        createdSlots.push(...placeSpineImages(current, atlas, addedRegions));
        pushHistory(before);
      }
      current.atlases[0] = atlas;
      const nextUrl = URL.createObjectURL(pngBlob);
      inheritLibraryGroups(lastJson, textureData);
      replaceActiveAtlasUrl(nextUrl, lastJson);
      const lastRegion = addedRegions[addedRegions.length - 1];
      if (lastRegion) {
        setLibraryHighlight(lastRegion);
        setLibraryNode(`img:${armature.name}:${lastRegion}`);
      }
      if (isSheet) {
        for (const region of addedRegions) addSheetImage(armature.name, region);
        flash(`已导入 ${addedRegions.length} 张图片到序列帧「${armature.name}」`);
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
      flash(createdSlots.length === 1
        ? `已导入「${addedRegions[0]}」到舞台（新建槽位 ${createdSlots[0]}）`
        : `已导入 ${addedRegions.length} 张图片到舞台（新建槽位 ${createdSlots.length} 个）`);
      setModelVersion((value) => value + 1);
      refresh();
    } catch (error) {
      setNotice(`导入资源失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }, [
    addSheetImage, atlasUrl, flash, playerRef, pushHistory, refresh, replaceActiveAtlasUrl,
    setLibraryHighlight, setLibraryNode,
    setModelVersion, setNotice, setSelectedBone, setSelectedBones, setSelectedSlot, setSelectedSlots, textureData,
  ]);

  const dropImageFilesOnStage = useCallback(async (files: File[], world: { x: number; y: number }) => {
    if (!assertWritable('dropImageFilesOnStage')) return;
    const current = playerRef.current;
    if (!current || !files.length) return;
    const armature = current.skeleton.armature;
    const isSheet = isSheetArmature(armature);
    const rootBone = armature.bone[0];
    const spineStage = current.nativeSpine;
    if (armature.spineSource?.format === 'skel') { flash('请打开同版本 Spine JSON 后拖入图片'); return; }
    if (!isSheet && !rootBone) { flash('这个工程没有骨骼，无法新建插槽'); return; }
    try {
      const initialAtlas = current.atlas;
      let atlas = current.atlas ?? null;
      const originalPng = atlas && atlasUrl ? await (await fetch(atlasUrl)).blob() : null;
      let baseRaster = originalPng ? await decodeImageFileInBrowser(originalPng) : null;
      if (!baseRaster) atlas = null;
      let lastJson: DbTextureAtlasData | null = null;
      let lastPage = baseRaster;
      const createdSlots: string[] = [];
      const addedRegions: string[] = [];
      if (!isSheet && !spineStage) {
        if (!armature.skin || armature.skin.length === 0) armature.skin = [{ name: '', slot: [] }];
        pushHistory();
      }
      const bone = !isSheet && rootBone ? current.skeleton.bones.find((entry) => entry.name === rootBone.name) : undefined;
      const toLocal = bone ? invert(bone.world) : IDENTITY;
      const rotation = bone ? -Math.atan2(bone.world[1], bone.world[0]) * 180 / Math.PI : 0;
      for (let i = 0; i < files.length; i++) {
        const incoming = await decodeImageFileInBrowser(files[i]);
        const result = importImageIntoAtlas({ atlas, baseRaster, raster: incoming, name: files[i].name,
          basePremultiplied: atlas === initialAtlas && textureData?.pma });
        atlas = result.atlas;
        baseRaster = result.page;
        lastJson = result.json;
        lastPage = result.page;
        addedRegions.push(result.name);
        if (!isSheet && rootBone && !spineStage) {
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
      const pngBlob = await encodePngInBrowser(lastPage);
      if (playerRef.current !== current || current.skeleton.armature !== armature) return;
      if (spineStage) {
        if (current.atlas !== initialAtlas) throw new Error('图集已更新，请重新拖入图片');
        if (initialAtlas && textureData && originalPng) beginAtlasHistory(current, initialAtlas, textureData, originalPng);
        const before = snapshotArmature(current);
        createdSlots.push(...placeSpineImages(current, atlas, addedRegions, world));
        pushHistory(before);
      }
      current.atlases[0] = atlas;
      const nextUrl = URL.createObjectURL(pngBlob);
      inheritLibraryGroups(lastJson, textureData);
      replaceActiveAtlasUrl(nextUrl, lastJson);
      const lastRegion = addedRegions[addedRegions.length - 1];
      if (lastRegion) {
        setLibraryHighlight(lastRegion);
        setLibraryNode(`img:${armature.name}:${lastRegion}`);
      }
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
  }, [
    addSheetImage, atlasUrl, flash, playerRef, pushHistory, refresh, replaceActiveAtlasUrl,
    setLibraryHighlight, setLibraryNode,
    setModelVersion, setNotice, setSelectedBone, setSelectedBones, setSelectedSlot, setSelectedSlots, textureData,
  ]);

  const importDataCommit = useCallback(async (
    commit: ImportDataCommit,
    onProgress: (text: string) => void,
  ): Promise<boolean> => {
    if (!assertWritable('importDataCommit')) return false;
    const loaded = await loadImportPackage(commit.files, {
      onProgress: (done, total) => onProgress(`正在烘焙 Spine 动画 ${done}/${total}…`),
    });

    if (commit.mode === 'new' || !playerRef.current) {
      const next: PendingLoad = {
        skeleton: loaded.skeleton,
        texture: loaded.texture ?? undefined,
        imageUrl: loaded.imageUrl ?? undefined,
        project: loaded.project,
        projectName: loaded.projectName,
        source: loaded.source,
      };
      pending.current = next;
      if (loaded.projectName) {
        const bridge = getDesktopBridge();
        const diskPath = bridge?.getPathForFile && commit.files[0] ? bridge.getPathForFile(commit.files[0]) : '';
        recordRecent({
          kind: 'file',
          name: loaded.projectName,
          filePath: diskPath || undefined,
          paths: diskPath ? commit.files.map((f) => bridge!.getPathForFile!(f)).filter(Boolean) : undefined,
          formatLabel: loaded.formatLabel,
        });
        coverTargetRef.current = coverKey('file', loaded.projectName);
      }
      buildPlayer(next);
      if (loaded.warnings.length > 0) {
        setNotice(`已导入新项目「${loaded.projectName}」（${loaded.warnings.join('；')}）`);
      } else {
        flash(`已导入新项目「${loaded.projectName}」（${loaded.armatureNames.length} 个元件）`);
      }
      return true;
    }

    const current = playerRef.current;
    const rawList = loaded.skeleton.armature;
    const clonedArmatures: DbArmatureData[] = Array.isArray(rawList)
      ? JSON.parse(JSON.stringify(rawList)) as DbArmatureData[]
      : [];
    if (clonedArmatures.length === 0) {
      if (loaded.imageUrl?.startsWith('blob:')) URL.revokeObjectURL(loaded.imageUrl);
      throw new Error('导入数据到项目：这份文件里没有元件');
    }

    let mergedAtlas: Awaited<ReturnType<typeof mergeIncomingTextureAtlas>> | null = null;
    try {
      if (commit.mergeTextures && loaded.texture && loaded.imageBlob) {
        onProgress('正在合并纹理图集…');
        mergedAtlas = await mergeIncomingTextureAtlas({
          currentAtlas: current.atlas,
          currentTexture: textureData,
          currentAtlasUrl: atlasUrl,
          incomingTexture: loaded.texture,
          incomingImage: loaded.imageBlob,
          incomingArmatures: clonedArmatures,
        });
      }
      pushHistory();
      const added = mergeSkeletonDoc(
        current.doc,
        { ...loaded.skeleton, armature: clonedArmatures } as never,
        { conflictPolicy: commit.conflictPolicy },
      );
      if (added.length === 0) {
        throw new Error('导入数据到项目：没有可合并的元件');
      }
      if (mergedAtlas) {
        current.atlases[0] = mergedAtlas.atlas;
        const nextUrl = URL.createObjectURL(mergedAtlas.pngBlob);
        replaceActiveAtlasUrl(nextUrl, mergedAtlas.json);
      }
      current.setArmature(added[0]);
      current.rebuildSkeleton();
      setSelectedBone(null);
      setSelectedBones(new Set());
      setSelectedSlot(null);
      setSelectedSlots(new Set());
      setModelVersion((value) => value + 1);
      refresh();
      const texNote = mergedAtlas ? '（已合并纹理）' : '';
      if (loaded.warnings.length > 0) {
        setNotice(`已导入 ${added.length} 个元件${texNote}：${added.slice(0, 3).join('、')}${added.length > 3 ? '…' : ''}\n提示：${loaded.warnings.join('；')}`);
      } else {
        flash(`已导入 ${added.length} 个元件${texNote}：${added.slice(0, 3).join('、')}${added.length > 3 ? '…' : ''}`);
      }
      return true;
    } finally {
      if (loaded.imageUrl?.startsWith('blob:')) URL.revokeObjectURL(loaded.imageUrl);
    }
  }, [
    atlasUrl, buildPlayer, coverTargetRef, flash, pending, playerRef, pushHistory, recordRecent, refresh,
    replaceActiveAtlasUrl, setModelVersion, setNotice, setSelectedBone, setSelectedBones,
    setSelectedSlot, setSelectedSlots, textureData,
  ]);

  const runExport = useCallback(async (request: ExportRequest): Promise<boolean> => {
    if (!assertWritable('runExport')) return false;
    const current = playerRef.current;
    if (!current) return false;
    const { name, type } = request;
    const atlas = current.atlas;
    const files: Array<{ name: string; blob: Blob }> = [];
    const json = (text: string) => new Blob([text], { type: 'application/json' });
    try {
      if (type !== 'spine') assertDragonBonesExport(current.doc.raw);
      const png = request.texture && atlasUrl ? await fetch(atlasUrl).then((response) => response.blob()) : null;
      if (type === 'spine' && (request.version ?? '4.2') !== '3.6.52') {
        let tex = textureData ? { ...textureData, imagePath: `${name}.png` } : null;
        if (tex && png && !(tex.width && tex.height)) {
          const bitmap = await createImageBitmap(png);
          try {
            tex = { ...tex, width: bitmap.width, height: bitmap.height };
          } finally {
            bitmap.close();
          }
        }
        const result = exportSpineAsset(current.doc.raw, {
          armature: current.skeleton.armature.name, version: request.version as SpineVersion | undefined, texture: tex, images: './',
        });
        if (request.data) files.push({ name: `${name}.${result.extension}`, blob: result.extension === 'json'
          ? json(JSON.stringify(result.json)) : new Blob([result.bytes as BlobPart], { type: 'application/octet-stream' }) });
        if (png && tex) {
          files.push({ name: `${name}.atlas`, blob: new Blob([result.atlas], { type: 'text/plain' }) });
          files.push({ name: `${name}.png`, blob: png });
        }
      } else if (type === 'spine') {
        if (current.nativeSpine) throw new Error('原生 Spine 元件请按源版本导出，或选择 3.8 及后续的兼容版本。');
        if (current.skeleton.armature.spineSource?.features.length) throw new Error('请按源版本导出 Spine 专有特性。');
        if (request.data) {
          const armature = current.skeleton.armature;
          const spine = serializeSpineSkeleton({ armature: [armature] } as never, {
            regionOf: (path) => {
              const region = atlas?.byName.get(path) ?? atlas?.regions.find((entry) => entry.name === path);
              return region ? { width: region.width, height: region.height } : null;
            },
          });
          if (spine.spines[0]) {
            files.push({ name: `${name}.json`, blob: json(JSON.stringify(spine.spines[0])) });
          }
        }
        if (png && atlas) {
          let width = atlas.width;
          let height = atlas.height;
          if (!(width > 0 && height > 0)) {
            const bitmap = await createImageBitmap(png);
            try {
              width = bitmap.width;
              height = bitmap.height;
            } finally {
              bitmap.close();
            }
          }
          const packed = {
            width,
            height,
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
          if (type === 'dbbin') {
            const bytes = encodeDbbin(current.doc.raw);
            files.push({ name: `${name}_ske.dbbin`, blob: new Blob([bytes as unknown as BlobPart], { type: 'application/octet-stream' }) });
          } else {
            files.push({ name: `${name}_ske.json`, blob: json(serializeDragonBonesExport(current.doc.raw)) });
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

  const saveDbprojToDisk = useCallback(async (targetPath: string): Promise<boolean> => {
    const current = playerRef.current;
    if (!current) return false;
    try {
      const savedContentSignature = computeDocumentSignature(current, textureData, atlasUrl);
      const doc = JSON.parse(serializeSkeletonData(current.doc)) as Record<string, unknown>;
      const image = atlasUrl ? await blobToDataUrl(atlasUrl) : null;
      const targetStem = targetPath.trim().replace(/^.*[/\\]/, '').replace(/\.dbproj$/i, '') || 'project';
      const hasAtlas = Boolean(textureData && image);
      const project = buildDbprojForSave(
        doc,
        projectRef.current,
        current.skeleton.armature.name,
        hasAtlas ? { textureName: `${targetStem}_tex`, texture: textureData } : undefined,
      );
      const res = await fetch('/api/dbproj/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetPath,
          project,
          texture: textureData ?? undefined,
          image: image ?? undefined,
        }),
      });
      const data = await res.json().catch(() => null) as {
        ok?: boolean;
        targetPath?: string;
        baseName?: string;
        libraryFiles?: string[];
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.targetPath) {
        setNotice(`保存 .dbproj 失败：${data?.error ?? `HTTP ${res.status}`}`);
        return false;
      }
      const savedPath = data.targetPath;
      const baseName = data.baseName || projectNameRef.current || (doc.name as string | undefined) || 'project';
      projectRef.current = project;
      projectNameRef.current = baseName;
      workspaceRef.current = '';
      externalPathRef.current = savedPath;
      setDocuments((prev) => prev.map((entry) => (
        entry.id === activeDocId
          ? {
            ...entry,
            project,
            projectName: baseName,
            workspaceName: undefined,
            externalPath: savedPath,
            name: baseName,
            savedSignature: historyTopSig(entry),
            savedContentSignature,
            dirty: false,
          }
          : entry
      )));
      recordRecent({
        kind: 'file',
        name: baseName,
        filePath: savedPath,
        paths: [savedPath],
        formatLabel: 'DragonBones 工程 (.dbproj)',
      });
      const libCount = Array.isArray(data.libraryFiles) ? data.libraryFiles.length : 0;
      flash(
        libCount > 0
          ? `已保存 ${baseName}.dbproj（含 library/ ${libCount} 个资源文件）`
          : `已保存 ${baseName}.dbproj（无贴图资源）`,
      );
      return true;
    } catch (error) {
      setNotice(`保存 .dbproj 失败：${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }, [
    activeDocId, atlasUrl, externalPathRef, flash, playerRef, projectNameRef, projectRef,
    recordRecent, setDocuments, setNotice, textureData, workspaceRef,
  ]);

  const saveProject = useCallback((asNew = false, nameOverride?: string) => {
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
          const savedContentSignature = computeDocumentSignature(current, textureData, atlasUrl);
          const skeleton = JSON.parse(serializeSkeletonData(current.doc)) as Record<string, unknown>;
          const saved = await postWorkspaceSave(workspace, skeleton, textureData, atlasUrl, true);
          if (!saved.ok) { noticeSaveFailure(saved); return; }
          setDocuments((prev) => prev.map((entry) => (
            entry.id === activeDocId ? { ...entry, savedSignature: historyTopSig(entry), savedContentSignature, dirty: false } : entry
          )));
          flash(`已保存到项目 ${workspace}`);
        } catch (error) {
          setNotice(`保存到项目失败：${error instanceof Error ? error.message : String(error)}`);
        }
      })();
      return;
    }
    const bridge = getDesktopBridge();
    if (bridge) {
      if (!asNew && externalPathRef.current && /\.dbproj$/i.test(externalPathRef.current)) {
        void saveDbprojToDisk(externalPathRef.current);
        return;
      }
      const suggested = nameOverride || projectNameRef.current || current.skeleton.armature.name || 'project';
      void bridge.saveDbprojDialog(suggested).then((targetPath) => {
        if (targetPath) void saveDbprojToDisk(targetPath);
      });
      return;
    }
    void (async () => {
      try {
        const savedContentSignature = computeDocumentSignature(current, textureData, atlasUrl);
        const doc = JSON.parse(serializeSkeletonData(current.doc)) as Record<string, unknown>;
        const armatures = (doc.armature ?? []) as Array<{ name?: string }>;
        const base = nameOverride || (asNew ? '' : projectNameRef.current) || armatures[0]?.name || 'project';
        const pngBuf = (textureData && atlasUrl)
          ? await fetch(atlasUrl).then((r) => r.arrayBuffer()).then((b) => new Uint8Array(b)).catch(() => null)
          : null;
        const hasAtlas = Boolean(textureData && pngBuf && pngBuf.byteLength > 0);
        const texStem = `${base}_tex`;
        const project = buildDbprojForSave(
          doc,
          asNew ? null : projectRef.current,
          current.skeleton.armature.name,
          hasAtlas ? { textureName: texStem, texture: textureData } : undefined,
        );
        const bytes = serializeDbproj(project, true);
        if (hasAtlas && textureData && pngBuf) {
          const texPayload = {
            ...(textureData as unknown as Record<string, unknown>),
            name: textureData.name || base,
            imagePath: `${texStem}.png`,
          };
          const zipBytes = buildZip([
            { name: `${base}.dbproj`, data: bytes },
            { name: `library/${texStem}.json`, data: new TextEncoder().encode(JSON.stringify(texPayload, null, 2)) },
            { name: `library/${texStem}.png`, data: pngBuf },
          ]);
          downloadBinary(zipBytes, `${base}-dbproj.zip`);
        } else {
          downloadBinary(bytes, `${base}.dbproj`);
        }
        projectRef.current = project;
        if (!asNew || nameOverride) {
          projectNameRef.current = base;
          setDocuments((prev) => prev.map((entry) => (
            entry.id === activeDocId ? { ...entry, project, projectName: base, name: base, savedSignature: historyTopSig(entry), savedContentSignature, dirty: false } : entry
          )));
        } else {
          setDocuments((prev) => prev.map((entry) => (
            entry.id === activeDocId ? { ...entry, savedSignature: historyTopSig(entry), savedContentSignature, dirty: false } : entry
          )));
        }
        flash(`已保存 ${base}.dbproj（含 library 贴图资源）`);
      } catch (error) {
        setNotice(`保存 .dbproj 失败：${error instanceof Error ? error.message : String(error)}`);
      }
    })();
  }, [
    activeDocId, atlasUrl, externalPathRef, flash, noticeSaveFailure, playerRef, postWorkspaceSave,
    projectNameRef, projectRef, saveDbprojToDisk, setDocuments, setNotice, textureData, workspaceRef,
  ]);

  const saveProjectAs = useCallback(() => {
    if (!assertWritable('saveProjectAs')) return;
    const current = playerRef.current;
    if (!current) {
      setNotice('另存为失败：当前没有打开的工程');
      return;
    }
    const workspace = workspaceRef.current;
    const suggested = workspace || projectNameRef.current || current.skeleton.armature.name || 'project';
    const bridge = getDesktopBridge();
    if (bridge) {
      void bridge.saveDbprojDialog(suggested).then((targetPath) => {
        if (targetPath) void saveDbprojToDisk(targetPath);
      });
      return;
    }
    setPromptAsk({
      title: workspace ? '另存为新项目' : '项目另存为',
      message: workspace ? '工程名（保存到 projects/，仅英文、数字、_ . -）' : '文件名（不含 .dbproj 扩展名）',
      placeholder: suggested,
      defaultValue: suggested,
      confirmLabel: '保存',
      icon: 'save',
      validate: workspace ? validateWorkspaceProjectName : validateFileBaseName,
      onSubmit: (name) => {
        const active = playerRef.current;
        if (!active) return;
        if (workspace) {
          void (async () => {
            try {
              const savedContentSignature = computeDocumentSignature(active, textureData, atlasUrl);
              const skeleton = JSON.parse(serializeSkeletonData(active.doc)) as Record<string, unknown>;
              const saved = await postWorkspaceSave(name, skeleton, textureData, atlasUrl, false);
              if (!saved.ok) {
                if (saved.reason === 'unavailable') {
                  saveProject(true, name);
                  flash(`本地 dev server 不可用，已改为下载 ${name}.dbproj`);
                  return;
                }
                noticeSaveFailure(saved);
                return;
              }
              workspaceRef.current = name;
              projectNameRef.current = name;
              setDocuments((prev) => prev.map((doc) => (
                doc.id === activeDocId
                  ? { ...doc, collabKey: name, workspaceName: name, projectName: name, name, sampleDir: name, dirSource: 'ai', savedSignature: historyTopSig(doc), savedContentSignature, dirty: false }
                  : doc
              )));
              await refreshAiProjects();
              recordRecent({ kind: 'workspace', name });
              flash(`已另存为项目 ${name}`);
            } catch (error) {
              setNotice(`另存为项目失败：${error instanceof Error ? error.message : String(error)}`);
            }
          })();
          return;
        }
        projectNameRef.current = name;
        saveProject(false, name);
      },
    });
  }, [
    activeDocId, atlasUrl, flash, noticeSaveFailure, playerRef, postWorkspaceSave, projectNameRef,
    recordRecent, refreshAiProjects, saveDbprojToDisk, saveProject, setDocuments, setNotice, setPromptAsk,
    textureData, workspaceRef,
  ]);

  const exportProject = useCallback(async () => {
    if (!assertWritable('exportProject')) return;
    const current = playerRef.current;
    if (!current) return;
    const imagePath = textureData?.imagePath ?? current.atlas?.imagePath ?? 'atlas.png';
    const images: Record<string, string> = {};
    let imageMissing = false;
    if (atlasUrl) {
      const dataUrl = await blobToDataUrl(atlasUrl);
      if (dataUrl) images[imagePath] = dataUrl;
      else imageMissing = true;
    }
    const baseName = projectNameRef.current || current.doc.name || current.skeleton.armature.name || 'project';
    downloadJson({
      format: 'bone-studio-project',
      formatVersion: 1,
      skeleton: JSON.parse(serializeSkeletonData(current.doc)),
      textures: textureData ? [textureData] : [],
      images,
    }, `${baseName}.bonestudio.json`);
    flash(imageMissing
      ? '已打包保存工程文件（警告：当前贴图未能编码内嵌）'
      : '已打包保存 BoneStudio 工程文件（含骨架、图集与贴图）');
  }, [atlasUrl, flash, playerRef, projectNameRef, textureData]);

  return {
    assetInputRef,
    replaceActiveAtlasUrl,
    openFileDialog,
    openFolderDialog,
    openLibraryFolderDialog,
    handleFolderInputFiles,
    openAssetDialog,
    importAssetFiles,
    dropImageFilesOnStage,
    importDataCommit,
    runExport,
    saveProject,
    saveProjectAs,
    exportProject,
  };
}
