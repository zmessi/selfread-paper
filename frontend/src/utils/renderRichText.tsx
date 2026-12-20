import React from 'react';
import katex from 'katex';
import type { HighlightItem } from '../api/client';

export interface RenderOpts {
  onCitationHover?: (keys: string[], rect: DOMRect) => void;
  onCitationLeave?: () => void;
  onCitationClick?: (firstKey: string) => void;
  highlights?: HighlightItem[];
  onHighlightClick?: (hl: HighlightItem, rect: DOMRect) => void;
}

function parseCitationKeys(inner: string): string[] {
  const keys: string[] = [];
  for (const part of inner.split(/\s*,\s*/)) {
    if (part.includes('-') || part.includes('–')) {
      const [a, b] = part.split(/\s*[-–]\s*/).map((x) => parseInt(x, 10));
      if (!Number.isNaN(a) && !Number.isNaN(b) && b > a && b - a <= 20) {
        for (let n = a; n <= b; n++) keys.push(String(n));
        continue;
      }
    }
    if (/^\d+$/.test(part)) keys.push(part);
  }
  return keys;
}

// Pattern source for inline math ($...$), inline code (`...`), bold (**...**), italic (*...*), and citations ([19], [6, 31])
const INLINE_TOKEN_PATTERN =
  '(\\$\\$[^$]+\\$\\$|\\$[^$\\n]+?\\$|`[^`\\n]+`|\\*\\*[^*\\n]+?\\*\\*|\\*[^*\\n]+?\\*|\\[\\d{1,3}(?:\\s*[,–\\-]\\s*\\d{1,3})*\\])';

interface TextSpanMatch {
  start: number;
  end: number;
  hl: HighlightItem;
}

function collectPlainText(nodes: React.ReactNode[]): string {
  let out = '';
  const walk = (n: React.ReactNode) => {
    if (typeof n === 'string') {
      out += n;
    } else if (Array.isArray(n)) {
      n.forEach(walk);
    } else if (React.isValidElement(n)) {
      const props = n.props as { children?: React.ReactNode; dangerouslySetInnerHTML?: unknown };
      if (!props.dangerouslySetInnerHTML && props.children !== undefined) {
        walk(props.children);
      }
    }
  };
  nodes.forEach(walk);
  return out;
}

function computeHighlightRanges(fullText: string, highlights: HighlightItem[]): TextSpanMatch[] {
  if (!fullText || !highlights.length) return [];
  // Longer quotes take precedence to prevent shorter highlights from shadowing them
  const ordered = [...highlights].sort((a, b) => b.quote.length - a.quote.length);
  const ranges: TextSpanMatch[] = [];

  for (const hl of ordered) {
    const q = hl.quote.trim();
    if (!q) continue;
    let searchFrom = 0;
    while (searchFrom < fullText.length) {
      const idx = fullText.indexOf(q, searchFrom);
      if (idx === -1) break;
      const end = idx + q.length;
      const overlaps = ranges.some((r) => idx < r.end && end > r.start);
      if (!overlaps) {
        ranges.push({ start: idx, end, hl });
        break; // Highlight first non-overlapping match for this highlight record
      }
      searchFrom = idx + 1;
    }
  }
  return ranges.sort((a, b) => a.start - b.start);
}

