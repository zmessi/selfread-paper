import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Copy,
  Download,
  Edit3,
  Eye,
  EyeOff,
  Highlighter,
  History,
  Lightbulb,
  Loader2,
  Menu,
  MessageSquarePlus,
  Pause,
  Pin,
  Play,
  RotateCcw,
  Settings,
  Square,
  StickyNote,
  Trash2,
  Type,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  api,
  HighlightColor,
  HighlightItem,
  PaperBlock,
  PaperDetail,
  TranslateEstimate,
  TranslationRecord,
} from '../../api/client';
import { DisplayMode, ThemeMode, TranslationStyle, useAppStore } from '../../stores/useAppStore';
import { renderDisplayFormula, renderRichInline } from '../../utils/renderRichText';

const SAFE_TABLE_TAGS = new Set([
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'caption',
  'colgroup',
  'col',
  'br',
  'sup',
  'sub',
  'b',
  'strong',
  'i',
  'em',
  'u',
  'code',
  'span',
  'p',
  'div',
]);
const SAFE_TABLE_ATTRS = new Set(['colspan', 'rowspan', 'align', 'valign', 'scope']);

function sanitizeTableHtml(rawHtml: string): string {
  if (typeof DOMParser === 'undefined') return '';
  const doc = new DOMParser().parseFromString(rawHtml, 'text/html');
  const walk = (node: Node): Node | null => {
    if (node.nodeType === Node.TEXT_NODE) {
      return document.createTextNode(node.textContent || '');
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return null;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'iframe' || tag === 'object' || tag === 'embed') {
      return null;
    }
    if (!SAFE_TABLE_TAGS.has(tag)) {
      const frag = document.createDocumentFragment();
      el.childNodes.forEach((child) => {
        const clean = walk(child);
        if (clean) frag.appendChild(clean);
      });
      return frag;
    }
    const cleanEl = document.createElement(tag);
    for (const attr of Array.from(el.attributes)) {
      if (SAFE_TABLE_ATTRS.has(attr.name.toLowerCase())) {
        cleanEl.setAttribute(attr.name.toLowerCase(), attr.value);
      }
    }
    el.childNodes.forEach((child) => {
      const clean = walk(child);
      if (clean) cleanEl.appendChild(clean);
    });
    return cleanEl;
  };
  const container = document.createElement('div');
  doc.body.childNodes.forEach((child) => {
    const clean = walk(child);
    if (clean) container.appendChild(clean);
  });
  return container.innerHTML;
}

