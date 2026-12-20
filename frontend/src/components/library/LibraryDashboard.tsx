import React, { useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Download,
  Edit3,
  FileText,
  FolderOpen,
  FolderPlus,
  LayoutGrid,
  List,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Star,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api, CollectionItem, PaperSummary } from '../../api/client';
import { useAppStore } from '../../stores/useAppStore';

const COLLECTION_COLORS = [
  '#4F46E5', // indigo
  '#0EA5E9', // sky
  '#10B981', // emerald
  '#F59E0B', // amber
  '#F43F5E', // rose
  '#8B5CF6', // violet
  '#EC4899', // pink
  '#64748B', // slate
];

function parseTagInput(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,，]+/)
        .map((s) => s.trim().replace(/^#+/, '').trim())
        .filter(Boolean)
    )
  );
}

export const LibraryDashboard: React.FC = () => {
  const {
    papers,
    collections,
    libraryTags,
    refreshPapers,
    refreshCollections,
    refreshTags,
    openPaper,
    showToast,
  } = useAppStore();

  const [smartFilter, setSmartFilter] = useState<'all' | 'starred' | 'untranslated' | 'done'>('all');
  const [selectedCollection, setSelectedCollection] = useState<string | null>(null);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [searchText, setSearchText] = useState('');
  const [sortBy, setSortBy] = useState<'last_opened' | 'created_at' | 'title' | 'progress'>('last_opened');
  const [viewMode, setViewMode] = useState<'card' | 'list'>('card');

  // Import state
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [localPathInput, setLocalPathInput] = useState('');
  const [importing, setImporting] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  // New collection state
  const [creatingCol, setCreatingCol] = useState(false);
  const [newColName, setNewColName] = useState('');
  const [newColColor, setNewColColor] = useState(COLLECTION_COLORS[0]);
  const [newColTagsText, setNewColTagsText] = useState('');

  // Quick inline tag add on selected collection banner
  const [bannerTagInput, setBannerTagInput] = useState('');

  // Edit collection modal (rename / color / tags / sync to papers)
  const [editingCollection, setEditingCollection] = useState<CollectionItem | null>(null);
  const [editColName, setEditColName] = useState('');
  const [editColColor, setEditColColor] = useState(COLLECTION_COLORS[0]);
  const [editColTags, setEditColTags] = useState<string[]>([]);
  const [editColTagInput, setEditColTagInput] = useState('');
  const [savingCol, setSavingCol] = useState(false);

  // Sidebar new global tag state
  const [creatingTag, setCreatingTag] = useState(false);
  const [newGlobalTag, setNewGlobalTag] = useState('');

  // Paper tag picker modal
  const [taggingPaperId, setTaggingPaperId] = useState<string | null>(null);
  const [paperTagInput, setPaperTagInput] = useState('');

  const mdDirInputRef = useRef<HTMLInputElement>(null);
  const zipInputRef = useRef<HTMLInputElement>(null);

  const collectionMap = useMemo(() => {
    const m = new Map<string, CollectionItem>();
    collections.forEach((c) => m.set(c.id, c));
    return m;
  }, [collections]);

  const activeCollection = selectedCollection ? collectionMap.get(selectedCollection) || null : null;
  const taggingPaper = taggingPaperId ? papers.find((p) => p.id === taggingPaperId) || null : null;

  // Merge tags from libraryTags + papers + collections for instant reactivity
  const allTags = useMemo(() => {
    const map = new Map<string, { paperCount: number; colCount: number }>();
    libraryTags.forEach((t) => {
      map.set(t.name, { paperCount: 0, colCount: 0 });
    });
    papers.forEach((p) => {
      p.tags.forEach((t) => {
        const cur = map.get(t) || { paperCount: 0, colCount: 0 };
        cur.paperCount += 1;
        map.set(t, cur);
      });
    });
    collections.forEach((c) => {
      (c.tags || []).forEach((t) => {
        const cur = map.get(t) || { paperCount: 0, colCount: 0 };
        cur.colCount += 1;
        map.set(t, cur);
      });
    });
    return Array.from(map.entries()).sort((a, b) => {
      const ca = a[1].paperCount + a[1].colCount;
      const cb = b[1].paperCount + b[1].colCount;
      if (cb !== ca) return cb - ca;
      return a[0].localeCompare(b[0]);
    });
  }, [libraryTags, papers, collections]);

  const counts = useMemo(
    () => ({
      all: papers.length,
      starred: papers.filter((p) => p.is_starred).length,
      untranslated: papers.filter((p) => p.translated_blocks === 0).length,
      done: papers.filter(
        (p) => p.total_translatable_blocks > 0 && p.translated_blocks >= p.total_translatable_blocks
      ).length,
    }),
    [papers]
  );

  const filteredPapers = useMemo(() => {
    let list = [...papers];
    if (selectedCollection) {
      list = list.filter((p) => p.collection_id === selectedCollection);
    } else if (smartFilter === 'starred') {
      list = list.filter((p) => p.is_starred);
    } else if (smartFilter === 'untranslated') {
      list = list.filter((p) => p.translated_blocks === 0);
    } else if (smartFilter === 'done') {
      list = list.filter(
        (p) => p.total_translatable_blocks > 0 && p.translated_blocks >= p.total_translatable_blocks
      );
    }
    if (selectedTag) {
      list = list.filter((p) => {
        if (p.tags.includes(selectedTag)) return true;
        const col = p.collection_id ? collectionMap.get(p.collection_id) : null;
        return Boolean(col && (col.tags || []).includes(selectedTag));
      });
    }
    if (searchText.trim()) {
      const q = searchText.trim().toLowerCase();
      list = list.filter((p) => {
        const col = p.collection_id ? collectionMap.get(p.collection_id) : null;
        return (
          p.title.toLowerCase().includes(q) ||
          (p.title_zh || '').toLowerCase().includes(q) ||
          p.tags.some((t) => t.toLowerCase().includes(q)) ||
          Boolean(col && col.name.toLowerCase().includes(q)) ||
          Boolean(col && (col.tags || []).some((t) => t.toLowerCase().includes(q)))
        );
      });
    }

    list.sort((a, b) => {
      if (sortBy === 'title') return a.title.localeCompare(b.title);
      if (sortBy === 'created_at') return b.created_at.localeCompare(a.created_at);
      if (sortBy === 'progress') {
        const pa = a.total_translatable_blocks ? a.translated_blocks / a.total_translatable_blocks : 0;
        const pb = b.total_translatable_blocks ? b.translated_blocks / b.total_translatable_blocks : 0;
        return pb - pa;
      }
      const ta = a.last_opened_at || a.created_at;
      const tb = b.last_opened_at || b.created_at;
      return tb.localeCompare(ta);
    });
    return list;
  }, [papers, collectionMap, smartFilter, selectedCollection, selectedTag, searchText, sortBy]);

  const refreshAllMeta = async () => {
    await Promise.all([refreshPapers(), refreshCollections(), refreshTags()]);
  };

  const handleImportResult = async (res: {
    paper: PaperSummary;
    duplicate?: boolean;
    message?: string;
    reused_local_translations?: number;
  }) => {
    await refreshAllMeta();
    setImportModalOpen(false);
    setLocalPathInput('');
    if (res.duplicate && res.message) {
      showToast(res.message);
    } else if (res.reused_local_translations && res.reused_local_translations > 0) {
      showToast(`导入成功！已自动继承本地 ${res.reused_local_translations} 段历史译文（0 Token）`);
    } else {
      showToast(`导入成功：${res.paper.title}`);
    }
    openPaper(res.paper.id);
  };

  const handleMarkdownFilesUpload = async (files: FileList | File[]) => {
    if (!files || files.length === 0) return;
    setImporting(true);
    try {
      const res = await api.importMarkdownFiles(files, selectedCollection);
      await handleImportResult(res);
    } catch (e: any) {
      showToast(e.message || 'Markdown 导入失败');
    } finally {
      setImporting(false);
    }
  };

  const handleLocalPathImport = async (e: React.FormEvent) => {
    e.preventDefault();
    const p = localPathInput.trim();
    if (!p) return;
    if (p.toLowerCase().endsWith('.pdf')) {
      showToast('暂不支持直接导入 PDF，请先使用 MinerU / Marker 等工具转为 Markdown 文件夹后导入');
      return;
    }
    setImporting(true);
    try {
      const res = await api.importMarkdownPath(p, selectedCollection);
      await handleImportResult(res);
    } catch (err: any) {
      showToast(err.message || '路径导入失败');
    } finally {
      setImporting(false);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;
    if (files.length === 1 && files[0].name.toLowerCase().endsWith('.pdf')) {
      showToast('暂不支持直接导入 PDF，请先转为 Markdown 文件夹或 ZIP 压缩包后导入');
      return;
    }
    await handleMarkdownFilesUpload(files);
  };

  const handleCreateCollection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newColName.trim()) return;
    const initTags = parseTagInput(newColTagsText);
    await api.createCollection(newColName.trim(), newColColor, initTags);
    setNewColName('');
    setNewColTagsText('');
    setNewColColor(COLLECTION_COLORS[0]);
    setCreatingCol(false);
    await Promise.all([refreshCollections(), refreshTags()]);
    showToast(initTags.length > 0 ? '专题分类及标签已创建' : '专题分类已创建');
  };

  const openEditCollection = (c: CollectionItem, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setEditingCollection(c);
    setEditColName(c.name);
    setEditColColor(c.color || COLLECTION_COLORS[0]);
    setEditColTags([...(c.tags || [])]);
    setEditColTagInput('');
  };

  const handleAddEditColTag = (raw?: string) => {
    const parsed = parseTagInput(raw ?? editColTagInput);
    if (parsed.length === 0) return;
    setEditColTags((prev) => Array.from(new Set([...prev, ...parsed])));
    setEditColTagInput('');
  };

  const handleSaveCollection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingCollection || !editColName.trim()) return;
    setSavingCol(true);
    try {
      const pending = parseTagInput(editColTagInput);
      const finalTags = Array.from(new Set([...editColTags, ...pending]));
      await api.updateCollection(editingCollection.id, {
        name: editColName.trim(),
        color: editColColor,
        tags: finalTags,
      });
      setEditingCollection(null);
      setEditColTagInput('');
      await Promise.all([refreshCollections(), refreshTags()]);
      showToast('专题分类已更新');
    } catch (err: any) {
      showToast(err.message || '保存分类失败');
    } finally {
      setSavingCol(false);
    }
  };

  const handleQuickAddCollectionTag = async (col: CollectionItem, raw: string) => {
    const parsed = parseTagInput(raw);
    if (parsed.length === 0) return;
    const nextTags = Array.from(new Set([...(col.tags || []), ...parsed]));
    await api.updateCollection(col.id, { tags: nextTags });
    setBannerTagInput('');
    await Promise.all([refreshCollections(), refreshTags()]);
    showToast(`已为分类「${col.name}」添加标签`);
  };

  const handleRemoveCollectionTag = async (col: CollectionItem, tag: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const nextTags = (col.tags || []).filter((t) => t !== tag);
    await api.updateCollection(col.id, { tags: nextTags });
    await Promise.all([refreshCollections(), refreshTags()]);
  };

  const handleApplyCollectionTagsToPapers = async (col: CollectionItem, customTags?: string[]) => {
    const tagsToSync = customTags ?? (col.tags || []);
    if (tagsToSync.length === 0) {
      showToast('该分类暂无标签，请先为分类添加标签');
      return;
    }
    const res = await api.applyCollectionTags(col.id, tagsToSync);
    await refreshAllMeta();
    showToast(
      res.updated_count > 0
        ? `已将分类标签同步到 ${res.updated_count} 篇文献`
        : '本分类下的文献已全部包含这些标签'
    );
  };

  const handleCreateGlobalTag = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseTagInput(newGlobalTag);
    if (parsed.length === 0) return;
    await api.createTag(parsed.join(','));
    setNewGlobalTag('');
    setCreatingTag(false);
    await refreshTags();
    showToast(`已创建标签：${parsed.map((t) => `#${t}`).join(' ')}`);
  };

  const handleDeleteGlobalTag = async (tag: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!window.confirm(`确认删除标签「#${tag}」？（将同时从相关分类与文献中移除该标签）`)) return;
    await api.deleteTag(tag);
    if (selectedTag === tag) setSelectedTag(null);
    await refreshAllMeta();
    showToast(`已删除标签 #${tag}`);
  };

  const toggleStar = async (p: PaperSummary, e: React.MouseEvent) => {
    e.stopPropagation();
    await api.updatePaper(p.id, { is_starred: !p.is_starred });
    await refreshPapers();
  };

  const handleUpdatePaperTags = async (paper: PaperSummary, nextTags: string[]) => {
    await api.updatePaper(paper.id, { tags: nextTags });
    await Promise.all([refreshPapers(), refreshTags()]);
  };

  const handleRemovePaperTag = async (p: PaperSummary, tag: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const next = p.tags.filter((t) => t !== tag);
    await handleUpdatePaperTags(p, next);
  };

  const handleDeletePaper = async (p: PaperSummary, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!window.confirm(`确认删除《${p.title}》及其本地译文和图片？`)) return;
    await api.deletePaper(p.id);
    await refreshAllMeta();
    showToast('已删除文献');
  };

  return (
    <div
      className="flex-1 flex min-h-0 overflow-hidden"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      {/* Left Library Sidebar */}
      <aside
        className="w-64 border-r flex flex-col p-3 gap-4 overflow-y-auto shrink-0"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <button
          onClick={() => setImportModalOpen(true)}
          className="w-full py-2.5 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium flex items-center justify-center gap-2 shadow-xs transition cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>导入 Markdown 文献</span>
        </button>

        {/* Smart Filters */}
        <div className="space-y-0.5">
          <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider opacity-50">
            智能分类
          </div>
          {(
            [
              ['all', '全部文献', counts.all],
              ['starred', '我的收藏', counts.starred],
              ['untranslated', '待翻译', counts.untranslated],
              ['done', '已译完 (本地完整)', counts.done],
            ] as const
          ).map(([key, label, cnt]) => {
            const active = !selectedCollection && !selectedTag && smartFilter === key;
            return (
              <button
                key={key}
                onClick={() => {
                  setSelectedCollection(null);
                  setSelectedTag(null);
                  setSmartFilter(key);
                }}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs transition cursor-pointer ${
                  active
                    ? 'bg-indigo-600/12 text-indigo-700 dark:text-indigo-300 font-medium'
                    : 'hover:bg-black/5 dark:hover:bg-white/5 opacity-80'
                }`}
              >
                <span>{label}</span>
                <span className="opacity-60 font-mono text-[11px]">{cnt}</span>
              </button>
            );
          })}
        </div>

        {/* Collections (专题分类 + 分类标签) */}
        <div className="space-y-1.5">
          <div className="px-2 flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider opacity-50">专题分类</span>
            <button
              onClick={() => setCreatingCol(!creatingCol)}
              className="p-0.5 rounded hover:bg-black/10 opacity-65 hover:opacity-100 cursor-pointer"
              title="新建专题分类"
            >
              <FolderPlus className="w-3.5 h-3.5" />
            </button>
          </div>
          {creatingCol && (
            <form
              onSubmit={handleCreateCollection}
              className="p-2 rounded-lg border space-y-2"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <input
                autoFocus
                value={newColName}
                onChange={(e) => setNewColName(e.target.value)}
                placeholder="分类名称，如 Agent Memory..."
                className="w-full px-2 py-1 text-xs rounded border bg-transparent outline-none focus:border-indigo-500"
                style={{ borderColor: 'var(--border-subtle)' }}
              />
              <input
                value={newColTagsText}
                onChange={(e) => setNewColTagsText(e.target.value)}
                placeholder="分类标签（可选，逗号分隔）"
                className="w-full px-2 py-1 text-xs rounded border bg-transparent outline-none focus:border-indigo-500"
                style={{ borderColor: 'var(--border-subtle)' }}
              />
              <div className="flex items-center justify-between gap-1">
                <div className="flex items-center gap-1">
                  {COLLECTION_COLORS.map((hex) => (
                    <button
                      type="button"
                      key={hex}
                      onClick={() => setNewColColor(hex)}
                      className={`w-3.5 h-3.5 rounded-full cursor-pointer transition ${
                        newColColor === hex ? 'ring-2 ring-offset-1 ring-indigo-500 scale-110' : 'opacity-70 hover:opacity-100'
                      }`}
                      style={{ backgroundColor: hex }}
                      title="选择颜色"
                    />
                  ))}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setCreatingCol(false)}
                    className="px-1.5 py-0.5 text-[11px] rounded opacity-65 hover:opacity-100 cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="px-2 py-0.5 text-[11px] rounded bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer"
                  >
                    创建
                  </button>
                </div>
              </div>
            </form>
          )}
          {collections.length === 0 && !creatingCol && (
            <div className="px-2.5 py-1.5 text-[11px] opacity-50">
              点击右上角创建分类并添加标签
            </div>
          )}
          {collections.map((c) => {
            const active = selectedCollection === c.id;
            const colTags = c.tags || [];
            return (
              <div
                key={c.id}
                onClick={() => {
                  setSelectedCollection(c.id);
                  setSelectedTag(null);
                }}
                className={`group px-2.5 py-1.5 rounded-lg text-xs cursor-pointer transition ${
                  active
                    ? 'bg-indigo-600/12 text-indigo-700 dark:text-indigo-300 font-medium'
                    : 'hover:bg-black/5 dark:hover:bg-white/5 opacity-85'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="flex items-center gap-1.5 truncate">
                    <FolderOpen
                      className="w-3.5 h-3.5 shrink-0"
                      style={{ color: c.color || '#4F46E5' }}
                    />
                    <span className="truncate">{c.name}</span>
                  </span>
                  <span className="flex items-center gap-0.5 shrink-0">
                    <span className="opacity-60 font-mono text-[11px] mr-0.5">{c.paper_count}</span>
                    <button
                      onClick={(e) => openEditCollection(c, e)}
                      className="opacity-0 group-hover:opacity-75 hover:opacity-100 hover:text-indigo-600 p-0.5 rounded cursor-pointer"
                      title="编辑分类 / 添加标签"
                    >
                      <Edit3 className="w-3 h-3" />
                    </button>
                    <button
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (!window.confirm(`删除专题「${c.name}」？（文献本身不会被删除）`)) return;
                        await api.deleteCollection(c.id);
                        if (selectedCollection === c.id) setSelectedCollection(null);
                        await Promise.all([refreshCollections(), refreshTags()]);
                      }}
                      className="opacity-0 group-hover:opacity-75 hover:opacity-100 hover:text-rose-500 p-0.5 rounded cursor-pointer"
                      title="删除专题"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </span>
                </div>
                {colTags.length > 0 && (
                  <div className="flex flex-wrap gap-1 mt-1 pl-5">
                    {colTags.map((t) => (
                      <span
                        key={t}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedCollection(null);
                          setSelectedTag(selectedTag === t ? null : t);
                        }}
                        className="inline-flex items-center gap-0.5 px-1.5 py-0 rounded-full text-[10px] bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/20"
                      >
                        #{t}
                        <button
                          type="button"
                          onClick={(e) => handleRemoveCollectionTag(c, t, e)}
                          className="hover:text-rose-500 cursor-pointer"
                          title={`移除分类标签 #${t}`}
                        >
                          <X className="w-2.5 h-2.5" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Tags (常驻显示，支持新建、筛选、删除) */}
        <div className="space-y-1.5">
          <div className="px-2 flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider opacity-50">标签</span>
            <button
              onClick={() => setCreatingTag(!creatingTag)}
              className="p-0.5 rounded hover:bg-black/10 opacity-65 hover:opacity-100 cursor-pointer"
              title="新建标签"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
          {creatingTag && (
            <form onSubmit={handleCreateGlobalTag} className="flex gap-1 px-1">
              <input
                autoFocus
                value={newGlobalTag}
                onChange={(e) => setNewGlobalTag(e.target.value)}
                placeholder="标签名，逗号分隔..."
                className="flex-1 px-2 py-1 text-xs rounded border bg-transparent min-w-0 outline-none focus:border-indigo-500"
                style={{ borderColor: 'var(--border-subtle)' }}
              />
              <button
                type="submit"
                className="px-2 py-1 text-xs rounded bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer"
              >
                添
              </button>
            </form>
          )}
          {allTags.length === 0 ? (
            <div className="px-2.5 py-1 text-[11px] opacity-50">
              暂无标签，点击右上角 + 创建
            </div>
          ) : (
            <div className="flex flex-wrap gap-1.5 px-1">
              {allTags.map(([tag, info]) => {
                const total = info.paperCount + info.colCount;
                const active = selectedTag === tag;
                return (
                  <div
                    key={tag}
                    onClick={() => setSelectedTag(active ? null : tag)}
                    className={`group inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] border transition cursor-pointer ${
                      active
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'hover:bg-black/5 dark:hover:bg-white/5 opacity-85'
                    }`}
                    style={{ borderColor: active ? undefined : 'var(--border-subtle)' }}
                    title={`文献 ${info.paperCount} 篇 · 分类 ${info.colCount} 个`}
                  >
                    <span>
                      #{tag}
                      {total > 0 && <span className="opacity-70 ml-0.5">({total})</span>}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => handleDeleteGlobalTag(tag, e)}
                      className={`opacity-0 group-hover:opacity-80 hover:opacity-100 cursor-pointer ${
                        active ? 'text-white/90 hover:text-white' : 'hover:text-rose-500'
                      }`}
                      title={`删除标签 #${tag}`}
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </aside>

      {/* Main Paper List Area */}
      <main className="flex-1 flex flex-col min-w-0 overflow-hidden relative">
        {dragOver && (
          <div className="absolute inset-4 z-40 rounded-2xl border-2 border-dashed border-indigo-500 bg-indigo-500/10 flex flex-col items-center justify-center pointer-events-none">
            <Upload className="w-10 h-10 text-indigo-600 mb-2" />
            <div className="text-base font-semibold text-indigo-700 dark:text-indigo-300">
              松开即可导入 Markdown / ZIP 文献
            </div>
          </div>
        )}

        {/* Search & Toolbar */}
        <div
          className="px-6 py-3.5 border-b flex flex-wrap items-center justify-between gap-3"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="relative flex-1 min-w-[220px] max-w-md">
            <Search className="w-4 h-4 opacity-45 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="筛选标题、中文译题、分类或标签..."
              className="w-full pl-9 pr-3 py-1.5 text-sm rounded-lg border bg-transparent outline-none focus:border-indigo-500"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
          </div>

          <div className="flex items-center gap-2">
            {selectedTag && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs bg-indigo-600/12 text-indigo-700 dark:text-indigo-300 font-medium">
                <span>筛选标签：#{selectedTag}</span>
                <button
                  onClick={() => setSelectedTag(null)}
                  className="hover:text-rose-500 cursor-pointer"
                  title="清除标签筛选"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as any)}
              className="text-xs px-2.5 py-1.5 rounded-lg border bg-transparent cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <option value="last_opened">按最近阅读</option>
              <option value="created_at">按导入时间</option>
              <option value="progress">按翻译进度</option>
              <option value="title">按标题字母</option>
            </select>

            <div
              className="flex rounded-lg border overflow-hidden"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <button
                onClick={() => setViewMode('card')}
                className={`p-1.5 cursor-pointer ${viewMode === 'card' ? 'bg-indigo-600 text-white' : 'opacity-65 hover:opacity-100'}`}
                title="卡片视图"
              >
                <LayoutGrid className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => setViewMode('list')}
                className={`p-1.5 cursor-pointer ${viewMode === 'list' ? 'bg-indigo-600 text-white' : 'opacity-65 hover:opacity-100'}`}
                title="紧凑列表视图"
              >
                <List className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Selected Collection Banner (快速给当前分类添加/管理标签并同步至文献) */}
        {activeCollection && (
          <div
            className="px-6 py-2.5 border-b flex flex-wrap items-center justify-between gap-2 text-xs"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center flex-wrap gap-2 min-w-0">
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <FolderOpen className="w-4 h-4" style={{ color: activeCollection.color || '#4F46E5' }} />
                <span>{activeCollection.name}</span>
              </span>
              <span className="opacity-35">|</span>
              <div className="flex items-center flex-wrap gap-1.5">
                {(activeCollection.tags || []).map((t) => (
                  <span
                    key={t}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-indigo-500/12 text-indigo-700 dark:text-indigo-300"
                  >
                    #{t}
                    <button
                      type="button"
                      onClick={() => handleRemoveCollectionTag(activeCollection, t)}
                      className="hover:text-rose-500 cursor-pointer"
                      title="移除此分类标签"
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  </span>
                ))}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleQuickAddCollectionTag(activeCollection, bannerTagInput);
                  }}
                  className="inline-flex items-center gap-1"
                >
                  <input
                    value={bannerTagInput}
                    onChange={(e) => setBannerTagInput(e.target.value)}
                    placeholder="+ 为分类加标签..."
                    className="w-32 px-2 py-0.5 text-[11px] rounded-full border bg-transparent outline-none focus:border-indigo-500 focus:w-40 transition-all"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  />
                  {bannerTagInput.trim() && (
                    <button
                      type="submit"
                      className="px-2 py-0.5 text-[11px] rounded-full bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer"
                    >
                      添加
                    </button>
                  )}
                </form>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {(activeCollection.tags || []).length > 0 && activeCollection.paper_count > 0 && (
                <button
                  onClick={() => handleApplyCollectionTagsToPapers(activeCollection)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] hover:border-indigo-500 hover:text-indigo-600 transition cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                  title="把当前分类的所有标签批量打到该分类下的所有文献上"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>同步标签到本分类文献</span>
                </button>
              )}
              <button
                onClick={() => openEditCollection(activeCollection)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] hover:border-indigo-500 transition cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <Edit3 className="w-3 h-3" />
                <span>编辑分类</span>
              </button>
            </div>
          </div>
        )}

        {/* Papers Grid / List */}
        <div className="flex-1 overflow-y-auto p-6">
          {filteredPapers.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center py-16 opacity-75">
              <FileText className="w-12 h-12 opacity-30 mb-3" />
              <div className="text-base font-medium mb-1">
                {papers.length === 0 ? '文献库空空如也' : '当前筛选条件下暂无文献'}
              </div>
              <p className="text-xs opacity-70 max-w-sm mb-4">
                {papers.length === 0
                  ? '直接拖入 MinerU / Marker / Docling 导出的 Markdown 文件或 ZIP 压缩包（含图片），即可重排为逐段对照阅读视图。'
                  : '可以切换其他专题分类、清除标签筛选，或直接导入新论文到此分类中。'}
              </p>
              <button
                onClick={() => setImportModalOpen(true)}
                className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 cursor-pointer"
              >
                {papers.length === 0 ? '导入第一篇论文' : '导入新论文'}
              </button>
            </div>
          ) : viewMode === 'card' ? (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 max-w-5xl">
              {filteredPapers.map((p) => {
                const pct =
                  p.total_translatable_blocks > 0
                    ? Math.round((p.translated_blocks / p.total_translatable_blocks) * 100)
                    : 0;
                return (
                  <div
                    key={p.id}
                    onClick={() => openPaper(p.id)}
                    className="group p-4 rounded-xl border hover:border-indigo-500/60 transition cursor-pointer flex flex-col justify-between gap-3 shadow-2xs"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2 min-w-0">
                          <button
                            onClick={(e) => toggleStar(p, e)}
                            className="mt-0.5 shrink-0 cursor-pointer"
                            title="收藏"
                          >
                            <Star
                              className={`w-4 h-4 ${
                                p.is_starred ? 'fill-amber-400 text-amber-400' : 'opacity-30 hover:opacity-80'
                              }`}
                            />
                          </button>
                          <div className="min-w-0">
                            <h3 className="text-sm font-semibold leading-snug line-clamp-2 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition">
                              {p.title}
                            </h3>
                            {p.title_zh && (
                              <p className="text-xs opacity-70 mt-1 line-clamp-1">{p.title_zh}</p>
                            )}
                          </div>
                        </div>
                        <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-black/5 dark:bg-white/10 shrink-0">
                          MD
                        </span>
                      </div>

                      {/* Translation Local Persistence Bar */}
                      <div className="mt-3">
                        <div className="flex items-center justify-between text-[11px] opacity-70 mb-1">
                          <span>
                            本地译文：{p.translated_blocks}/{p.total_translatable_blocks} 段
                          </span>
                          <span className={pct === 100 ? 'text-emerald-600 font-medium' : ''}>
                            {pct === 100 ? '100% 本地完整' : `${pct}%`}
                          </span>
                        </div>
                        <div className="h-1.5 rounded-full bg-black/8 dark:bg-white/10 overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all ${
                              pct === 100 ? 'bg-emerald-500' : 'bg-indigo-500'
                            }`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    </div>

                    <div
                      className="flex items-center justify-between gap-2 pt-2 border-t"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="flex items-center gap-1 flex-wrap min-w-0">
                        {p.tags.map((t) => (
                          <span
                            key={t}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedTag(selectedTag === t ? null : t);
                            }}
                            className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/20"
                          >
                            #{t}
                            <button
                              type="button"
                              onClick={(e) => handleRemovePaperTag(p, t, e)}
                              className="opacity-60 hover:opacity-100 hover:text-rose-500 cursor-pointer"
                              title={`移除标签 #${t}`}
                            >
                              <X className="w-2.5 h-2.5" />
                            </button>
                          </span>
                        ))}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setTaggingPaperId(p.id);
                            setPaperTagInput('');
                          }}
                          className="text-[10px] px-1.5 py-0.5 rounded hover:bg-black/5 dark:hover:bg-white/10 opacity-60 hover:opacity-100 flex items-center gap-0.5 cursor-pointer"
                          title="添加或管理文献标签"
                        >
                          <Tag className="w-2.5 h-2.5" /> + 标签
                        </button>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <select
                          value={p.collection_id || ''}
                          onClick={(e) => e.stopPropagation()}
                          onChange={async (e) => {
                            const val = e.target.value;
                            await api.updatePaper(p.id, val ? { collection_id: val } : { clear_collection: true });
                            await Promise.all([refreshPapers(), refreshCollections()]);
                          }}
                          className="text-[11px] px-1.5 py-0.5 rounded border bg-transparent opacity-75 hover:opacity-100 max-w-[110px]"
                          style={{ borderColor: 'var(--border-subtle)' }}
                          title="归属专题分类"
                        >
                          <option value="">未分类</option>
                          {collections.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                        <a
                          href={`/api/papers/${p.id}/export/markdown`}
                          onClick={(e) => e.stopPropagation()}
                          className="p-1 rounded hover:bg-black/5 opacity-60 hover:opacity-100"
                          title="导出双语 Markdown"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </a>
                        <button
                          onClick={(e) => handleDeletePaper(p, e)}
                          className="p-1 rounded hover:bg-rose-500/10 text-rose-500 opacity-60 hover:opacity-100 cursor-pointer"
                          title="删除"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="border rounded-xl overflow-hidden max-w-6xl" style={{ borderColor: 'var(--border-subtle)' }}>
              <table className="w-full text-xs">
                <thead style={{ backgroundColor: 'var(--bg-surface)' }}>
                  <tr>
                    <th className="text-left px-3 py-2.5 font-medium">论文标题</th>
                    <th className="text-left px-3 py-2.5 font-medium w-32">分类</th>
                    <th className="text-left px-3 py-2.5 font-medium w-48">标签</th>
                    <th className="text-left px-3 py-2.5 font-medium w-32">译文进度</th>
                    <th className="text-right px-3 py-2.5 font-medium w-28">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                  {filteredPapers.map((p) => {
                    const pct =
                      p.total_translatable_blocks > 0
                        ? Math.round((p.translated_blocks / p.total_translatable_blocks) * 100)
                        : 0;
                    return (
                      <tr
                        key={p.id}
                        onClick={() => openPaper(p.id)}
                        className="hover:bg-indigo-500/5 cursor-pointer"
                      >
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-sm">{p.title}</div>
                          {p.title_zh && <div className="opacity-65 mt-0.5">{p.title_zh}</div>}
                        </td>
                        <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                          <select
                            value={p.collection_id || ''}
                            onChange={async (e) => {
                              const val = e.target.value;
                              await api.updatePaper(p.id, val ? { collection_id: val } : { clear_collection: true });
                              await Promise.all([refreshPapers(), refreshCollections()]);
                            }}
                            className="w-full text-[11px] px-1.5 py-1 rounded border bg-transparent"
                            style={{ borderColor: 'var(--border-subtle)' }}
                          >
                            <option value="">未分类</option>
                            {collections.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center flex-wrap gap-1">
                            {p.tags.map((t) => (
                              <span
                                key={t}
                                className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/10 text-indigo-700 dark:text-indigo-300"
                              >
                                #{t}
                                <button
                                  type="button"
                                  onClick={(e) => handleRemovePaperTag(p, t, e)}
                                  className="hover:text-rose-500 cursor-pointer"
                                >
                                  <X className="w-2.5 h-2.5" />
                                </button>
                              </span>
                            ))}
                            <button
                              onClick={() => {
                                setTaggingPaperId(p.id);
                                setPaperTagInput('');
                              }}
                              className="text-[10px] px-1.5 py-0.5 rounded hover:bg-black/5 opacity-60 hover:opacity-100 cursor-pointer"
                            >
                              + 标签
                            </button>
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          {p.translated_blocks}/{p.total_translatable_blocks} ({pct}%)
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              openPaper(p.id);
                            }}
                            className="px-2 py-1 rounded bg-indigo-600 text-white mr-1 cursor-pointer"
                          >
                            <BookOpen className="w-3 h-3 inline mr-1" />读
                          </button>
                          <button
                            onClick={(e) => handleDeletePaper(p, e)}
                            className="p-1 text-rose-500 hover:bg-rose-500/10 rounded cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5 inline" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </main>

      {/* Edit Collection & Collection Tags Modal */}
      {editingCollection && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => !savingCol && setEditingCollection(null)}
        >
          <form
            onSubmit={handleSaveCollection}
            className="w-full max-w-md rounded-2xl border p-5 shadow-2xl space-y-4"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold flex items-center gap-1.5">
                <FolderOpen className="w-4 h-4" style={{ color: editColColor }} />
                <span>管理专题分类与标签</span>
              </h2>
              <button
                type="button"
                onClick={() => setEditingCollection(null)}
                className="p-1 rounded hover:bg-black/5 opacity-60 hover:opacity-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium opacity-75">分类名称</label>
              <input
                autoFocus
                value={editColName}
                onChange={(e) => setEditColName(e.target.value)}
                className="w-full px-3 py-1.5 text-sm rounded-lg border bg-transparent outline-none focus:border-indigo-500"
                style={{ borderColor: 'var(--border-subtle)' }}
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium opacity-75">图标颜色</label>
              <div className="flex items-center gap-2">
                {COLLECTION_COLORS.map((hex) => (
                  <button
                    type="button"
                    key={hex}
                    onClick={() => setEditColColor(hex)}
                    className={`w-5 h-5 rounded-full cursor-pointer transition flex items-center justify-center ${
                      editColColor === hex ? 'ring-2 ring-offset-2 ring-indigo-500 scale-110' : 'opacity-75 hover:opacity-100'
                    }`}
                    style={{ backgroundColor: hex }}
                  >
                    {editColColor === hex && <Check className="w-3 h-3 text-white" />}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium opacity-75">分类标签（按标签筛选时将自动匹配此分类）</label>
              <div className="flex flex-wrap gap-1.5 min-h-[28px] p-2 rounded-lg border" style={{ borderColor: 'var(--border-subtle)' }}>
                {editColTags.length === 0 ? (
                  <span className="text-[11px] opacity-45">暂无标签，请在下方输入或点选</span>
                ) : (
                  editColTags.map((t) => (
                    <span
                      key={t}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs bg-indigo-500/12 text-indigo-700 dark:text-indigo-300"
                    >
                      #{t}
                      <button
                        type="button"
                        onClick={() => setEditColTags((prev) => prev.filter((x) => x !== t))}
                        className="hover:text-rose-500 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))
                )}
              </div>

              <div className="flex gap-1.5">
                <input
                  value={editColTagInput}
                  onChange={(e) => setEditColTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddEditColTag();
                    }
                  }}
                  placeholder="输入新标签（逗号分隔可一次添加多个）..."
                  className="flex-1 px-2.5 py-1.5 text-xs rounded-lg border bg-transparent outline-none focus:border-indigo-500"
                  style={{ borderColor: 'var(--border-subtle)' }}
                />
                <button
                  type="button"
                  onClick={() => handleAddEditColTag()}
                  className="px-3 py-1.5 text-xs rounded-lg border hover:border-indigo-500 cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  添加
                </button>
              </div>

              {allTags.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px] opacity-55">快速点选已有标签：</div>
                  <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto">
                    {allTags.map(([tag]) => {
                      const selected = editColTags.includes(tag);
                      return (
                        <button
                          type="button"
                          key={tag}
                          onClick={() =>
                            setEditColTags((prev) =>
                              prev.includes(tag) ? prev.filter((x) => x !== tag) : [...prev, tag]
                            )
                          }
                          className={`px-2 py-0.5 rounded-full text-[11px] border transition cursor-pointer ${
                            selected
                              ? 'bg-indigo-600 text-white border-indigo-600'
                              : 'hover:bg-black/5 opacity-80'
                          }`}
                          style={{ borderColor: selected ? undefined : 'var(--border-subtle)' }}
                        >
                          #{tag}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between pt-2 border-t gap-2" style={{ borderColor: 'var(--border-subtle)' }}>
              <button
                type="button"
                disabled={editColTags.length === 0 || editingCollection.paper_count === 0}
                onClick={() => handleApplyCollectionTagsToPapers(editingCollection, editColTags)}
                className="text-xs px-2.5 py-1.5 rounded-lg border hover:border-indigo-500 hover:text-indigo-600 disabled:opacity-40 cursor-pointer inline-flex items-center gap-1"
                style={{ borderColor: 'var(--border-subtle)' }}
                title="把上面选中的标签同步添加到此分类下的所有文献"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>同步到本分类文献</span>
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditingCollection(null)}
                  className="px-3 py-1.5 text-xs rounded-lg border cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={savingCol || !editColName.trim()}
                  className="px-4 py-1.5 text-xs rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
                >
                  {savingCol ? '保存中...' : '保存'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Paper Tag Picker Modal */}
      {taggingPaper && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setTaggingPaperId(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border p-5 shadow-2xl space-y-4"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold flex items-center gap-1.5">
                  <Tag className="w-4 h-4 text-indigo-600" />
                  <span>管理文献标签</span>
                </h2>
                <p className="text-xs opacity-65 truncate mt-0.5">{taggingPaper.title}</p>
              </div>
              <button
                type="button"
                onClick={() => setTaggingPaperId(null)}
                className="p-1 rounded hover:bg-black/5 opacity-60 hover:opacity-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5 min-h-[30px] p-2 rounded-lg border" style={{ borderColor: 'var(--border-subtle)' }}>
              {taggingPaper.tags.length === 0 ? (
                <span className="text-[11px] opacity-45">暂无标签</span>
              ) : (
                taggingPaper.tags.map((t) => (
                  <span
                    key={t}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs bg-indigo-500/12 text-indigo-700 dark:text-indigo-300"
                  >
                    #{t}
                    <button
                      type="button"
                      onClick={() => handleUpdatePaperTags(taggingPaper, taggingPaper.tags.filter((x) => x !== t))}
                      className="hover:text-rose-500 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))
              )}
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const parsed = parseTagInput(paperTagInput);
                if (parsed.length === 0) return;
                const next = Array.from(new Set([...taggingPaper.tags, ...parsed]));
                await handleUpdatePaperTags(taggingPaper, next);
                setPaperTagInput('');
              }}
              className="flex gap-1.5"
            >
              <input
                autoFocus
                value={paperTagInput}
                onChange={(e) => setPaperTagInput(e.target.value)}
                placeholder="输入新标签（如 Agent, Memory, RLHF）回车添加..."
                className="flex-1 px-2.5 py-1.5 text-xs rounded-lg border bg-transparent outline-none focus:border-indigo-500"
                style={{ borderColor: 'var(--border-subtle)' }}
              />
              <button
                type="submit"
                disabled={!paperTagInput.trim()}
                className="px-3 py-1.5 text-xs rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
              >
                添加
              </button>
            </form>

            {allTags.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] opacity-55">点选已有标签（点击切换）：</div>
                <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto">
                  {allTags.map(([tag]) => {
                    const has = taggingPaper.tags.includes(tag);
                    return (
                      <button
                        type="button"
                        key={tag}
                        onClick={() => {
                          const next = has
                            ? taggingPaper.tags.filter((x) => x !== tag)
                            : [...taggingPaper.tags, tag];
                          handleUpdatePaperTags(taggingPaper, next);
                        }}
                        className={`px-2.5 py-0.5 rounded-full text-[11px] border transition cursor-pointer ${
                          has
                            ? 'bg-indigo-600 text-white border-indigo-600'
                            : 'hover:bg-black/5 opacity-80'
                        }`}
                        style={{ borderColor: has ? undefined : 'var(--border-subtle)' }}
                      >
                        {has ? '✓ ' : ''}#{tag}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex justify-end pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <button
                type="button"
                onClick={() => setTaggingPaperId(null)}
                className="px-4 py-1.5 text-xs rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer"
              >
                完成
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Import Modal */}
      {importModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => !importing && setImportModalOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-2xl border p-6 shadow-2xl space-y-5"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">导入学术论文（自动重排 & 提取图片）</h2>
              {importing && (
                <span className="text-xs text-indigo-600 flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" /> 正在解析重排...
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <button
                disabled={importing}
                onClick={() => mdDirInputRef.current?.click()}
                className="p-4 rounded-xl border border-dashed hover:border-indigo-500 hover:bg-indigo-500/5 transition flex flex-col items-center gap-2 text-center cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <FolderOpen className="w-6 h-6 text-emerald-600" />
                <span className="text-xs font-medium">选择 MD 文件夹</span>
                <span className="text-[10px] opacity-60">含 .md 与 images/</span>
              </button>

              <button
                disabled={importing}
                onClick={() => zipInputRef.current?.click()}
                className="p-4 rounded-xl border border-dashed hover:border-indigo-500 hover:bg-indigo-500/5 transition flex flex-col items-center gap-2 text-center cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <Upload className="w-6 h-6 text-amber-600" />
                <span className="text-xs font-medium">上传 MD / ZIP</span>
                <span className="text-[10px] opacity-60">单个 .md 或压缩包</span>
              </button>
            </div>

            <input
              ref={mdDirInputRef}
              type="file"
              // @ts-ignore webkitdirectory is supported in Chromium/Safari/Firefox
              webkitdirectory=""
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) handleMarkdownFilesUpload(e.target.files);
                e.target.value = '';
              }}
            />
            <input
              ref={zipInputRef}
              type="file"
              accept=".zip,.md,.markdown"
              className="hidden"
              onChange={(e) => {
                if (e.target.files) handleMarkdownFilesUpload(e.target.files);
                e.target.value = '';
              }}
            />

            <div className="border-t pt-4" style={{ borderColor: 'var(--border-subtle)' }}>
              <label className="block text-xs font-medium mb-1.5 opacity-75">
                或直接粘贴本机 Markdown 文件 / 文件夹绝对路径（推荐，最快）：
              </label>
              <form onSubmit={handleLocalPathImport} className="flex gap-2">
                <input
                  value={localPathInput}
                  onChange={(e) => setLocalPathInput(e.target.value)}
                  placeholder="C:\Users\you\Downloads\paper_folder 或 /path/to/paper_folder"
                  className="flex-1 px-3 py-1.5 text-xs rounded-lg border bg-transparent font-mono"
                  style={{ borderColor: 'var(--border-subtle)' }}
                />
                <button
                  type="submit"
                  disabled={importing || !localPathInput.trim()}
                  className="px-4 py-1.5 rounded-lg text-xs font-medium bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
                >
                  导入
                </button>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