function applyHighlightsToNodes(
  nodes: React.ReactNode[],
  highlights: HighlightItem[],
  onHighlightClick?: (hl: HighlightItem, rect: DOMRect) => void
): React.ReactNode[] {
  const fullText = collectPlainText(nodes);
  const ranges = computeHighlightRanges(fullText, highlights);
  if (ranges.length === 0) return nodes;

  let offset = 0;
  let keySeq = 0;

  const transformNode = (node: React.ReactNode): React.ReactNode => {
    if (typeof node === 'string') {
      const segStart = offset;
      const segEnd = offset + node.length;
      offset = segEnd;

      const overlapping = ranges.filter((r) => r.start < segEnd && r.end > segStart);
      if (overlapping.length === 0) return node;

      const parts: React.ReactNode[] = [];
      let cursor = segStart;
      for (const r of overlapping) {
        const s = Math.max(segStart, r.start);
        const e = Math.min(segEnd, r.end);
        if (s > cursor) {
          parts.push(node.slice(cursor - segStart, s - segStart));
        }
        if (e > s) {
          const hl = r.hl;
          const hasNote = Boolean(hl.note && hl.note.trim());
          parts.push(
            <mark
              key={`hl-${hl.id}-${keySeq++}`}
              data-highlight-id={hl.id}
              className={`sr-hl sr-hl-${hl.color} ${hasNote ? 'sr-hl-has-note' : ''}`}
              title={hasNote ? `笔记：${hl.note}` : '点击修改颜色、添加笔记或删除高亮'}
              onClick={(ev) => {
                ev.stopPropagation();
                onHighlightClick?.(hl, ev.currentTarget.getBoundingClientRect());
              }}
            >
              {node.slice(s - segStart, e - segStart)}
            </mark>
          );
        }
        cursor = Math.max(cursor, e);
      }
      if (cursor < segEnd) {
        parts.push(node.slice(cursor - segStart));
      }
      return <React.Fragment key={`hlf-${keySeq++}`}>{parts}</React.Fragment>;
    }

    if (Array.isArray(node)) {
      return node.map(transformNode);
    }

    if (React.isValidElement(node)) {
      const props = node.props as { children?: React.ReactNode; dangerouslySetInnerHTML?: unknown };
      if (props.dangerouslySetInnerHTML || props.children === undefined) {
        return node;
      }
      const nextChildren = transformNode(props.children);
      return React.cloneElement(node as React.ReactElement<any>, undefined, nextChildren);
    }

    return node;
  };

  return nodes.map(transformNode);
}

export function renderRichInline(text: string, opts: RenderOpts = {}, depth = 0): React.ReactNode[] {
  if (!text) return [];
  if (depth > 4) return [text];

  const regex = new RegExp(INLINE_TOKEN_PATTERN, 'g');
  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const tok = match[0];
    const key = `${depth}-${match.index}-${tok.slice(0, 8)}`;

    if (tok.startsWith('$$') && tok.endsWith('$$')) {
      const latex = tok.slice(2, -2);
      try {
        const html = katex.renderToString(latex, { throwOnError: false, displayMode: false });
        nodes.push(<span key={key} dangerouslySetInnerHTML={{ __html: html }} />);
      } catch {
        nodes.push(<code key={key}>{tok}</code>);
      }
    } else if (tok.startsWith('$') && tok.endsWith('$')) {
      const latex = tok.slice(1, -1);
      try {
        const html = katex.renderToString(latex, { throwOnError: false, displayMode: false });
        nodes.push(<span key={key} className="mx-0.5" dangerouslySetInnerHTML={{ __html: html }} />);
      } catch {
        nodes.push(<code key={key}>{tok}</code>);
      }
    } else if (tok.startsWith('`') && tok.endsWith('`')) {
      nodes.push(
        <code
          key={key}
          className="px-1.5 py-0.5 rounded text-[0.88em] bg-black/5 dark:bg-white/10 font-mono"
        >
          {tok.slice(1, -1)}
        </code>
      );
    } else if (tok.startsWith('**') && tok.endsWith('**')) {
      nodes.push(
        <strong key={key} className="font-semibold">
          {renderRichInline(tok.slice(2, -2), { ...opts, highlights: undefined }, depth + 1)}
        </strong>
      );
    } else if (tok.startsWith('*') && tok.endsWith('*')) {
      nodes.push(
        <em key={key} className="italic">
          {renderRichInline(tok.slice(1, -1), { ...opts, highlights: undefined }, depth + 1)}
        </em>
      );
    } else if (tok.startsWith('[') && tok.endsWith(']')) {
      const refKeys = parseCitationKeys(tok.slice(1, -1));
      nodes.push(
        <span
          key={key}
          className="citation-chip font-medium"
          onMouseEnter={(e) => opts.onCitationHover?.(refKeys, e.currentTarget.getBoundingClientRect())}
          onMouseLeave={() => opts.onCitationLeave?.()}
          onClick={(e) => {
            e.stopPropagation();
            if (refKeys[0]) opts.onCitationClick?.(refKeys[0]);
          }}
        >
          {tok}
        </span>
      );
    } else {
      nodes.push(tok);
    }

    lastIndex = match.index + tok.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  if (depth === 0 && opts.highlights && opts.highlights.length > 0) {
    return applyHighlightsToNodes(nodes, opts.highlights, opts.onHighlightClick);
  }
  return nodes;
}

export function renderDisplayFormula(latex: string): string {
  try {
    return katex.renderToString(latex, { throwOnError: false, displayMode: true });
  } catch {
    return latex;
  }
}
