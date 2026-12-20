import React, { useEffect, useState } from 'react';
import { BookOpen, Search, X } from 'lucide-react';
import { api, PaperSummary } from '../../api/client';
import { useAppStore } from '../../stores/useAppStore';

export const QuickSwitcherModal: React.FC = () => {
  const { quickSwitcherOpen, setQuickSwitcherOpen, papers, openPaper } = useAppStore();
  const [query, setQuery] = useState('');
  const [snippets, setSnippets] = useState<any[]>([]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setQuickSwitcherOpen(!quickSwitcherOpen);
      } else if (e.key === 'Escape' && quickSwitcherOpen) {
        setQuickSwitcherOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [quickSwitcherOpen, setQuickSwitcherOpen]);

  useEffect(() => {
    if (!quickSwitcherOpen) {
      setQuery('');
      setSnippets([]);
      return;
    }
    if (!query.trim()) {
      setSnippets([]);
      return;
    }
    const timer = window.setTimeout(() => {
      api
        .searchLibrary(query.trim())
        .then((res) => setSnippets(res.snippets || []))
        .catch(() => {});
    }, 180);
    return () => window.clearTimeout(timer);
  }, [query, quickSwitcherOpen]);

  if (!quickSwitcherOpen) return null;

  const q = query.trim().toLowerCase();
  const matchedPapers: PaperSummary[] = q
    ? papers.filter(
        (p) =>
          p.title.toLowerCase().includes(q) ||
          (p.title_zh || '').toLowerCase().includes(q) ||
          p.tags.some((t) => t.toLowerCase().includes(q))
      )
    : papers.slice(0, 8);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-20 bg-black/40 backdrop-blur-[1px]"
      onClick={() => setQuickSwitcherOpen(false)}
    >
      <div
        className="w-full max-w-xl rounded-xl border shadow-2xl overflow-hidden"
        style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center gap-2 px-4 py-3 border-b"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <Search className="w-4 h-4 opacity-50" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="输入论文中英文标题、标签或正文关键词，回车快速切换..."
            className="flex-1 bg-transparent outline-none text-sm"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && matchedPapers[0]) {
                openPaper(matchedPapers[0].id);
                setQuickSwitcherOpen(false);
              }
            }}
          />
          <button onClick={() => setQuickSwitcherOpen(false)} className="p-1 opacity-60 hover:opacity-100">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[420px] overflow-y-auto p-2 space-y-1">
          <div className="px-2 py-1 text-[11px] font-medium uppercase tracking-wider opacity-50">
            {q ? '匹配文献' : '最近阅读'}
          </div>
          {matchedPapers.length === 0 && (
            <div className="px-3 py-6 text-center text-xs opacity-60">没有找到匹配的文献</div>
          )}
          {matchedPapers.map((p) => {
            const pct =
              p.total_translatable_blocks > 0
                ? Math.round((p.translated_blocks / p.total_translatable_blocks) * 100)
                : 0;
            return (
              <button
                key={p.id}
                onClick={() => {
                  openPaper(p.id);
                  setQuickSwitcherOpen(false);
                }}
                className="w-full text-left px-3 py-2 rounded-lg hover:bg-indigo-500/10 flex items-center justify-between gap-3 transition cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium truncate flex items-center gap-1.5">
                    <BookOpen className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                    <span className="truncate">{p.title}</span>
                  </div>
                  {p.title_zh && <div className="text-xs opacity-60 truncate mt-0.5 pl-5">{p.title_zh}</div>}
                </div>
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-black/5 dark:bg-white/10 shrink-0">
                  已译 {pct}%
                </span>
              </button>
            );
          })}

          {snippets.length > 0 && (
            <>
              <div className="px-2 pt-3 pb-1 text-[11px] font-medium uppercase tracking-wider opacity-50">
                正文 / 译文全文检索命中
              </div>
              {snippets.slice(0, 6).map((s, idx) => (
                <button
                  key={`${s.block_id}-${idx}`}
                  onClick={() => {
                    openPaper(s.paper_id);
                    setQuickSwitcherOpen(false);
                  }}
                  className="w-full text-left px-3 py-2 rounded-lg hover:bg-indigo-500/10 transition cursor-pointer"
                >
                  <div className="text-xs font-medium text-indigo-600 dark:text-indigo-400 truncate">
                    {s.title}
                  </div>
                  <div
                    className="text-xs opacity-75 line-clamp-2 mt-0.5"
                    dangerouslySetInnerHTML={{ __html: s.tr_snip || s.src_snip }}
                  />
                </button>
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
