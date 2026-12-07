/**
 * 内置「询问用户」工具：让模型把选择权交回给人。
 * 工具执行时挂起并等待前端面板作答（单/多选 + 自定义输入），回答作为工具结果回到对话。
 */
import type { AgentTool } from '@mariozechner/pi-agent-core';
import { Type } from '@mariozechner/pi-ai';
import type { LocalToolMeta } from './localTools';
import type { AskUserAnswer, AskUserOption } from './types';

export interface AskUserRequest {
  question: string;
  header?: string;
  options: AskUserOption[];
  multiSelect: boolean;
  allowCustom: boolean;
  customHint?: string;
  signal?: AbortSignal;
}

export type AskUserHandler = (request: AskUserRequest) => Promise<AskUserAnswer>;

export const ASK_USER_TOOL_NAME = 'ask_user';

/** 把选项/自定义输入拼成交给模型的回答文本 */
export function buildAskAnswerText(selected: string[], custom?: string): string {
  const parts: string[] = [];
  if (selected.length > 0) parts.push(selected.join('、'));
  const extra = (custom ?? '').trim();
  if (extra) parts.push(extra);
  return parts.join('；');
}

const askSchema = Type.Object({
  question: Type.String({ description: '要向用户提出的问题，一句话说清需要决定什么（中文）' }),
  header: Type.Optional(Type.String({ description: '卡片短标题，如「动画风格」「导出格式」' })),
  options: Type.Optional(
    Type.Array(
      Type.Object({
        label: Type.String({ description: '选项名称，尽量简短' }),
        description: Type.Optional(Type.String({ description: '一句话说明该选项的影响或代价' })),
        value: Type.Optional(Type.String({ description: '回传给模型的取值，缺省等于 label' })),
      }),
      { description: '候选选项；不填视为开放式提问，由用户自由输入' },
    ),
  ),
  multiSelect: Type.Optional(Type.Boolean({ description: '是否允许多选，默认 false' })),
  allowCustom: Type.Optional(Type.Boolean({ description: '是否允许用户自己填写答案，默认 true' })),
  customHint: Type.Optional(Type.String({ description: '自定义输入框的提示语，如「补充你的偏好」' })),
});

export function createAskUserTool(ask: AskUserHandler): AgentTool<typeof askSchema> {
  return {
    name: ASK_USER_TOOL_NAME,
    label: '询问用户',
    description:
      '向用户提出一个需要人来决定的问题（单选/多选/自由填写），并等待其作答。' +
      '凡是方向不明确、存在多个同等可行方案、或涉及用户偏好的取舍（配色、命名、动作幅度、导出格式等）时，先调用它而不是猜测。' +
      '一次只问一个关键问题，选项给 2–4 个并写清各自影响。',
    parameters: askSchema,
    async execute(_id, params, signal) {
      const options: AskUserOption[] = (Array.isArray(params.options) ? params.options : [])
        .filter((opt) => opt && typeof opt.label === 'string' && opt.label.trim())
        .map((opt) => ({
          label: opt.label.trim(),
          description: typeof opt.description === 'string' && opt.description.trim() ? opt.description.trim() : undefined,
          value: typeof opt.value === 'string' && opt.value.trim() ? opt.value.trim() : undefined,
        }));
      const answer = await ask({
        question: params.question.trim(),
        header: typeof params.header === 'string' && params.header.trim() ? params.header.trim() : undefined,
        options,
        multiSelect: params.multiSelect === true,
        allowCustom: params.allowCustom !== false,
        customHint: typeof params.customHint === 'string' && params.customHint.trim() ? params.customHint.trim() : undefined,
        signal,
      });
      const text = answer.cancelled
        ? '用户取消了本次提问（未作答），请先按最保守的默认方案继续，或重新提问。'
        : `用户回答：${answer.answer}`;
      return {
        content: [{ type: 'text' as const, text }],
        details: { askId: answer.askId, answer: answer.answer, cancelled: Boolean(answer.cancelled) },
      };
    },
  };
}

/** ask_user 没有文件副作用，永远不需要审批 */
export function askUserToolMeta(): LocalToolMeta {
  return {
    isReadOnly: true,
    isOutsideWorkspace: () => false,
    summarize: (args) => String(args.question ?? '').slice(0, 80),
  };
}
