import { Fragment, useState, type ReactNode } from 'react';

const ALLOWED_IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|svg)$/i;
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|gif|webp|svg\+xml);[a-z0-9+.-]*,/i;

export type TableAlignment = 'left' | 'center' | 'right' | undefined;

/**
 * 解析并校验 Markdown 图片链接：
 * - 放行 https/http/data:image 与内置静态路由（/api/、/aiprojects/、/dbsamples/）
 * - 拒绝 javascript:/vbscript:/非图片 data URI
 * - 本地或相对图片路径（含 file:///）转换为 `/api/agent/image?path=...`
 */
export function resolveMarkdownImageSrc(rawSrc: string): string | null {
  let cleaned = rawSrc.trim();
  if (!cleaned) return null;

  // 去掉可选标题（例如 path/to/img.png "说明"）
  if (cleaned.startsWith('<')) {
    const endBracket = cleaned.indexOf('>');
    if (endBracket > 1) {
      cleaned = cleaned.slice(1, endBracket).trim();
    }
  } else {
    cleaned = cleaned.replace(/\s+["'][^"']*["']\s*$/, '').trim();
  }
  if (!cleaned) return null;

  const lower = cleaned.toLowerCase();
  if (lower.startsWith('javascript:') || lower.startsWith('vbscript:')) {
    return null;
  }
  if (lower.startsWith('data:')) {
    return SAFE_DATA_IMAGE_RE.test(cleaned) ? cleaned : null;
  }
  if (/^https?:\/\//i.test(cleaned)) {
    return cleaned;
  }
  if (
    cleaned.startsWith('/api/') ||
    cleaned.startsWith('/aiprojects/') ||
    cleaned.startsWith('/dbsamples/')
  ) {
    return cleaned;
  }

  let localPath = cleaned;
  if (/^file:\/\//i.test(localPath)) {
    localPath = localPath.replace(/^file:\/{2,3}/i, '');
    if (/^[a-zA-Z]%3A/i.test(localPath)) {
      try {
        localPath = decodeURIComponent(localPath);
      } catch {
        /* ignore */
      }
    }
    if (/^\/[a-zA-Z]:/.test(localPath)) {
      localPath = localPath.slice(1);
    }
  }

  const pathWithoutQuery = localPath.split(/[?#]/)[0];
  if (!ALLOWED_IMAGE_EXT_RE.test(pathWithoutQuery)) {
    return null;
  }
  return `/api/agent/image?path=${encodeURIComponent(localPath)}`;
}

/** 拆分 Markdown 表格行的单元格，兼容首尾竖线与 `\\|` 转义 */
export function splitTableCells(line: string): string[] {
  let body = line.trim();
  if (body.startsWith('|')) body = body.slice(1);
  if (body.endsWith('|') && !body.endsWith('\\|')) body = body.slice(0, -1);

  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '\\' && i + 1 < body.length && body[i + 1] === '|') {
      current += '|';
      i++;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

/** 识别 GFM 表格对齐分隔行（例如 `|---|:---:|---:|`） */
export function parseTableAlignment(sepLine: string): TableAlignment[] | null {
  if (!sepLine.includes('|')) return null;
  const cells = splitTableCells(sepLine);
  if (cells.length === 0) return null;
  const alignments: TableAlignment[] = [];
  for (const cell of cells) {
    const trimmed = cell.replace(/\s+/g, '');
    if (!/^:?-{2,}:?$/.test(trimmed)) return null;
    const left = trimmed.startsWith(':');
    const right = trimmed.endsWith(':');
    if (left && right) alignments.push('center');
    else if (right) alignments.push('right');
    else if (left) alignments.push('left');
    else alignments.push(undefined);
  }
  return alignments;
}

function MarkdownImage({
  src,
  alt,
  inline,
  onPreviewImage,
}: {
  src: string;
  alt: string;
  inline?: boolean;
  onPreviewImage?: (src: string) => void;
}) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <span className="agent-md-img-error" title={src}>
        [图片加载失败：{alt || src}]
      </span>
    );
  }

  return (
    <img
      src={src}
      alt={alt || '图片'}
      loading="lazy"
      className={inline ? 'agent-md-img inline' : 'agent-md-img'}
      data-agent-md-img=""
      onError={() => setFailed(true)}
      onClick={() => onPreviewImage?.(src)}
    />
  );
}