function renderMarkdownTable(raw: string): React.ReactNode {
  const lines = raw
    .trim()
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    return <pre className="text-xs font-mono whitespace-pre-wrap opacity-85">{raw}</pre>;
  }
  const splitRow = (line: string) =>
    line
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim());

  const headers = splitRow(lines[0]);
  const isSep = /^[\s|:\-]+$/.test(lines[1]);
  const bodyLines = isSep ? lines.slice(2) : lines.slice(1);

  return (
    <table className="w-full text-xs border-collapse">
      <thead>
        <tr>
          {headers.map((h, i) => (
            <th
              key={i}
              className="border px-2.5 py-1.5 text-left font-semibold"
              style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
            >
              {renderRichInline(h)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {bodyLines.map((ln, rIdx) => {
          const cells = splitRow(ln);
          return (
            <tr key={rIdx}>
              {cells.map((c, cIdx) => (
                <td
                  key={cIdx}
                  className="border px-2.5 py-1.5"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  {renderRichInline(c)}
                </td>
              ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

const HIGHLIGHT_SWATCHES: { color: HighlightColor; label: string; bg: string }[] = [
  { color: 'yellow', label: '明黄', bg: '#FDE047' },
  { color: 'green', label: '嫩绿', bg: '#86EFAC' },
  { color: 'blue', label: '晴蓝', bg: '#93C5FD' },
  { color: 'pink', label: '樱粉', bg: '#F9A8D4' },
  { color: 'purple', label: '丁香紫', bg: '#D8B4FE' },
];

function getSwatchBg(color: HighlightColor): string {
  return HIGHLIGHT_SWATCHES.find((s) => s.color === color)?.bg || '#FDE047';
}

interface Props {
  paperId: string;
}

export const PaperReader: React.FC<Props> = ({ paperId }) => {
  const {
    papers,
    models,
    prompts,
    selectedModelId,
    selectedPromptId,
    setSelectedModelId,
    setSelectedPromptId,
    displayMode,
    setDisplayMode,
    translationStyle,
    setTranslationStyle,
    theme,
    setTheme,
    fontSize,
    setFontSize,
    openPaper,
    openApiDrawer,
    refreshPapers,
    showToast,
  } = useAppStore();

  const [detail, setDetail] = useState<PaperDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarTab, setSidebarTab] = useState<'toc' | 'notes' | 'switch'>('toc');
  const [notesFilter, setNotesFilter] = useState<'all' | 'highlights' | 'notes'>('all');

  // Streaming & job state
  const [streamingMap, setStreamingMap] = useState<Record<string, string>>({});
  const [jobState, setJobState] = useState({ active: false, paused: false, total: 0, completed: 0, reused: 0 });

  // Launch Popover (translation-time selection & zero-waste estimate)
  const [launchOpen, setLaunchOpen] = useState(false);
  const [launchMode, setLaunchMode] = useState<'batch' | 'large_batch' | 'single'>('batch');
  const [launchPolicy, setLaunchPolicy] = useState<'skip_translated' | 'reuse_exact_cache' | 'force_retranslate'>(
    'skip_translated'
  );
  const [estimate, setEstimate] = useState<TranslateEstimate | null>(null);
  const [estimating, setEstimating] = useState(false);

  // Typography popover
  const [typoOpen, setTypoOpen] = useState(false);

  // Per-block UI states
  const [hiddenTrBlocks, setHiddenTrBlocks] = useState<Set<string>>(new Set());
  const [editingBlockId, setEditingBlockId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [blockMenuId, setBlockMenuId] = useState<string | null>(null);
  const [historyBlockId, setHistoryBlockId] = useState<string | null>(null);
  const [historyVersions, setHistoryVersions] = useState<any[]>([]);

  // Figure Lightbox & PiP Pin
  const [lightboxSrc, setLightboxSrc] = useState<{ src: string; caption: string } | null>(null);
  const [pinnedFig, setPinnedFig] = useState<{ src: string; caption: string } | null>(null);

  // Citation hover popover
  const [citeHover, setCiteHover] = useState<{ keys: string[]; x: number; y: number } | null>(null);

  // Text-selection highlight toolbar & active highlight popover
  const [selectionToolbar, setSelectionToolbar] = useState<{
    blockId: string;
    target: 'original' | 'translation';
    quote: string;
    x: number;
    y: number;
  } | null>(null);
  const [activeHlPopover, setActiveHlPopover] = useState<{
    hl: HighlightItem;
    x: number;
    y: number;
  } | null>(null);
  const [hlNoteDraft, setHlNoteDraft] = useState('');
  const [savingHlNote, setSavingHlNote] = useState(false);

  // Per-block note editor
  const [noteEditingBlockId, setNoteEditingBlockId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [flashBlockId, setFlashBlockId] = useState<string | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement>(null);

  // Load paper detail
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setStreamingMap({});
    setLaunchOpen(false);
    setBlockMenuId(null);
    setSelectionToolbar(null);
    setActiveHlPopover(null);
    setNoteEditingBlockId(null);
    api
      .getPaper(paperId)
      .then((data) => {
        if (!alive) return;
        setDetail(data);
        setLoading(false);
        // Restore last read block if present
        if (data.paper.last_read_block_id) {
          window.setTimeout(() => {
            document
              .getElementById(`block-${data.paper.last_read_block_id}`)
              ?.scrollIntoView({ behavior: 'auto', block: 'start' });
          }, 80);
        }
      })
      .catch((e) => {
        if (!alive) return;
        setLoading(false);
        showToast(e.message || '加载论文失败');
      });
    return () => {
      alive = false;
    };
  }, [paperId]);

  // Subscribe to SSE translation stream
  useEffect(() => {
    const es = new EventSource(`/api/papers/${paperId}/translate/stream`);
    es.onmessage = (e) => {
      try {
        const ev = JSON.parse(e.data);
        if (ev.type === 'connected' && ev.status) {
          setJobState(ev.status);
        } else if (ev.type === 'job_started') {
          setJobState({ active: true, paused: false, total: ev.total, completed: 0, reused: 0 });
        } else if (ev.type === 'job_progress') {
          setJobState((prev) => ({
            ...prev,
            active: true,
            total: ev.total,
            completed: ev.completed,
            reused: ev.reused,
          }));
        } else if (ev.type === 'job_finished') {
          setJobState((prev) => ({ ...prev, active: false, paused: false }));
          refreshPapers();
        } else if (ev.type === 'block_started') {
          setStreamingMap((prev) => ({ ...prev, [ev.block_id]: '' }));
        } else if (ev.type === 'block_delta') {
          setStreamingMap((prev) => ({ ...prev, [ev.block_id]: (prev[ev.block_id] || '') + ev.delta }));
        } else if (ev.type === 'block_completed' || ev.type === 'block_reused') {
          const tr = ev.translation;
          setStreamingMap((prev) => {
            const next = { ...prev };
            delete next[ev.block_id];
            return next;
          });
          setDetail((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              blocks: prev.blocks.map((b) =>
                b.id === ev.block_id
                  ? {
                      ...b,
                      translation: {
                        id: tr.id,
                        translated_text: tr.translated_text,
                        prompt_profile_id: tr.prompt_profile_id,
                        prompt_name: tr.prompt_name_snapshot || tr.prompt_name || '',
                        model_profile_id: tr.model_profile_id,
                        model_name: tr.model_name_snapshot || tr.model_name || '',
                        is_manual_edited: Boolean(tr.is_manual_edited),
                        created_at: tr.created_at,
                      },
                    }
                  : b
              ),
            };
          });
        } else if (ev.type === 'block_error') {
          setStreamingMap((prev) => {
            const next = { ...prev };
            delete next[ev.block_id];
            return next;
          });
          showToast(`段落翻译出错: ${ev.error}`);
        }
      } catch {
        // ignore keepalive
      }
    };
    return () => es.close();
  }, [paperId]);

  // Viewport priority reporting & reading position persistence
  useEffect(() => {
    if (!detail) return;
    const visibleIds = new Set<string>();
    let timer: number | null = null;
    const obs = new IntersectionObserver(
      (entries) => {
        for (const en of entries) {
          const bid = en.target.getAttribute('data-block-id');
          if (!bid) continue;
          if (en.isIntersecting) visibleIds.add(bid);
          else visibleIds.delete(bid);
        }
        if (timer) window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          const arr = Array.from(visibleIds);
          if (arr.length > 0) {
            if (jobState.active) {
              api.updateViewport(paperId, arr).catch(() => {});
            }
            api.updatePaper(paperId, { last_read_block_id: arr[0] }).catch(() => {});
          }
        }, 600);
      },
      { root: scrollContainerRef.current, threshold: 0.1 }
    );

    const els = scrollContainerRef.current?.querySelectorAll('[data-block-id]') || [];
    els.forEach((el) => obs.observe(el));
    return () => {
      obs.disconnect();
      if (timer) window.clearTimeout(timer);
    };
  }, [detail?.paper.id, jobState.active]);

  // Refresh estimate whenever launch popover opens or selections change
  useEffect(() => {
    if (!launchOpen || !selectedModelId) return;
    setEstimating(true);
    api
      .estimateTranslation(paperId, {
        model_profile_id: selectedModelId,
        prompt_profile_id: selectedPromptId,
        reuse_policy: launchPolicy,
        reuse_cross_paper_cache: true,
        translation_mode: launchMode,
      })
      .then((res) => setEstimate(res))
      .catch(() => {})
      .finally(() => setEstimating(false));
  }, [launchOpen, selectedModelId, selectedPromptId, launchPolicy, launchMode, paperId]);

  const handleStartBatch = async () => {
    if (!selectedModelId) {
      openApiDrawer('models');
      showToast('请先配置一个可用的大模型 API');
      return;
    }
    try {
      await api.startTranslation(paperId, {
        model_profile_id: selectedModelId,
        prompt_profile_id: selectedPromptId,
        reuse_policy: launchPolicy,
        reuse_cross_paper_cache: true,
        translation_mode: launchMode,
      });
      setLaunchOpen(false);
    } catch (e: any) {
      showToast(e.message || '启动翻译失败');
    }
  };

  const handleSingleTranslate = async (
    blockId: string,
    overrideModelId?: string,
    overridePromptId?: string,
    force = true
  ) => {
    const mid = overrideModelId || selectedModelId;
    const pid = overridePromptId || selectedPromptId;
    if (!mid) {
      openApiDrawer('models');
      showToast('请先配置一个大模型 API');
      return;
    }
    setBlockMenuId(null);
    setStreamingMap((prev) => ({ ...prev, [blockId]: '' }));
    try {
      await api.translateBlock(blockId, mid, pid, force);
      refreshPapers();
    } catch (e: any) {
      showToast(e.message || '单段翻译失败');
      setStreamingMap((prev) => {
        const next = { ...prev };
        delete next[blockId];
        return next;
      });
    }
  };

  const handleOpenVersions = async (blockId: string) => {
    setBlockMenuId(null);
    setHistoryBlockId(blockId);
    const res = await api.listBlockTranslations(blockId);
    setHistoryVersions(res.versions || []);
  };

  const handleActivateVersion = async (blockId: string, tid: string) => {
    const res = await api.activateBlockTranslation(blockId, tid);
    const tr = res.translation;
    setDetail((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        blocks: prev.blocks.map((b) =>
          b.id === blockId
            ? {
                ...b,
                translation: {
                  id: tr.id,
                  translated_text: tr.translated_text,
                  prompt_profile_id: tr.prompt_profile_id,
                  prompt_name: tr.prompt_name_snapshot || '',
                  model_profile_id: tr.model_profile_id,
                  model_name: tr.model_name_snapshot || '',
                  is_manual_edited: Boolean(tr.is_manual_edited),
                  created_at: tr.created_at,
                },
              }
            : b
        ),
      };
    });
    setHistoryBlockId(null);
    showToast('已 0 Token 切换为本地历史译文版本');
  };

  const handleSaveManualEdit = async (blockId: string) => {
    const res = await api.saveManualTranslation(blockId, editingText, true);
    const tr = res.translation;
    setDetail((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        blocks: prev.blocks.map((b) =>
          b.id === blockId ? { ...b, translation: tr, translation_locked: true } : b
        ),
      };
    });
    setEditingBlockId(null);
    showToast('已保存人工译文并自动锁定（防止后续重译覆盖）');
  };

  const scrollToBlock = (blockId: string) => {
    document.getElementById(`block-${blockId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setFlashBlockId(blockId);
    window.setTimeout(() => {
      setFlashBlockId((cur) => (cur === blockId ? null : cur));
    }, 1500);
  };

  // Close floating selection toolbar on click outside or scroll
  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest('[data-hl-toolbar="1"]')) {
        setSelectionToolbar(null);
      }
      if (!target?.closest('[data-hl-popover="1"]') && !target?.closest('[data-highlight-id]')) {
        setActiveHlPopover(null);
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    return () => window.removeEventListener('mousedown', onMouseDown);
  }, []);

  const handleCanvasMouseUp = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      return;
    }
    const text = sel.toString().replace(/\s+/g, ' ').trim();
    if (text.length < 2) return;

    const range = sel.getRangeAt(0);
    const startEl =
      range.startContainer.nodeType === Node.ELEMENT_NODE
        ? (range.startContainer as HTMLElement)
        : range.startContainer.parentElement;
    const endEl =
      range.endContainer.nodeType === Node.ELEMENT_NODE
        ? (range.endContainer as HTMLElement)
        : range.endContainer.parentElement;

    const startTarget = startEl?.closest('[data-hl-target]') as HTMLElement | null;
    const endTarget = endEl?.closest('[data-hl-target]') as HTMLElement | null;
    if (!startTarget || !endTarget || startTarget !== endTarget) return;

    const blockEl = startTarget.closest('[data-block-id]') as HTMLElement | null;
    const blockId = blockEl?.getAttribute('data-block-id');
    const targetType = startTarget.getAttribute('data-hl-target') as 'original' | 'translation' | null;
    if (!blockId || !targetType) return;

    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;

    setActiveHlPopover(null);
    setSelectionToolbar({
      blockId,
      target: targetType,
      quote: text,
      x: Math.min(Math.max(140, rect.left + rect.width / 2), window.innerWidth - 160),
      y: Math.max(60, rect.top - 10),
    });
  };

  const handleCreateHighlight = async (
    blockId: string,
    target: 'original' | 'translation',
    quote: string,
    color: HighlightColor,
    openNotePopover = false
  ) => {
    const pos = selectionToolbar ? { x: selectionToolbar.x, y: selectionToolbar.y } : { x: window.innerWidth / 2, y: 160 };
    setSelectionToolbar(null);
    window.getSelection()?.removeAllRanges();
    try {
      const res = await api.createHighlight(blockId, { target, quote, color });
      const created = res.highlight;
      setDetail((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          blocks: prev.blocks.map((b) =>
            b.id === blockId ? { ...b, highlights: [...(b.highlights || []), created] } : b
          ),
        };
      });
      if (openNotePopover) {
        setActiveHlPopover({ hl: created, x: pos.x, y: pos.y + 36 });
        setHlNoteDraft(created.note || '');
      } else {
        showToast('已添加划线高亮');
      }
    } catch (e: any) {
      showToast(e.message || '添加高亮失败');
    }
  };

  const handleUpdateHighlight = async (hl: HighlightItem, updates: { color?: HighlightColor; note?: string }) => {
    setSavingHlNote(true);
    try {
      const res = await api.updateHighlight(hl.id, updates);
      const updated = res.highlight;
      setDetail((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          blocks: prev.blocks.map((b) =>
            b.id === hl.block_id
              ? { ...b, highlights: (b.highlights || []).map((x) => (x.id === updated.id ? updated : x)) }
              : b
          ),
        };
      });
      setActiveHlPopover((prev) => (prev && prev.hl.id === updated.id ? { ...prev, hl: updated } : prev));
      if (updates.note !== undefined) {
        showToast('已保存高亮批注');
      }
    } catch (e: any) {
      showToast(e.message || '更新高亮失败');
    } finally {
      setSavingHlNote(false);
    }
  };

  const handleDeleteHighlight = async (hl: HighlightItem) => {
    try {
      await api.deleteHighlight(hl.id);
      setDetail((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          blocks: prev.blocks.map((b) =>
            b.id === hl.block_id
              ? { ...b, highlights: (b.highlights || []).filter((x) => x.id !== hl.id) }
              : b
          ),
        };
      });
      setActiveHlPopover((prev) => (prev && prev.hl.id === hl.id ? null : prev));
      showToast('已删除划线高亮');
    } catch (e: any) {
      showToast(e.message || '删除高亮失败');
    }
  };

  const openBlockNoteEditor = (block: PaperBlock, quotedPrefix?: string) => {
    setBlockMenuId(null);
    setSelectionToolbar(null);
    const existing = block.annotation?.note_markdown || '';
    const nextDraft = quotedPrefix
      ? existing
        ? `${existing}\n\n> ${quotedPrefix}\n`
        : `> ${quotedPrefix}\n`
      : existing;
    setNoteEditingBlockId(block.id);
    setNoteDraft(nextDraft);
  };

  const handleSaveBlockNote = async (blockId: string, content?: string) => {
    const text = content !== undefined ? content : noteDraft;
    setSavingNote(true);
    try {
      const res = await api.saveAnnotation(blockId, text);
      setDetail((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          blocks: prev.blocks.map((b) => (b.id === blockId ? { ...b, annotation: res.annotation } : b)),
        };
      });
      setNoteEditingBlockId(null);
      setNoteDraft('');
      showToast(res.annotation ? '笔记已保存到本地' : '已清除段落笔记');
    } catch (e: any) {
      showToast(e.message || '保存笔记失败');
    } finally {
      setSavingNote(false);
    }
  };

  const handleHighlightClick = (hl: HighlightItem, rect: DOMRect) => {
    setSelectionToolbar(null);
    setActiveHlPopover({
      hl,
      x: Math.min(Math.max(150, rect.left + rect.width / 2), window.innerWidth - 170),
      y: Math.min(rect.bottom + 10, window.innerHeight - 230),
    });
    setHlNoteDraft(hl.note || '');
  };

  const citationOpts = {
    onCitationHover: (keys: string[], rect: DOMRect) => {
      setCiteHover({ keys, x: Math.min(rect.left, window.innerWidth - 380), y: rect.bottom + 8 });
    },
    onCitationLeave: () => setCiteHover(null),
    onCitationClick: (firstKey: string) => {
      const target = detail?.citations[firstKey]?.target_block_id;
      if (target) scrollToBlock(target);
    },
    onHighlightClick: handleHighlightClick,
  };

  if (loading || !detail) {
    return (
      <div className="flex-1 flex items-center justify-center gap-2 opacity-60">
        <Loader2 className="w-5 h-5 animate-spin" />
        <span className="text-sm">正在加载论文排版...</span>
      </div>
    );
  }

  const totalAuto = detail.blocks.filter((b) => b.auto_translate).length;
  const doneAuto = detail.blocks.filter((b) => b.auto_translate && b.translation).length;
  const remainingAuto = Math.max(0, totalAuto - doneAuto);
  const trStyleClass =
    translationStyle === 'dashed'
      ? 'tr-style-dashed'
      : translationStyle === 'border'
      ? 'tr-style-border'
      : translationStyle === 'card'
      ? 'tr-style-card'
      : '';

  const firstRefIndex = detail.blocks.findIndex((b) => b.zone === 'references' && b.block_type === 'reference_item');
  const allHighlights = detail.blocks.flatMap((b) =>
    (b.highlights || []).map((hl) => ({ hl, block: b }))
  );
  const allNotes = detail.blocks.filter((b) => Boolean(b.annotation && b.annotation.note_markdown.trim()));
  const totalNotesAndHl = allHighlights.length + allNotes.length;

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      {/* Reader Sub-Toolbar (Mode + Model/Prompt Selectors + Translate Button + Typography) */}
      <div
        className="px-4 py-2 border-b flex flex-wrap items-center justify-between gap-2 shrink-0 relative z-20"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center gap-2">
          <button
            onClick={() => setSidebarOpen(!sidebarOpen)}
            className="p-1.5 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            title="展开/收起目录与快速切文"
          >
            <Menu className="w-4 h-4" />
          </button>

          {/* Display Mode Segmented Control */}
          <div
            className="flex items-center rounded-lg border p-0.5 text-xs"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
          >
            {(
              [
                ['interleaved', '逐段对照'],
                ['split', '左右分栏'],
                ['original', '仅原文'],
                ['translation', '仅译文'],
              ] as [DisplayMode, string][]
            ).map(([m, label]) => (
              <button
                key={m}
                onClick={() => setDisplayMode(m)}
                className={`px-2.5 py-1 rounded-md transition cursor-pointer ${
                  displayMode === m ? 'bg-indigo-600 text-white font-medium' : 'opacity-70 hover:opacity-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Center/Right: Direct Translation Model + Prompt Selectors + Launch Button */}
        <div className="flex items-center gap-2 flex-wrap">
          <select
            value={selectedModelId || ''}
            onChange={(e) => {
              if (e.target.value === '__manage__') {
                openApiDrawer('models');
                return;
              }
              setSelectedModelId(e.target.value);
            }}
            className="text-xs px-2.5 py-1.5 rounded-lg border bg-transparent max-w-[160px] cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
            title="选择翻译使用的 API 模型"
          >
            {models.length === 0 && <option value="">未配置 API 模型</option>}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                模型: {m.name}
              </option>
            ))}
            <option value="__manage__">+ 配置/管理 API 模型...</option>
          </select>

          <select
            value={selectedPromptId}
            onChange={(e) => {
              if (e.target.value === '__manage__') {
                openApiDrawer('prompts');
                return;
              }
              setSelectedPromptId(e.target.value);
            }}
            className="text-xs px-2.5 py-1.5 rounded-lg border bg-transparent max-w-[175px] cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
            title="选择翻译提示词模式（通用 / AI 专业）"
          >
            {prompts.map((p) => (
              <option key={p.id} value={p.id}>
                提示词: {p.name}
              </option>
            ))}
            <option value="__manage__">+ 编辑/自定义提示词...</option>
          </select>

          {/* Translate Action / Progress */}
          {jobState.active ? (
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-indigo-600/10 text-indigo-700 dark:text-indigo-300 text-xs font-medium">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>
                翻译中 {jobState.completed}/{jobState.total}
              </span>
              <button
                onClick={() => api.controlTranslation(paperId, jobState.paused ? 'resume' : 'pause')}
                className="p-1 rounded hover:bg-indigo-600/15 cursor-pointer"
                title={jobState.paused ? '继续' : '暂停'}
              >
                {jobState.paused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
              </button>
              <button
                onClick={() => api.controlTranslation(paperId, 'cancel')}
                className="p-1 rounded hover:bg-rose-500/15 text-rose-600 cursor-pointer"
                title="停止"
              >
                <Square className="w-3 h-3" />
              </button>
            </div>
          ) : (
            <div className="relative">
              <button
                onClick={() => setLaunchOpen(!launchOpen)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition cursor-pointer shadow-2xs ${
                  remainingAuto === 0
                    ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                    : 'bg-indigo-600 text-white hover:bg-indigo-700'
                }`}
              >
                {remainingAuto === 0 ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>已全部本地保存 ({doneAuto}/{totalAuto})</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5" />
                    <span>翻译论文 (余 {remainingAuto} 段)</span>
                  </>
                )}
              </button>

              {/* Translate Launch Popover with Zero-Waste Estimate */}
              {launchOpen && (
                <div
                  className="absolute right-0 mt-2 w-80 rounded-xl border shadow-2xl p-4 space-y-3 z-40"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">翻译配置与防重预估</span>
                    <button onClick={() => setLaunchOpen(false)} className="opacity-60 hover:opacity-100">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="space-y-2 text-xs">
                    <div>
                      <span className="opacity-65 block mb-1">API 模型：</span>
                      <select
                        value={selectedModelId || ''}
                        onChange={(e) => setSelectedModelId(e.target.value)}
                        className="w-full px-2 py-1 rounded border bg-transparent"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        {models.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name} ({m.model_name})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <span className="opacity-65 block mb-1">提示词模式：</span>
                      <select
                        value={selectedPromptId}
                        onChange={(e) => setSelectedPromptId(e.target.value)}
                        className="w-full px-2 py-1 rounded border bg-transparent"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        {prompts.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <span className="opacity-65 block mb-1">请求打包模式（降并发 / 省 RPM）：</span>
                      <select
                        value={launchMode}
                        onChange={(e) => setLaunchMode(e.target.value as any)}
                        className="w-full px-2 py-1 rounded border bg-transparent"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        <option value="batch">打包批量翻译（推荐 · 约 8–14 段合并为 1 次请求）</option>
                        <option value="large_batch">超大一次性打包（约 20–28 段合并为 1 次请求）</option>
                        <option value="single">逐段并发流式（每段 1 次请求，打字机最实时）</option>
                      </select>
                    </div>
                    <div>
                      <span className="opacity-65 block mb-1">本地缓存防重策略：</span>
                      <select
                        value={launchPolicy}
                        onChange={(e) => setLaunchPolicy(e.target.value as any)}
                        className="w-full px-2 py-1 rounded border bg-transparent"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        <option value="skip_translated">跳过已译段落（推荐，绝不二次浪费 Token）</option>
                        <option value="reuse_exact_cache">切换为当前模型/提示词（命中历史缓存 0 Token）</option>
                        <option value="force_retranslate">强制重译全部未锁定段落（消耗 Token）</option>
                      </select>
                    </div>
                  </div>

                  {/* Estimate Summary Box */}
                  <div
                    className="p-2.5 rounded-lg text-[11px] space-y-1"
                    style={{ backgroundColor: 'var(--bg-surface)' }}
                  >
                    {estimating || !estimate ? (
                      <div className="opacity-60 flex items-center gap-1.5">
                        <Loader2 className="w-3 h-3 animate-spin" /> 正在计算本地缓存命中...
                      </div>
                    ) : (
                      <>
                        <div className="flex justify-between">
                          <span className="opacity-70">本地已有译文（跳过，0 Token）</span>
                          <span className="font-semibold text-emerald-600">
                            {estimate.skipped_local_count + estimate.reused_cache_count} 段
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="opacity-70">参考文献（默认跳过）</span>
                          <span className="font-medium">{estimate.skipped_reference_count} 条</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="opacity-70">本次需新调用 API</span>
                          <span className="font-semibold text-indigo-600">{estimate.pending_new_count} 段</span>
                        </div>
                        {estimate.pending_new_count > 0 && (
                          <>
                            <div className="flex justify-between pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                              <span className="opacity-75">预计 API 请求次数</span>
                              <span className="font-semibold text-indigo-600">
                                仅 {estimate.estimated_requests} 次
                                {launchMode !== 'single' && estimate.pending_new_count > estimate.estimated_requests
                                  ? `（省 ${estimate.pending_new_count - estimate.estimated_requests} 次并发）`
                                  : ''}
                              </span>
                            </div>
                            <div className="flex justify-between opacity-75">
                              <span>预计消耗 Token</span>
                              <span>
                                ~{(estimate.estimated_input_tokens / 1000).toFixed(1)}k 入 / ~
                                {(estimate.estimated_output_tokens / 1000).toFixed(1)}k 出
                              </span>
                            </div>
                          </>
                        )}
                      </>
                    )}
                  </div>

                  <button
                    onClick={handleStartBatch}
                    disabled={estimate?.pending_new_count === 0 && estimate?.reused_cache_count === 0}
                    className="w-full py-2 rounded-lg text-xs font-medium bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
                  >
                    {estimate && estimate.pending_new_count === 0 && estimate.reused_cache_count === 0
                      ? '全部段落已保存在本地，无需翻译'
                      : '开始翻译'}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Typography & Theme Settings */}
          <div className="relative">
            <button
              onClick={() => setTypoOpen(!typoOpen)}
              className="p-1.5 rounded-lg border hover:bg-black/5 cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
              title="排版、译文样式与护眼主题"
            >
              <Type className="w-4 h-4" />
            </button>
            {typoOpen && (
              <div
                className="absolute right-0 mt-2 w-64 rounded-xl border shadow-xl p-4 space-y-3 z-40 text-xs"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div>
                  <div className="opacity-65 mb-1.5">译文区分样式</div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        ['dashed', '虚线下划线'],
                        ['border', '左侧引导线'],
                        ['card', '柔和底纹'],
                        ['plain', '极简纯文本'],
                      ] as [TranslationStyle, string][]
                    ).map(([st, label]) => (
                      <button
                        key={st}
                        onClick={() => setTranslationStyle(st)}
                        className={`px-2 py-1 rounded border cursor-pointer ${
                          translationStyle === st ? 'bg-indigo-600 text-white border-indigo-600' : ''
                        }`}
                        style={{ borderColor: translationStyle === st ? undefined : 'var(--border-subtle)' }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="opacity-65 mb-1.5">阅读主题</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        ['light', '纯白'],
                        ['sepia', '暖纸'],
                        ['dark', '深色'],
                      ] as [ThemeMode, string][]
                    ).map(([tm, label]) => (
                      <button
                        key={tm}
                        onClick={() => setTheme(tm)}
                        className={`px-2 py-1 rounded border cursor-pointer ${
                          theme === tm ? 'bg-indigo-600 text-white border-indigo-600' : ''
                        }`}
                        style={{ borderColor: theme === tm ? undefined : 'var(--border-subtle)' }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="flex justify-between opacity-65 mb-1">
                    <span>阅读字号</span>
                    <span>{fontSize}px</span>
                  </div>
                  <input
                    type="range"
                    min={13}
                    max={21}
                    value={fontSize}
                    onChange={(e) => setFontSize(Number(e.target.value))}
                    className="w-full accent-indigo-600"
                  />
                </div>
              </div>
            )}
          </div>

          <a
            href={`/api/papers/${paperId}/export/markdown`}
            className="p-1.5 rounded-lg border hover:bg-black/5"
            style={{ borderColor: 'var(--border-subtle)' }}
            title="导出双语 Markdown"
          >
            <Download className="w-4 h-4" />
          </a>
        </div>
      </div>

      {/* Main Content: Collapsible Left Sidebar + Center Reading Canvas */}
      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        {sidebarOpen && (
          <aside
            className="w-64 border-r flex flex-col shrink-0 overflow-hidden"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex border-b text-xs" style={{ borderColor: 'var(--border-subtle)' }}>
              <button
                onClick={() => setSidebarTab('toc')}
                className={`flex-1 py-2 font-medium cursor-pointer border-b-2 ${
                  sidebarTab === 'toc' ? 'border-indigo-600 text-indigo-600' : 'border-transparent opacity-60'
                }`}
              >
                目录
              </button>
              <button
                onClick={() => setSidebarTab('notes')}
                className={`flex-1 py-2 font-medium cursor-pointer border-b-2 ${
                  sidebarTab === 'notes' ? 'border-indigo-600 text-indigo-600' : 'border-transparent opacity-60'
                }`}
              >
                笔记{totalNotesAndHl > 0 ? ` (${totalNotesAndHl})` : ''}
              </button>
              <button
                onClick={() => setSidebarTab('switch')}
                className={`flex-1 py-2 font-medium cursor-pointer border-b-2 ${
                  sidebarTab === 'switch' ? 'border-indigo-600 text-indigo-600' : 'border-transparent opacity-60'
                }`}
              >
                切文 ({papers.length})
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
              {sidebarTab === 'toc' ? (
                detail.toc.length === 0 ? (
                  <div className="p-4 text-xs opacity-50 text-center">未检测到章节标题</div>
                ) : (
                  detail.toc.map((t) => (
                    <button
                      key={t.block_id}
                      onClick={() => scrollToBlock(t.block_id)}
                      className="w-full text-left px-2 py-1.5 rounded-lg text-xs hover:bg-black/5 dark:hover:bg-white/5 transition cursor-pointer"
                      style={{ paddingLeft: `${Math.max(0, t.level - 1) * 12 + 8}px` }}
                    >
                      <div className="truncate font-medium">
                        {t.title}
                        {t.zone === 'references' && (
                          <span className="ml-1 text-[10px] opacity-50">(跳过)</span>
                        )}
                      </div>
                      {t.title_zh && <div className="truncate text-[11px] opacity-55">{t.title_zh}</div>}
                    </button>
                  ))
                )
              ) : sidebarTab === 'notes' ? (
                <div className="space-y-2.5 p-1">
                  <div className="flex items-center gap-1 text-[11px]">
                    {(
                      [
                        ['all', `全部 (${totalNotesAndHl})`],
                        ['highlights', `高亮 (${allHighlights.length})`],
                        ['notes', `笔记 (${allNotes.length})`],
                      ] as const
                    ).map(([k, label]) => (
                      <button
                        key={k}
                        onClick={() => setNotesFilter(k)}
                        className={`px-2 py-0.5 rounded-full border cursor-pointer transition ${
                          notesFilter === k
                            ? 'bg-indigo-600 text-white border-indigo-600'
                            : 'opacity-70 hover:opacity-100'
                        }`}
                        style={{ borderColor: notesFilter === k ? undefined : 'var(--border-subtle)' }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  {totalNotesAndHl === 0 ? (
                    <div className="p-4 text-xs opacity-55 text-center space-y-1.5">
                      <Highlighter className="w-6 h-6 mx-auto opacity-40" />
                      <div>暂无划线高亮或笔记</div>
                      <div className="text-[11px] opacity-75">
                        在正文中选中文字即可划线高亮，或点击段落右侧笔记图标添加阅读笔记
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {(notesFilter === 'all' || notesFilter === 'highlights') &&
                        allHighlights.map(({ hl }) => (
                          <div
                            key={hl.id}
                            onClick={() => scrollToBlock(hl.block_id)}
                            className="group p-2.5 rounded-lg border text-xs space-y-1.5 cursor-pointer hover:border-indigo-500/50 transition"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              borderColor: 'var(--border-subtle)',
                              borderLeftWidth: 3,
                              borderLeftColor: getSwatchBg(hl.color),
                            }}
                          >
                            <div className="flex items-start justify-between gap-1.5">
                              <span className="text-[10px] opacity-55">
                                {hl.target === 'translation' ? '译文高亮' : '原文高亮'}
                              </span>
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDeleteHighlight(hl);
                                }}
                                className="opacity-0 group-hover:opacity-75 hover:opacity-100 hover:text-rose-500 p-0.5 cursor-pointer"
                                title="删除高亮"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                            <div className="line-clamp-3 leading-relaxed opacity-90">“{hl.quote}”</div>
                            {hl.note && (
                              <div className="text-[11px] px-2 py-1 rounded bg-indigo-500/8 text-indigo-700 dark:text-indigo-300 whitespace-pre-wrap">
                                {hl.note}
                              </div>
                            )}
                          </div>
                        ))}

                      {(notesFilter === 'all' || notesFilter === 'notes') &&
                        allNotes.map((blk) => (
                          <div
                            key={`note-${blk.id}`}
                            onClick={() => scrollToBlock(blk.id)}
                            className="group p-2.5 rounded-lg border text-xs space-y-1.5 cursor-pointer hover:border-amber-500/60 transition"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              borderColor: 'var(--border-subtle)',
                              borderLeftWidth: 3,
                              borderLeftColor: '#F59E0B',
                            }}
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-[10px] text-amber-600 dark:text-amber-400 font-medium flex items-center gap-1">
                                <StickyNote className="w-3 h-3" /> 段落笔记
                              </span>
                              <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100">
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    scrollToBlock(blk.id);
                                    openBlockNoteEditor(blk);
                                  }}
                                  className="p-0.5 hover:text-indigo-600 cursor-pointer"
                                  title="编辑笔记"
                                >
                                  <Edit3 className="w-3 h-3" />
                                </button>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleSaveBlockNote(blk.id, '');
                                  }}
                                  className="p-0.5 hover:text-rose-500 cursor-pointer"
                                  title="删除笔记"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                            </div>
                            <div className="whitespace-pre-wrap leading-relaxed">
                              {blk.annotation?.note_markdown}
                            </div>
                            <div className="text-[10px] opacity-50 truncate">{blk.content_raw}</div>
                          </div>
                        ))}
                    </div>
                  )}
                </div>
              ) : (
                papers.map((p) => (
                  <button
                    key={p.id}
                    onClick={() => openPaper(p.id)}
                    className={`w-full text-left px-2.5 py-2 rounded-lg text-xs transition cursor-pointer ${
                      p.id === paperId
                        ? 'bg-indigo-600/12 text-indigo-700 dark:text-indigo-300 font-medium'
                        : 'hover:bg-black/5 dark:hover:bg-white/5'
                    }`}
                  >
                    <div className="truncate flex items-center gap-1.5">
                      <BookOpen className="w-3 h-3 shrink-0 opacity-60" />
                      <span className="truncate">{p.title}</span>
                    </div>
                    <div className="text-[10px] opacity-55 mt-0.5 pl-4">
                      本地译文 {p.translated_blocks}/{p.total_translatable_blocks}
                    </div>
                  </button>
                ))
              )}
            </div>
          </aside>
        )}

        {/* Reading Canvas */}
        <div ref={scrollContainerRef} className="flex-1 overflow-y-auto px-6 sm:px-10 py-8">
          <article
            onMouseUp={handleCanvasMouseUp}
            className={`mx-auto ${displayMode === 'split' ? 'max-w-5xl' : 'max-w-[820px]'} space-y-6 pb-28`}
          >
            {detail.blocks.map((block, idx) => {
              const streamText = streamingMap[block.id];
              const isStreaming = streamText !== undefined;
              const activeTrText = isStreaming ? streamText : block.translation?.translated_text || '';
              const isHiddenTr = hiddenTrBlocks.has(block.id);

              const showOriginal = displayMode !== 'translation' || !activeTrText;
              const showTranslation =
                displayMode !== 'original' && (Boolean(activeTrText) || isStreaming) && !isHiddenTr;

              // References zone banner before first reference item
              const refBanner =
                idx === firstRefIndex ? (
                  <div
                    key="ref-banner"
                    className="px-4 py-2.5 rounded-xl border text-xs flex items-center justify-between gap-2 my-6"
                    style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                  >
                    <span className="opacity-75">
                      参考文献区已默认跳过自动翻译（节省 Token）。鼠标悬停正文中的引用编号即可预览，点击单条右侧按钮也可按需翻译。
                    </span>
                  </div>
                ) : null;

              if (block.block_type === 'formula') {
                return (
                  <React.Fragment key={block.id}>
                    {refBanner}
                    <div
                      id={`block-${block.id}`}
                      data-block-id={block.id}
                      className="py-3 overflow-x-auto text-center"
                      dangerouslySetInnerHTML={{ __html: renderDisplayFormula(block.content_raw) }}
                    />
                  </React.Fragment>
                );
              }

              if (block.block_type === 'code') {
                return (
                  <React.Fragment key={block.id}>
                    {refBanner}
                    <pre
                      id={`block-${block.id}`}
                      data-block-id={block.id}
                      className="p-4 rounded-xl border text-xs font-mono overflow-x-auto"
                      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                    >
                      <code>{block.content_raw}</code>
                    </pre>
                  </React.Fragment>
                );
              }

              if (block.block_type === 'figure') {
                const imgPath = block.meta?.image_path || '';
                const imgSrc = imgPath.startsWith('http')
                  ? imgPath
                  : `/api/papers/${paperId}/assets/${imgPath}`;
                const isEqImg = Boolean(block.meta?.is_equation_image);
                const isTblImg = Boolean(block.meta?.is_table_image);

                if (isEqImg && imgPath) {
                  return (
                    <React.Fragment key={block.id}>
                      {refBanner}
                      <div
                        id={`block-${block.id}`}
                        data-block-id={block.id}
                        className="my-3 py-2 flex justify-center"
                      >
                        <img
                          src={imgSrc}
                          alt="Equation"
                          className="max-h-[140px] max-w-full object-contain rounded bg-white px-2 py-1"
                        />
                      </div>
                    </React.Fragment>
                  );
                }

                return (
                  <React.Fragment key={block.id}>
                    {refBanner}
                    <figure
                      id={`block-${block.id}`}
                      data-block-id={block.id}
                      className="my-6 p-4 rounded-xl border space-y-3"
                      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                    >
                      {isTblImg && block.content_raw && (
                        <figcaption className="text-left text-[13.5px] font-medium opacity-90 paper-original">
                          {renderRichInline(block.content_raw, citationOpts)}
                        </figcaption>
                      )}
                      {imgPath && (
                        <div className="relative group flex justify-center">
                          <img
                            src={imgSrc}
                            alt={block.content_raw || (isTblImg ? 'Paper Table' : 'Paper Figure')}
                            className="max-h-[520px] object-contain rounded-lg cursor-zoom-in bg-white"
                            onClick={() => setLightboxSrc({ src: imgSrc, caption: block.content_raw })}
                          />
                          <div className="absolute top-2 right-2 flex gap-1.5 opacity-0 group-hover:opacity-100 transition">
                            <button
                              onClick={() => setLightboxSrc({ src: imgSrc, caption: block.content_raw })}
                              className="p-1.5 rounded-lg bg-black/65 text-white hover:bg-black/80 cursor-pointer"
                              title="放大查看"
                            >
                              <ZoomIn className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => setPinnedFig({ src: imgSrc, caption: block.content_raw })}
                              className="p-1.5 rounded-lg bg-black/65 text-white hover:bg-black/80 cursor-pointer"
                              title="钉选到屏幕角落对比阅读"
                            >
                              <Pin className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      )}
                      {!isTblImg && block.content_raw && (
                        <figcaption className="text-center text-[13px] opacity-85 paper-original">
                          {renderRichInline(block.content_raw, citationOpts)}
                        </figcaption>
                      )}
                    </figure>
                  </React.Fragment>
                );
              }

              if (block.block_type === 'table') {
                const capRaw = block.meta?.caption_raw || '';
                return (
                  <React.Fragment key={block.id}>
                    {refBanner}
                    <div
                      id={`block-${block.id}`}
                      data-block-id={block.id}
                      className="my-5 p-4 rounded-xl border space-y-2.5 overflow-x-auto"
                      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                    >
                      {capRaw && (
                        <div className="paper-original font-medium text-[13.5px] opacity-90">
                          {renderRichInline(capRaw, citationOpts)}
                        </div>
                      )}
                      {block.meta?.format === 'html' ? (
                        <div
                          className="text-xs [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:px-2.5 [&_td]:py-1.5 [&_th]:border [&_th]:px-2.5 [&_th]:py-1.5"
                          dangerouslySetInnerHTML={{ __html: sanitizeTableHtml(block.content_raw) }}
                        />
                      ) : (
                        renderMarkdownTable(block.content_raw)
                      )}
                    </div>
                  </React.Fragment>
                );
              }

              if (block.block_type === 'footnote') {
                return (
                  <React.Fragment key={block.id}>
                    {refBanner}
                    <div
                      id={`block-${block.id}`}
                      data-block-id={block.id}
                      className="pl-3 border-l-2 text-xs opacity-65 leading-relaxed paper-original"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      {renderRichInline(block.content_raw, citationOpts)}
                    </div>
                  </React.Fragment>
                );
              }

              const isHeading = block.block_type === 'heading';
              const isRefItem = block.block_type === 'reference_item';
              const isCaption = Boolean(block.meta?.is_caption);
              const blockHighlights = block.highlights || [];
              const origHighlights = blockHighlights.filter((h) => h.target === 'original');
              const trHighlights = blockHighlights.filter((h) => h.target === 'translation');
              const headingClass =
                block.heading_level <= 1
                  ? 'text-2xl font-bold tracking-tight'
                  : block.heading_level === 2
                  ? 'text-xl font-bold pt-4'
                  : 'text-base font-semibold pt-2';

              return (
                <React.Fragment key={block.id}>
                  {refBanner}
                  <div
                    id={`block-${block.id}`}
                    data-block-id={block.id}
                    className={`group relative rounded-lg transition ${
                      flashBlockId === block.id ? 'ring-2 ring-indigo-500/60 bg-indigo-500/5 px-2 -mx-2' : ''
                    } ${
                      isRefItem
                        ? 'py-1 text-xs opacity-85'
                        : isCaption
                        ? 'py-2 px-3.5 rounded-lg border-l-2 border-indigo-400/60 bg-black/[0.02] dark:bg-white/[0.03]'
                        : 'py-1'
                    } ${displayMode === 'split' && !isHeading && !isRefItem ? 'grid grid-cols-2 gap-6 items-start' : 'space-y-2.5'}`}
                  >
                    {/* Original English Block */}
                    {showOriginal && (
                      <div
                        data-hl-target="original"
                        className={`paper-original ${isHeading ? headingClass : ''} ${
                          block.block_type === 'blockquote'
                            ? 'pl-4 border-l-3 border-indigo-400 italic opacity-90'
                            : ''
                        }`}
                        style={
                          !isHeading && !isRefItem
                            ? { fontSize: `${isCaption ? Math.max(13, fontSize - 1.5) : fontSize}px` }
                            : undefined
                        }
                      >
                        {block.block_type === 'list' ? (
                          <div className="space-y-1 whitespace-pre-line">
                            {renderRichInline(block.content_raw, { ...citationOpts, highlights: origHighlights })}
                          </div>
                        ) : (
                          renderRichInline(block.content_raw, { ...citationOpts, highlights: origHighlights })
                        )}
                      </div>
                    )}

                    {/* Translated Chinese Block */}
                    {editingBlockId === block.id ? (
                      <div className="space-y-2">
                        <textarea
                          rows={4}
                          value={editingText}
                          onChange={(e) => setEditingText(e.target.value)}
                          className="w-full p-2.5 text-sm rounded-lg border bg-transparent"
                          style={{ borderColor: 'var(--accent)' }}
                        />
                        <div className="flex justify-end gap-2 text-xs">
                          <button
                            onClick={() => setEditingBlockId(null)}
                            className="px-2.5 py-1 rounded border cursor-pointer"
                            style={{ borderColor: 'var(--border-subtle)' }}
                          >
                            取消
                          </button>
                          <button
                            onClick={() => handleSaveManualEdit(block.id)}
                            className="px-3 py-1 rounded bg-indigo-600 text-white cursor-pointer"
                          >
                            保存并锁定译文
                          </button>
                        </div>
                      </div>
                    ) : (
                      showTranslation && (
                        <div>
                          <div
                            data-hl-target="translation"
                            className={`paper-translation ${isHeading ? 'text-base font-medium opacity-75' : trStyleClass}`}
                            style={!isHeading && !isRefItem ? { fontSize: `${Math.max(13, fontSize - 0.5)}px` } : undefined}
                          >
                            {renderRichInline(activeTrText, { ...citationOpts, highlights: trHighlights })}
                            {isStreaming && (
                              <span className="inline-block w-1.5 h-4 bg-indigo-500 animate-pulse ml-1 align-middle" />
                            )}
                          </div>
                          {block.translation && !isStreaming && !isHeading && (
                            <div className="mt-1 text-[10px] opacity-0 group-hover:opacity-55 transition flex items-center gap-2">
                              <span>
                                本地已保存 · {block.translation.prompt_name || '默认'} ·{' '}
                                {block.translation.model_name || 'API'}
                                {block.translation_locked ? ' · 已锁定' : ''}
                              </span>
                            </div>
                          )}
                        </div>
                      )
                    )}

                    {/* Paragraph Note Card / Editor */}
                    {(noteEditingBlockId === block.id || block.annotation) && (
                      <div
                        className={`rounded-xl border px-3.5 py-2.5 text-xs space-y-2 ${
                          displayMode === 'split' && !isHeading && !isRefItem ? 'col-span-2' : ''
                        }`}
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'rgba(245, 158, 11, 0.35)',
                          borderLeftWidth: 3,
                          borderLeftColor: '#F59E0B',
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-amber-600 dark:text-amber-400 flex items-center gap-1">
                            <StickyNote className="w-3.5 h-3.5" />
                            <span>段落笔记</span>
                          </span>
                          {noteEditingBlockId !== block.id && block.annotation && (
                            <div className="flex items-center gap-1">
                              <button
                                onClick={() => openBlockNoteEditor(block)}
                                className="px-1.5 py-0.5 rounded hover:bg-black/5 opacity-70 hover:opacity-100 cursor-pointer"
                              >
                                编辑
                              </button>
                              <button
                                onClick={() => handleSaveBlockNote(block.id, '')}
                                className="px-1.5 py-0.5 rounded hover:bg-rose-500/10 text-rose-500 opacity-70 hover:opacity-100 cursor-pointer"
                              >
                                删除
                              </button>
                            </div>
                          )}
                        </div>
                        {noteEditingBlockId === block.id ? (
                          <div className="space-y-2">
                            <textarea
                              autoFocus
                              rows={3}
                              value={noteDraft}
                              onChange={(e) => setNoteDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                                  e.preventDefault();
                                  handleSaveBlockNote(block.id);
                                }
                              }}
                              placeholder="写下你的阅读想法、方法总结或疑问（支持多行，Cmd/Ctrl+Enter 保存）..."
                              className="w-full p-2 text-xs rounded-lg border bg-transparent outline-none focus:border-amber-500 leading-relaxed"
                              style={{ borderColor: 'var(--border-subtle)' }}
                            />
                            <div className="flex items-center justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setNoteEditingBlockId(null);
                                  setNoteDraft('');
                                }}
                                className="px-2.5 py-1 rounded border cursor-pointer"
                                style={{ borderColor: 'var(--border-subtle)' }}
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                disabled={savingNote}
                                onClick={() => handleSaveBlockNote(block.id)}
                                className="px-3 py-1 rounded bg-amber-500 text-white hover:bg-amber-600 disabled:opacity-50 cursor-pointer"
                              >
                                {savingNote ? '保存中...' : '保存笔记'}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="whitespace-pre-wrap leading-relaxed opacity-90">
                            {block.annotation?.note_markdown}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Right-Margin Subtle Action Orbs (Translate menu + Quick Note button) */}
                    {block.translatable && (
                      <div
                        className={`absolute -right-9 top-1 flex flex-col gap-1 transition z-10 ${
                          block.annotation || blockMenuId === block.id
                            ? 'opacity-100'
                            : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
                        }`}
                      >
                        <button
                          onClick={() => setBlockMenuId(blockMenuId === block.id ? null : block.id)}
                          className="w-7 h-7 rounded-full border shadow-xs flex items-center justify-center bg-white dark:bg-slate-800 text-indigo-600 hover:bg-indigo-50 cursor-pointer"
                          style={{ borderColor: 'var(--border-subtle)' }}
                          title="段落操作：翻译 / 换模型重译 / 历史版本 / 编辑 / 笔记"
                        >
                          <Lightbulb className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => openBlockNoteEditor(block)}
                          className={`w-7 h-7 rounded-full border shadow-xs flex items-center justify-center cursor-pointer transition ${
                            block.annotation
                              ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-600 border-amber-400/60'
                              : 'bg-white dark:bg-slate-800 text-amber-500 hover:bg-amber-50'
                          }`}
                          style={{ borderColor: block.annotation ? undefined : 'var(--border-subtle)' }}
                          title={block.annotation ? '编辑段落笔记' : '添加段落笔记'}
                        >
                          <StickyNote className="w-3.5 h-3.5" />
                        </button>

                        {blockMenuId === block.id && (
                          <div
                            className="absolute right-0 mt-1 w-52 rounded-xl border shadow-xl p-1.5 text-xs space-y-0.5 z-30"
                            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                          >
                            <button
                              onClick={() => handleSingleTranslate(block.id, undefined, undefined, true)}
                              className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-indigo-500/10 flex items-center gap-2 cursor-pointer"
                            >
                              <RotateCcw className="w-3.5 h-3.5 text-indigo-600" />
                              <span>{block.translation ? '重译此段' : '翻译此段'}</span>
                            </button>
                            {prompts.map((pr) => (
                              <button
                                key={pr.id}
                                onClick={() => handleSingleTranslate(block.id, undefined, pr.id, true)}
                                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-indigo-500/10 flex items-center gap-2 cursor-pointer opacity-85"
                              >
                                <Settings className="w-3.5 h-3.5 opacity-60" />
                                <span className="truncate">用「{pr.name}」译</span>
                              </button>
                            ))}
                            {block.translation && (
                              <>
                                <button
                                  onClick={() => handleOpenVersions(block.id)}
                                  className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-indigo-500/10 flex items-center gap-2 cursor-pointer"
                                >
                                  <History className="w-3.5 h-3.5 opacity-70" />
                                  <span>历史版本切换 (0 Token)</span>
                                </button>
                                <button
                                  onClick={() => {
                                    setEditingBlockId(block.id);
                                    setEditingText(block.translation?.translated_text || '');
                                    setBlockMenuId(null);
                                  }}
                                  className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-indigo-500/10 flex items-center gap-2 cursor-pointer"
                                >
                                  <Edit3 className="w-3.5 h-3.5 opacity-70" />
                                  <span>手动精修并锁定</span>
                                </button>
                                <button
                                  onClick={() => {
                                    const next = new Set(hiddenTrBlocks);
                                    if (next.has(block.id)) next.delete(block.id);
                                    else next.add(block.id);
                                    setHiddenTrBlocks(next);
                                    setBlockMenuId(null);
                                  }}
                                  className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-indigo-500/10 flex items-center gap-2 cursor-pointer"
                                >
                                  {isHiddenTr ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                                  <span>{isHiddenTr ? '显示译文' : '隐藏此段译文'}</span>
                                </button>
                              </>
                            )}
                            <button
                              onClick={() => openBlockNoteEditor(block)}
                              className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-amber-500/10 flex items-center gap-2 cursor-pointer"
                            >
                              <StickyNote className="w-3.5 h-3.5 text-amber-500" />
                              <span>{block.annotation ? '编辑段落笔记' : '添加段落笔记'}</span>
                            </button>
                            <button
                              onClick={() => {
                                navigator.clipboard.writeText(
                                  `${block.content_raw}\n\n${block.translation?.translated_text || ''}`.trim()
                                );
                                setBlockMenuId(null);
                                showToast('已复制双语段落');
                              }}
                              className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-indigo-500/10 flex items-center gap-2 cursor-pointer"
                            >
                              <Copy className="w-3.5 h-3.5 opacity-70" />
                              <span>复制双语文本</span>
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </React.Fragment>
              );
            })}
          </article>
        </div>
      </div>

      {/* Text-Selection Floating Highlight & Note Toolbar */}
      {selectionToolbar && (
        <div
          data-hl-toolbar="1"
          className="fixed z-50 -translate-x-1/2 -translate-y-full flex items-center gap-1.5 px-2.5 py-1.5 rounded-full border shadow-xl text-xs"
          style={{
            left: selectionToolbar.x,
            top: selectionToolbar.y,
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center gap-1 pr-1.5 border-r" style={{ borderColor: 'var(--border-subtle)' }}>
            {HIGHLIGHT_SWATCHES.map((sw) => (
              <button
                key={sw.color}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() =>
                  handleCreateHighlight(selectionToolbar.blockId, selectionToolbar.target, selectionToolbar.quote, sw.color)
                }
                className="w-5 h-5 rounded-full border border-black/15 hover:scale-115 transition cursor-pointer"
                style={{ backgroundColor: sw.bg }}
                title={`高亮（${sw.label}）`}
              />
            ))}
          </div>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() =>
              handleCreateHighlight(selectionToolbar.blockId, selectionToolbar.target, selectionToolbar.quote, 'yellow', true)
            }
            className="flex items-center gap-1 px-2 py-0.5 rounded-full hover:bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 font-medium cursor-pointer"
            title="高亮并写批注"
          >
            <MessageSquarePlus className="w-3.5 h-3.5" />
            <span>批注</span>
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              const blk = detail.blocks.find((b) => b.id === selectionToolbar.blockId);
              window.getSelection()?.removeAllRanges();
              if (blk) openBlockNoteEditor(blk, selectionToolbar.quote);
            }}
            className="flex items-center gap-1 px-2 py-0.5 rounded-full hover:bg-amber-500/10 text-amber-600 dark:text-amber-400 font-medium cursor-pointer"
            title="引用选中文本添加到段落笔记"
          >
            <StickyNote className="w-3.5 h-3.5" />
            <span>记笔记</span>
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              navigator.clipboard.writeText(selectionToolbar.quote);
              setSelectionToolbar(null);
              window.getSelection()?.removeAllRanges();
              showToast('已复制选中文本');
            }}
            className="p-1 rounded-full hover:bg-black/5 opacity-70 hover:opacity-100 cursor-pointer"
            title="复制"
          >
            <Copy className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Active Highlight Popover (Change Color / Edit Note / Delete) */}
      {activeHlPopover && (
        <div
          data-hl-popover="1"
          className="fixed z-50 -translate-x-1/2 w-72 rounded-xl border shadow-2xl p-3 text-xs space-y-2.5"
          style={{
            left: activeHlPopover.x,
            top: activeHlPopover.y,
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {HIGHLIGHT_SWATCHES.map((sw) => (
                <button
                  key={sw.color}
                  type="button"
                  onClick={() => handleUpdateHighlight(activeHlPopover.hl, { color: sw.color })}
                  className={`w-4.5 h-4.5 rounded-full border border-black/15 cursor-pointer transition ${
                    activeHlPopover.hl.color === sw.color ? 'ring-2 ring-offset-1 ring-indigo-500 scale-110' : 'opacity-80 hover:opacity-100'
                  }`}
                  style={{ backgroundColor: sw.bg }}
                  title={`切换为${sw.label}`}
                />
              ))}
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => handleDeleteHighlight(activeHlPopover.hl)}
                className="p-1 rounded hover:bg-rose-500/10 text-rose-500 cursor-pointer"
                title="删除此高亮"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setActiveHlPopover(null)}
                className="p-1 rounded hover:bg-black/5 opacity-60 hover:opacity-100 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="text-[11px] opacity-65 line-clamp-2 italic border-l-2 pl-2" style={{ borderColor: getSwatchBg(activeHlPopover.hl.color) }}>
            “{activeHlPopover.hl.quote}”
          </div>

          <textarea
            rows={2}
            value={hlNoteDraft}
            onChange={(e) => setHlNoteDraft(e.target.value)}
            placeholder="为这条划线添加批注笔记..."
            className="w-full p-2 text-xs rounded-lg border bg-transparent outline-none focus:border-indigo-500"
            style={{ borderColor: 'var(--border-subtle)' }}
          />
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setActiveHlPopover(null)}
              className="px-2.5 py-1 rounded border cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              关闭
            </button>
            <button
              type="button"
              disabled={savingHlNote}
              onClick={async () => {
                await handleUpdateHighlight(activeHlPopover.hl, { note: hlNoteDraft });
                setActiveHlPopover(null);
              }}
              className="px-3 py-1 rounded bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
            >
              {savingHlNote ? '保存中...' : '保存批注'}
            </button>
          </div>
        </div>
      )}

      {/* Citation Hover Popover */}
      {citeHover && (
        <div
          className="fixed z-50 max-w-sm p-3 rounded-xl border shadow-xl text-xs space-y-1.5 pointer-events-none"
          style={{
            left: Math.max(12, citeHover.x),
            top: Math.min(citeHover.y, window.innerHeight - 160),
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          {citeHover.keys.map((k) => {
            const cit = detail.citations[k];
            return (
              <div key={k} className="leading-relaxed">
                <span className="font-semibold text-indigo-600 mr-1">[{k}]</span>
                <span>{cit ? cit.raw_text : '未在文末匹配到该引用条目'}</span>
              </div>
            );
          })}
        </div>
      )}

      {/* Version History Modal (0 Token Local Switch) */}
      {historyBlockId && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setHistoryBlockId(null)}
        >
          <div
            className="w-full max-w-lg rounded-2xl border p-5 shadow-2xl space-y-3"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">本地已保存的历史译文版本（切换 0 Token）</h3>
              <button onClick={() => setHistoryBlockId(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="max-h-96 overflow-y-auto space-y-2.5">
              {historyVersions.map((v) => (
                <div
                  key={v.id}
                  className="p-3 rounded-xl border space-y-1.5 text-xs"
                  style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="flex items-center justify-between opacity-70">
                    <span>
                      {v.prompt_name_snapshot} · {v.model_name_snapshot}
                    </span>
                    <button
                      onClick={() => handleActivateVersion(historyBlockId, v.id)}
                      className="px-2.5 py-0.5 rounded bg-indigo-600 text-white cursor-pointer"
                    >
                      采用此版
                    </button>
                  </div>
                  <div className="leading-relaxed">{v.translated_text}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Figure Lightbox */}
      {lightboxSrc && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex flex-col items-center justify-center p-6"
          onClick={() => setLightboxSrc(null)}
        >
          <img
            src={lightboxSrc.src}
            alt="Zoomed Figure"
            className="max-w-[92vw] max-h-[82vh] object-contain rounded-lg bg-white p-2"
            onClick={(e) => e.stopPropagation()}
          />
          {lightboxSrc.caption && (
            <div className="mt-3 max-w-3xl text-xs text-white/90 text-center">{lightboxSrc.caption}</div>
          )}
        </div>
      )}

      {/* Pinned Figure PiP Floating Window */}
      {pinnedFig && (
        <div
          className="fixed bottom-5 right-5 z-40 w-96 rounded-xl border shadow-2xl overflow-hidden"
          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div
            className="px-3 py-1.5 border-b flex items-center justify-between text-xs"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <span className="font-medium flex items-center gap-1">
              <Pin className="w-3 h-3 text-indigo-600" /> 钉选图表对照
            </span>
            <button onClick={() => setPinnedFig(null)} className="opacity-60 hover:opacity-100 cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="p-2 bg-white flex justify-center">
            <img
              src={pinnedFig.src}
              alt="Pinned Figure"
              className="max-h-64 object-contain cursor-zoom-in"
              onClick={() => setLightboxSrc(pinnedFig)}
            />
          </div>
        </div>
      )}
    </div>
  );
};
