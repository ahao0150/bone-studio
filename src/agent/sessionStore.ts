import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentSessionData, AgentSessionSummary, ChatMessage } from './types';

function cleanSessionId(raw: string): string {
  const clean = raw.trim().replace(/[^\w.-]+/g, '_');
  if (!clean || clean === '.' || clean === '..') throw new Error('invalid session id');
  return clean;
}

export function deriveSessionTitle(messages: ChatMessage[], fallback = '新对话'): string {
  const firstUser = messages.find((m) => m.role === 'user' && (m.text.trim() || (m.attachments?.length ?? 0) > 0));
  if (!firstUser) return fallback;
  const raw = firstUser.text.trim()
    || (firstUser.attachments?.[0]?.name ? `附件: ${firstUser.attachments[0].name}` : '');
  if (!raw) return fallback;
  const line = raw.replace(/\s+/g, ' ');
  return line.length > 26 ? `${line.slice(0, 26)}…` : line;
}

export class AgentSessionStore {
  private readonly dir: string;

  constructor(dataDir: string) {
    this.dir = join(dataDir, 'sessions');
    mkdirSync(this.dir, { recursive: true });
  }

  private fileOf(id: string): string {
    return join(this.dir, `${cleanSessionId(id)}.json`);
  }

  list(): AgentSessionSummary[] {
    if (!existsSync(this.dir)) return [];
    const out: AgentSessionSummary[] = [];
    for (const entry of readdirSync(this.dir)) {
      if (!entry.endsWith('.json')) continue;
      try {
        const data = JSON.parse(readFileSync(join(this.dir, entry), 'utf8')) as AgentSessionData;
        if (!data || typeof data.id !== 'string') continue;
        out.push({
          id: data.id,
          title: data.title || '新对话',
          createdAt: data.createdAt || 0,
          updatedAt: data.updatedAt || data.createdAt || 0,
          profileId: data.profileId,
          messageCount: Array.isArray(data.messages) ? data.messages.length : 0,
        });
      } catch {
        /* 跳过坏文件 */
      }
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(id: string): AgentSessionData | null {
    const file = this.fileOf(id);
    if (!existsSync(file)) return null;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as AgentSessionData;
      return {
        id: parsed.id,
        title: parsed.title || '新对话',
        createdAt: parsed.createdAt || Date.now(),
        updatedAt: parsed.updatedAt || Date.now(),
        profileId: parsed.profileId,
        messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      };
    } catch {
      return null;
    }
  }

  create(profileId?: string): AgentSessionData {
    const now = Date.now();
    const id = `s_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const session: AgentSessionData = {
      id,
      title: '新对话',
      createdAt: now,
      updatedAt: now,
      profileId,
      messages: [],
    };
    this.save(session);
    return session;
  }

  save(session: AgentSessionData): void {
    mkdirSync(this.dir, { recursive: true });
    const next: AgentSessionData = {
      ...session,
      updatedAt: Date.now(),
    };
    writeFileSync(this.fileOf(session.id), JSON.stringify(next, null, 2) + '\n', 'utf8');
  }

  delete(id: string): boolean {
    const file = this.fileOf(id);
    if (!existsSync(file)) return false;
    rmSync(file, { force: true });
    return true;
  }
}