function renderInline(
  text: string,
  onPreviewImage?: (src: string) => void,
  depth = 0,
): ReactNode[] {
  const tokens: ReactNode[] = [];
  const pattern =
    /(`[^`\n]+`|!\[([^\]]*)\]\(([^)\n]+)\)|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*\*([^\s*](?:[^*\n]*?[^\s*])?)\*\*\*|\*\*([^*\n]+)\*\*|~~([^\s~](?:[^~\n]*?[^\s~])?)~~|\*([^\s*](?:[^*\n]*?[^\s*])?)\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  const recurse = (inner: string) =>
    depth < 3 ? renderInline(inner, onPreviewImage, depth + 1) : inner;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }
    const raw = match[0];
    if (raw.startsWith('`') && raw.endsWith('`')) {
      tokens.push(
        <code key={`c-${key++}`} className="agent-inline-code">
          {raw.slice(1, -1)}
        </code>,
      );
    } else if (match[3] !== undefined) {
      const resolved = resolveMarkdownImageSrc(match[3]);
      if (resolved) {
        tokens.push(
          <MarkdownImage
            key={`img-${key++}`}
            src={resolved}
            alt={match[2] ?? ''}
            inline
            onPreviewImage={onPreviewImage}
          />,
        );
      } else {
        tokens.push(raw);
      }
    } else if (match[4] && match[5]) {
      tokens.push(
        <a
          key={`a-${key++}`}
          href={match[5]}
          target="_blank"
          rel="noreferrer"
          className="agent-md-link"
        >
          {recurse(match[4])}
        </a>,
      );
    } else if (match[6] !== undefined) {
      tokens.push(
        <strong key={`bi-${key++}`}>
          <em>{recurse(match[6])}</em>
        </strong>,
      );
    } else if (match[7] !== undefined) {
      tokens.push(<strong key={`b-${key++}`}>{recurse(match[7])}</strong>);
    } else if (match[8] !== undefined) {
      tokens.push(<del key={`d-${key++}`}>{recurse(match[8])}</del>);
    } else if (match[9] !== undefined) {
      tokens.push(<em key={`em-${key++}`}>{recurse(match[9])}</em>);
    }
    lastIndex = pattern.lastIndex;
  }
  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex));
  }
  return tokens;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    });
  };
  return (
    <div className="agent-code-block">
      <div className="agent-code-head">
        <span>{lang || 'text'}</span>
        <button type="button" className="agent-code-copy" onClick={handleCopy}>
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre className="agent-code-pre">
        <code>{code}</code>
      </pre>
    </div>
  );
}

const HEADING_RE = /^(#{1,6})\s+(.+)$/;
const HR_RE = /^\s*(?:[-*_]\s*){3,}$/;
const QUOTE_RE = /^>\s?/;
const UL_RE = /^\s*[-*+]\s+/;
const OL_RE = /^\s*\d+\.\s+/;
const STANDALONE_IMG_RE = /^\s*!\[([^\]]*)\]\(([^)\n]+)\)\s*$/;

function isTableStart(lines: string[], idx: number): boolean {
  return idx + 1 < lines.length && lines[idx].includes('|') && parseTableAlignment(lines[idx + 1]) !== null;
}

function isStandaloneValidImage(line: string): { alt: string; src: string } | null {
  const m = STANDALONE_IMG_RE.exec(line);
  if (!m) return null;
  const resolved = resolveMarkdownImageSrc(m[2]);
  if (!resolved) return null;
  return { alt: m[1].trim(), src: resolved };
}

function renderTextBlocks(
  segment: string,
  keyPrefix: string,
  onPreviewImage?: (src: string) => void,
): ReactNode[] {
  const lines = segment.split(/\r?\n/);
  const nodes: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const cls = `agent-md-h agent-md-h${level}`;
      nodes.push(
        <div key={`${keyPrefix}-h-${i}`} className={cls}>
          {renderInline(headingMatch[2], onPreviewImage)}
        </div>,
      );
      i++;
      continue;
    }

    if (HR_RE.test(line)) {
      nodes.push(<hr key={`${keyPrefix}-hr-${i}`} className="agent-md-hr" />);
      i++;
      continue;
    }

    const imgBlock = isStandaloneValidImage(line);
    if (imgBlock) {
      nodes.push(
        <figure key={`${keyPrefix}-fig-${i}`} className="agent-md-figure">
          <MarkdownImage
            src={imgBlock.src}
            alt={imgBlock.alt}
            onPreviewImage={onPreviewImage}
          />
          {imgBlock.alt && (
            <figcaption className="agent-md-figcaption">{imgBlock.alt}</figcaption>
          )}
        </figure>,
      );
      i++;
      continue;
    }

    if (isTableStart(lines, i)) {
      const headerCells = splitTableCells(lines[i]);
      const alignments = parseTableAlignment(lines[i + 1])!;
      const colCount = Math.max(headerCells.length, alignments.length);
      i += 2;
      const rows: string[][] = [];
      while (
        i < lines.length &&
        lines[i].trim() !== '' &&
        lines[i].includes('|') &&
        !HEADING_RE.test(lines[i]) &&
        !QUOTE_RE.test(lines[i]) &&
        !HR_RE.test(lines[i])
      ) {
        rows.push(splitTableCells(lines[i]));
        i++;
      }
      nodes.push(
        <div key={`${keyPrefix}-tbl-${i}`} className="agent-md-table-wrap" data-agent-md-table="">
          <table className="agent-md-table">
            <thead>
              <tr>
                {Array.from({ length: colCount }, (_, colIdx) => (
                  <th key={colIdx} style={alignments[colIdx] ? { textAlign: alignments[colIdx] } : undefined}>
                    {renderInline(headerCells[colIdx] ?? '', onPreviewImage)}
                  </th>
                ))}
              </tr>
            </thead>
            {rows.length > 0 && (
              <tbody>
                {rows.map((row, rowIdx) => (
                  <tr key={rowIdx}>
                    {Array.from({ length: colCount }, (_, colIdx) => (
                      <td key={colIdx} style={alignments[colIdx] ? { textAlign: alignments[colIdx] } : undefined}>
                        {renderInline(row[colIdx] ?? '', onPreviewImage)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            )}
          </table>
        </div>,
      );
      continue;
    }

    if (QUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && QUOTE_RE.test(lines[i])) {
        quoteLines.push(lines[i].replace(QUOTE_RE, ''));
        i++;
      }
      nodes.push(
        <blockquote key={`${keyPrefix}-q-${i}`} className="agent-md-quote">
          {quoteLines.map((ql, idx) => (
            <div key={idx}>{renderInline(ql, onPreviewImage)}</div>
          ))}
        </blockquote>,
      );
      continue;
    }

    if (UL_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length && UL_RE.test(lines[i])) {
        items.push(lines[i].replace(UL_RE, ''));
        i++;
      }
      nodes.push(
        <ul key={`${keyPrefix}-ul-${i}`} className="agent-md-list">
          {items.map((item, idx) => {
            const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(item);
            if (taskMatch) {
              const checked = taskMatch[1].toLowerCase() === 'x';
              return (
                <li key={idx} className="agent-md-task">
                  <input type="checkbox" checked={checked} readOnly tabIndex={-1} />
                  <span>{renderInline(taskMatch[2], onPreviewImage)}</span>
                </li>
              );
            }
            return <li key={idx}>{renderInline(item, onPreviewImage)}</li>;
          })}
        </ul>,
      );
      continue;
    }

    if (OL_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length && OL_RE.test(lines[i])) {
        items.push(lines[i].replace(OL_RE, ''));
        i++;
      }
      nodes.push(
        <ol key={`${keyPrefix}-ol-${i}`} className="agent-md-list ordered">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, onPreviewImage)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !HEADING_RE.test(lines[i]) &&
      !HR_RE.test(lines[i]) &&
      !QUOTE_RE.test(lines[i]) &&
      !UL_RE.test(lines[i]) &&
      !OL_RE.test(lines[i]) &&
      !isStandaloneValidImage(lines[i]) &&
      !isTableStart(lines, i)
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    nodes.push(
      <p key={`${keyPrefix}-p-${i}`} className="agent-md-p">
        {paraLines.map((pl, idx) => (
          <Fragment key={idx}>
            {idx > 0 && <br />}
            {renderInline(pl, onPreviewImage)}
          </Fragment>
        ))}
      </p>,
    );
  }
  return nodes;
}

export function SimpleMarkdown({
  text,
  onPreviewImage,
}: {
  text: string;
  onPreviewImage?: (src: string) => void;
}) {
  if (!text) return null;
  const parts: ReactNode[] = [];
  const fenceRe = /```([a-zA-Z0-9_.-]*)[ \t]*\r?\n([\s\S]*?)```/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let blockIdx = 0;

  while ((match = fenceRe.exec(text)) !== null) {
    if (match.index > last) {
      parts.push(...renderTextBlocks(text.slice(last, match.index), `t-${blockIdx++}`, onPreviewImage));
    }
    parts.push(<CodeBlock key={`cb-${blockIdx++}`} lang={match[1] ?? ''} code={match[2].replace(/\r?\n$/, '')} />);
    last = fenceRe.lastIndex;
  }
  if (last < text.length) {
    const tail = text.slice(last);
    const unclosedMatch = /(?:^|\r?\n)```([a-zA-Z0-9_.-]*)[ \t]*\r?\n([\s\S]*)$/.exec(tail);
    if (unclosedMatch) {
      const before = tail.slice(0, unclosedMatch.index);
      if (before.trim()) {
        parts.push(...renderTextBlocks(before, `tail-${blockIdx++}`, onPreviewImage));
      }
      parts.push(
        <CodeBlock
          key={`cb-stream-${blockIdx++}`}
          lang={unclosedMatch[1] ?? ''}
          code={unclosedMatch[2].replace(/\r?\n$/, '')}
        />,
      );
    } else {
      parts.push(...renderTextBlocks(tail, `tail-${blockIdx++}`, onPreviewImage));
    }
  }

  return <div className="agent-md">{parts}</div>;
}
