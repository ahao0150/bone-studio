import { useEffect, useRef } from 'react';
import { Icon } from '../../../ui/icons';

export type AgentMentionKind = 'bone' | 'slot' | 'animation';
export type AgentMentionTab = 'all' | AgentMentionKind;

export interface AgentMentionItem {
  kind: AgentMentionKind;
  name: string;
  detail?: string;
}

export interface MentionTrigger {
  /** `@` 字符在输入框中的下标 */
  start: number;
  /** 光标下标 */
  end: number;
  /** `@` 之后、光标之前的搜索词 */
  query: string;
}

const KIND_LABEL: Record<AgentMentionKind, string> = {
  bone: '骨骼',
  slot: '插槽',
  animation: '动画',
};

const KIND_ICON: Record<AgentMentionKind, string> = {
  bone: 'bone',
  slot: 'layers',
  animation: 'play',
};

const TABS: Array<{ id: AgentMentionTab; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'bone', label: '骨骼' },
  { id: 'slot', label: '插槽' },
  { id: 'animation', label: '动画' },
];

/**
 * 识别输入框光标前正在输入的 `@...` 引用触发区。
 * 允许 `@` 出现在行首、空白或中英文标点之后，光标与 `@` 之间不能含空白或 `@`。
 */
export function findMentionTrigger(value: string, cursor: number): MentionTrigger | null {
  const safeCursor = Math.max(0, Math.min(value.length, cursor));
  const before = value.slice(0, safeCursor);
  const match = /(?:^|[\s,，、(\[（:：;；])@([^\s@]*)$/.exec(before);
  if (!match) return null;
  const query = match[1] ?? '';
  const start = safeCursor - query.length - 1;
  if (start < 0 || value[start] !== '@') return null;
  return { start, end: safeCursor, query };
}

export function formatMentionToken(item: Pick<AgentMentionItem, 'kind' | 'name'>): string {
  return `@[${KIND_LABEL[item.kind]}:${item.name}]`;
}

export function formatSlotMentionTokens(slots: string[]): string {
  return slots
    .filter((s) => Boolean(s.trim()))
    .map((name) => formatMentionToken({ kind: 'slot', name }))
    .join(' ');
}

function parseQueryPrefix(rawQuery: string): { forcedKind: AgentMentionKind | null; keyword: string } {
  const trimmed = rawQuery.trim();
  const prefixMatch = /^(骨骼|bone|b|插槽|slot|s|动画|anim|animation|a)[:：](.*)$/i.exec(trimmed);
  if (prefixMatch) {
    const tag = prefixMatch[1].toLowerCase();
    const rest = (prefixMatch[2] ?? '').trim();
    if (tag === '骨骼' || tag === 'bone' || tag === 'b') return { forcedKind: 'bone', keyword: rest };
    if (tag === '插槽' || tag === 'slot' || tag === 's') return { forcedKind: 'slot', keyword: rest };
    if (tag === '动画' || tag === 'anim' || tag === 'animation' || tag === 'a') return { forcedKind: 'animation', keyword: rest };
  }
  const lower = trimmed.toLowerCase();
  if (lower === '骨骼' || lower === 'bone') return { forcedKind: 'bone', keyword: '' };
  if (lower === '插槽' || lower === 'slot') return { forcedKind: 'slot', keyword: '' };
  if (lower === '动画' || lower === 'anim' || lower === 'animation') return { forcedKind: 'animation', keyword: '' };
  return { forcedKind: null, keyword: trimmed };
}

export function filterMentionItems(
  items: AgentMentionItem[],
  tab: AgentMentionTab,
  rawQuery: string,
): AgentMentionItem[] {
  const { forcedKind, keyword } = parseQueryPrefix(rawQuery);
  const effectiveKind = forcedKind ?? (tab === 'all' ? null : tab);
  const kw = keyword.toLowerCase();

  return items.filter((item) => {
    if (effectiveKind && item.kind !== effectiveKind) return false;
    if (!kw) return true;
    const nameMatch = item.name.toLowerCase().includes(kw);
    const detailMatch = item.detail ? item.detail.toLowerCase().includes(kw) : false;
    const kindMatch = KIND_LABEL[item.kind].includes(kw);
    return nameMatch || detailMatch || kindMatch;
  });
}

export interface AgentMentionMenuProps {
  allItems: AgentMentionItem[];
  filteredItems: AgentMentionItem[];
  activeTab: AgentMentionTab;
  activeIndex: number;
  hasProject: boolean;
  onSelectTab: (tab: AgentMentionTab) => void;
  onHoverIndex: (idx: number) => void;
  onPick: (item: AgentMentionItem) => void;
}

export function AgentMentionMenu({
  allItems,
  filteredItems,
  activeTab,
  activeIndex,
  hasProject,
  onSelectTab,
  onHoverIndex,
  onPick,
}: AgentMentionMenuProps) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = listRef.current;
    if (!host) return;
    const activeEl = host.querySelector<HTMLElement>('.agent-mention-item.active');
    if (activeEl) activeEl.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, filteredItems.length]);

  const counts: Record<AgentMentionTab, number> = {
    all: allItems.length,
    bone: allItems.filter((i) => i.kind === 'bone').length,
    slot: allItems.filter((i) => i.kind === 'slot').length,
    animation: allItems.filter((i) => i.kind === 'animation').length,
  };

  return (
    <div
      className="agent-mention-pop"
      data-agent-mention-menu=""
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="agent-mention-tabs">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`agent-mention-tab${activeTab === tab.id ? ' active' : ''}`}
            data-agent-mention-tab={tab.id}
            onClick={() => onSelectTab(tab.id)}
          >
            <span>{tab.label}</span>
            <span className="agent-mention-count">{counts[tab.id]}</span>
          </button>
        ))}
      </div>

      <div className="agent-mention-list" ref={listRef}>
        {!hasProject ? (
          <div className="agent-mention-empty" data-agent-mention-empty="">
            当前未打开工程，打开工程后可 @ 引用骨骼、插槽与动画
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="agent-mention-empty" data-agent-mention-empty="">
            未找到匹配的骨骼、插槽或动画
          </div>
        ) : (
          filteredItems.map((item, idx) => (
            <button
              key={`${item.kind}:${item.name}`}
              type="button"
              className={`agent-mention-item${idx === activeIndex ? ' active' : ''}`}
              data-agent-mention-item={`${item.kind}:${item.name}`}
              onMouseEnter={() => onHoverIndex(idx)}
              onClick={() => onPick(item)}
            >
              <Icon name={KIND_ICON[item.kind]} size={12} className={`agent-mention-ico kind-${item.kind}`} />
              <span className={`agent-mention-kind kind-${item.kind}`}>{KIND_LABEL[item.kind]}</span>
              <span className="agent-mention-name">{item.name}</span>
              {item.detail && <span className="agent-mention-detail">{item.detail}</span>}
            </button>
          ))
        )}
      </div>
    </div>
  );
}
