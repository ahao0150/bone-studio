/** 工具侧用 animationNumber 接受的数字字符串（如 "80"、"-6"） */
const NUMERIC_STRING = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
function isNumericString(value: unknown): boolean {
  return typeof value === 'string' && NUMERIC_STRING.test(value.trim()) && Number.isFinite(Number(value));
}

/**
 * MCP tools/call 参数校验：按 tools/list 公布的 inputSchema 检查参数类型。
 *
 * 以前类型不符的参数会被工具静默忽略（例如 bone_create 传 x: "abc" 仍返回成功，
 * 但位置没变），agent 以为改好了。这里只报「类型不符 / 缺少必填 / 枚举外取值」，
 * 不因未知字段报错（宽松 schema 与旧客户端可能带额外字段），也不检查 required（交给工具自身的报错）。
 * 数字字段接受数字字符串，与工具内部的 animationNumber 兼容。只校验顶层参数。
 */

type Schema = Record<string, unknown>;

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number' && !Number.isFinite(value)) return Number.isNaN(value) ? 'NaN' : 'Infinity';
  return typeof value;
}

function matchesType(value: unknown, type: string): boolean {
  switch (type) {
    case 'string': return typeof value === 'string';
    // 兼容既有行为：MCP 工具会把数字字符串转成数字（animationNumber），这里同样放行
    case 'number': return (typeof value === 'number' && Number.isFinite(value)) || isNumericString(value);
    case 'integer': return (typeof value === 'number' && Number.isInteger(value))
      || (isNumericString(value) && Number.isInteger(Number(value)));
    case 'boolean': return typeof value === 'boolean';
    case 'array': return Array.isArray(value);
    case 'object': return typeof value === 'object' && value !== null && !Array.isArray(value);
    case 'null': return value === null;
    default: return true;
  }
}

function check(value: unknown, schema: Schema, path: string, errors: string[], depth: number): void {
  if (depth > 8 || !schema || typeof schema !== 'object') return;
  const alternatives = (schema.anyOf ?? schema.oneOf) as Schema[] | undefined;
  if (Array.isArray(alternatives) && alternatives.length > 0) {
    const branchErrors: string[][] = alternatives.map((alt) => {
      const e: string[] = [];
      check(value, alt, path, e, depth + 1);
      return e;
    });
    if (!branchErrors.some((e) => e.length === 0)) {
      errors.push(`${path} 的取值不符合允许的类型`);
    }
    return;
  }
  const type = schema.type;
  if (typeof type === 'string' && !matchesType(value, type)) {
    errors.push(`${path} 应为 ${type}，实际是 ${typeOf(value)}`);
    return;
  }
  if (Array.isArray(type) && !type.some((t) => typeof t === 'string' && matchesType(value, t))) {
    errors.push(`${path} 应为 ${type.join(' | ')}，实际是 ${typeOf(value)}`);
    return;
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value as never)) {
    errors.push(`${path} 只能是 ${schema.enum.map((v) => JSON.stringify(v)).join(' / ')}`);
    return;
  }
  // 只检查顶层参数：嵌套对象 / 数组由各工具自己校验并给出原有的具体报错（如 color.aM 必须是有限数字）
  if (depth > 0) return;
  if (Array.isArray(value) && schema.items && typeof schema.items === 'object') {
    value.forEach((item, i) => check(item, schema.items as Schema, `${path}[${i}]`, errors, depth + 1));
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const props = (schema.properties ?? {}) as Record<string, Schema>;
    // 不在这里检查 required：bone_key 等工具对缺省参数有自己的兼容规则与更具体的报错
    for (const [key, sub] of Object.entries(props)) {
      if (obj[key] === undefined || obj[key] === null) continue;
      check(obj[key], sub, path ? `${path}.${key}` : key, errors, depth + 1);
    }
  }
}

/** 返回错误列表（空数组 = 通过） */
export function validateToolArgs(schema: Record<string, unknown> | undefined, args: unknown): string[] {
  if (!schema) return [];
  const errors: string[] = [];
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    return ['arguments 应为对象'];
  }
  check(args, schema, '', errors, 0);
  return errors;
}
