import { useCallback, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import type { Player } from '../../core/player';
import { snapshotArmature } from '../../core/editing';
import { assertWritable } from '../../core/readonlyGuard';
import { applyAiCommands, planAiCommands } from '../../ai/pluginApi';
import { registerBuiltinCapabilities } from '../../ai/capabilities';
import { activatePlugin, deactivatePlugin, type PluginActivation } from '../../plugins/loader';
import {
  BUILTIN_AI_AGENT_PLUGIN_ID,
  installPlugin, isBuiltinPlugin, parseManifest, readAllPlugins, removePlugin,
  setBuiltinPluginEnabled, setPluginEnabled,
  type PluginManifest,
} from '../../plugins/registry';

export interface UsePluginManagerParams {
  playerRef: MutableRefObject<Player | null>;
  pushHistory: (snapshotOverride?: string | null) => void;
  refresh: () => void;
  flash: (message: string, duration?: number) => void;
  setNotice: (message: string | null) => void;
  setModelVersion: (updater: (value: number) => number) => void;
  onBuiltinToggle?: (id: string, enabled: boolean) => void;
}

const idFromName = (name: string) => name.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-');

export function usePluginManager(params: UsePluginManagerParams) {
  const { playerRef, pushHistory, refresh, flash, setNotice, setModelVersion, onBuiltinToggle } = params;
  const [plugins, setPlugins] = useState<PluginManifest[]>(() => readAllPlugins(window.localStorage));
  const [showPlugins, setShowPlugins] = useState(false);
  /** 插件运行期状态：能力 id（卸载时要摘掉）+ 单文件插件的 blob URL */
  const pluginRuntime = useRef(new Map<string, PluginActivation>());

  const unloadPlugin = useCallback((id: string) => {
    deactivatePlugin(pluginRuntime.current.get(id));
    pluginRuntime.current.delete(id);
  }, []);

  /**
   * 安装插件（官方 `Plugin.pluginButton`「选择插件...」）。
   * `.json` 走清单（新架构：`id` + `name` + `entry|source`），`.js` / `.mjs` 当作单文件插件保存源码。
   */
  const installPluginFile = useCallback(async (file: File) => {
    if (!assertWritable('installPluginFile')) return;
    try {
      const text = await file.text();
      let manifest: PluginManifest | null;
      if (/\.json$/i.test(file.name)) {
        manifest = parseManifest(JSON.parse(text));
        if (!manifest) { setNotice('插件清单无效：需要 id、name，以及 entry 或 source'); return; }
      } else {
        manifest = parseManifest({ id: idFromName(file.name), name: idFromName(file.name), source: text });
        if (!manifest) { setNotice('插件源码无效：文件是空的'); return; }
      }
      unloadPlugin(manifest.id);
      installPlugin(window.localStorage, manifest);
      setPlugins(readAllPlugins(window.localStorage));
      flash(`已安装插件「${manifest.name}」`);
    } catch {
      setNotice('插件清单无效：不是合法的 JSON');
    }
  }, [flash, setNotice, unloadPlugin]);

  const installPluginFromUrl = useCallback((url: string) => {
    if (!assertWritable('installPluginFromUrl')) return;
    const name = idFromName(url.split('/').filter(Boolean).pop() ?? 'plugin');
    const manifest = parseManifest({ id: name, name, entry: url });
    if (!manifest) { setNotice('插件 URL 无效'); return; }
    unloadPlugin(manifest.id);
    installPlugin(window.localStorage, manifest);
    setPlugins(readAllPlugins(window.localStorage));
    flash(`已安装插件「${manifest.name}」`);
  }, [flash, setNotice, unloadPlugin]);

  const togglePlugin = useCallback((id: string, enabled: boolean) => {
    if (!assertWritable('togglePlugin')) return;
    if (isBuiltinPlugin(id)) {
      setBuiltinPluginEnabled(window.localStorage, id, enabled);
      setPlugins(readAllPlugins(window.localStorage));
      onBuiltinToggle?.(id, enabled);
      flash(enabled ? '已启用内置「AI 对话助手」' : '已禁用内置「AI 对话助手」');
      return;
    }
    if (!enabled) unloadPlugin(id);
    setPluginEnabled(window.localStorage, id, enabled);
    setPlugins(readAllPlugins(window.localStorage));
    flash(enabled ? `已启用插件「${id}」` : `已禁用插件「${id}」`);
  }, [flash, onBuiltinToggle, unloadPlugin]);

  const dropPlugin = useCallback((id: string) => {
    if (!assertWritable('dropPlugin')) return;
    if (isBuiltinPlugin(id)) {
      flash('内置插件不可卸载，可点击「禁用」关闭');
      return;
    }
    unloadPlugin(id);
    removePlugin(window.localStorage, id);
    setPlugins(readAllPlugins(window.localStorage));
    flash(`已卸载插件「${id}」`);
  }, [flash, unloadPlugin]);

  /**
   * 运行插件：动态加载模块 → `activate(api)` 注册能力 → 能力 plan → 审阅后 apply。
   * 插件与编辑器同源运行（**不是沙箱**），加载失败如实弹原因，不假装成功。
   */
  const runPlugin = useCallback(async (plugin: PluginManifest) => {
    if (!assertWritable('runPlugin')) return;
    const current = playerRef.current;
    if (!current) { flash('运行插件：先打开一个工程'); return; }
    registerBuiltinCapabilities();
    let activation = pluginRuntime.current.get(plugin.id);
    if (!activation) {
      try {
        activation = await activatePlugin(plugin, (message) => flash(`插件「${plugin.name}」：${message}`));
      } catch (error) {
        setNotice(`插件「${plugin.name}」加载失败：${error instanceof Error ? error.message : String(error)}`);
        return;
      }
      pluginRuntime.current.set(plugin.id, activation);
    }
    const prompt = plugin.description ?? plugin.name;
    let applied = 0;
    let planned = 0;
    for (const capabilityId of activation.capabilityIds) {
      const commands = await planAiCommands(current, prompt, capabilityId);
      if (commands.length === 0) continue;
      planned += commands.length;
      const before = snapshotArmature(current);
      applied += applyAiCommands(current, commands);
      pushHistory(before);
    }
    if (applied > 0) {
      current.rebuildSkeleton();
      setModelVersion((value) => value + 1);
      refresh();
    }
    flash(applied > 0 ? `插件「${plugin.name}」：应用 ${applied} 条命令` : `插件「${plugin.name}」：规划出 ${planned} 条但没有可应用的命令`);
  }, [flash, playerRef, pushHistory, refresh, setModelVersion, setNotice]);

  const agentPluginEnabled = plugins.find((p) => p.id === BUILTIN_AI_AGENT_PLUGIN_ID)?.enabled !== false;

  return {
    plugins,
    agentPluginEnabled,
    showPlugins,
    setShowPlugins,
    installPluginFile,
    installPluginFromUrl,
    togglePlugin,
    dropPlugin,
    runPlugin,
  };
}
