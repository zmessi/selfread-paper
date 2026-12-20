import React from 'react';
import {
  BookOpen,
  Library,
  Power,
  Search,
  Settings,
  AlertTriangle,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import { useAppStore } from '../../stores/useAppStore';

export const GlobalTopBar: React.FC = () => {
  const {
    activeView,
    openPaperIds,
    activePaperId,
    papers,
    models,
    selectedModelId,
    goToLibrary,
    openPaper,
    closePaperTab,
    openApiDrawer,
    setQuickSwitcherOpen,
    showToast,
  } = useAppStore();

  const isMac =
    typeof navigator !== 'undefined' &&
    /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
  const modKeyLabel = isMac ? 'Cmd' : 'Ctrl';
  const modKeyShort = isMac ? '⌘' : 'Ctrl+';

  const paperMap = new Map(papers.map((p) => [p.id, p]));
  const activeModel = models.find((m) => m.id === selectedModelId) || models[0] || null;

  const handleShutdown = async () => {
    if (!window.confirm('确认关闭 SelfRead 本地服务？已翻译的内容均已自动保存在本地。')) return;
    try {
      await api.shutdownServer();
      showToast('本地服务正在安全退出，您可以关闭此浏览器标签页。');
    } catch {
      showToast('本地服务已断开连接。');
    }
  };

  return (
    <header
      className="h-12 flex items-center justify-between px-3 border-b select-none shrink-0 z-30"
      style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
    >
      {/* Left: Library home + Multi-paper tabs */}
      <div className="flex items-center gap-1 min-w-0 flex-1 overflow-x-auto no-scrollbar">
        <button
          onClick={goToLibrary}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium shrink-0 transition cursor-pointer ${
            activeView === 'library'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'hover:bg-black/5 dark:hover:bg-white/10'
          }`}
          title={`文献管理中心 (${modKeyLabel}+1)`}
        >
          <Library className="w-4 h-4" />
          <span>文献库</span>
        </button>

        {openPaperIds.length > 0 && (
          <div className="h-5 w-px mx-1 shrink-0" style={{ backgroundColor: 'var(--border-subtle)' }} />
        )}

        <div className="flex items-center gap-1 min-w-0">
          {openPaperIds.map((pid) => {
            const p = paperMap.get(pid);
            if (!p) return null;
            const isActive = activeView === 'reader' && activePaperId === pid;
            return (
              <div
                key={pid}
                onClick={() => openPaper(pid)}
                className={`group flex items-center gap-1.5 pl-2.5 pr-1.5 py-1.5 rounded-lg text-xs max-w-[210px] cursor-pointer transition border ${
                  isActive
                    ? 'border-indigo-500/40 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 font-medium'
                    : 'border-transparent hover:bg-black/5 dark:hover:bg-white/5 opacity-80 hover:opacity-100'
                }`}
                title={p.title_zh ? `${p.title}\n${p.title_zh}` : p.title}
              >
                <BookOpen className="w-3.5 h-3.5 shrink-0 opacity-70" />
                <span className="truncate">{p.title}</span>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    closePaperTab(pid);
                  }}
                  className="p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/15 opacity-50 group-hover:opacity-100"
                  title="关闭标签"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Right: Quick Switcher + Prominent API Config Entry + Graceful Shutdown */}
      <div className="flex items-center gap-2 shrink-0 ml-2">
        <button
          onClick={() => setQuickSwitcherOpen(true)}
          className="hidden sm:flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs border transition cursor-pointer hover:bg-black/5 dark:hover:bg-white/5"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
          title={`快速搜索并切换文献 (${modKeyLabel}+K)`}
        >
          <Search className="w-3.5 h-3.5" />
          <span>切文</span>
          <kbd className="px-1 py-0.5 text-[10px] rounded bg-black/5 dark:bg-white/10 font-mono">{modKeyShort}K</kbd>
        </button>

        {/* Prominent Global API Configuration Button */}
        {activeModel ? (
          <button
            onClick={() => openApiDrawer('models')}
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium border transition cursor-pointer hover:border-indigo-500/60 shadow-2xs"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
            title="点击配置模型 API 参数、提示词与术语表"
          >
            <Settings className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
            <span>API 配置</span>
            <span className="opacity-40">·</span>
            <span className="max-w-[130px] truncate">{activeModel.name}</span>
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                activeModel.last_test_status === 'ok'
                  ? 'bg-emerald-500'
                  : activeModel.last_test_status === 'error'
                  ? 'bg-rose-500'
                  : 'bg-amber-400'
              }`}
              title={
                activeModel.last_test_status === 'ok'
                  ? `连通正常 (${activeModel.last_test_latency_ms ?? '-'}ms)`
                  : activeModel.last_test_status === 'error'
                  ? `测试失败: ${activeModel.last_test_error}`
                  : '尚未测试连通性'
              }
            />
          </button>
        ) : (
          <button
            onClick={() => openApiDrawer('models')}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-amber-500 text-white hover:bg-amber-600 transition cursor-pointer shadow-xs animate-pulse"
          >
            <AlertTriangle className="w-3.5 h-3.5" />
            <span>未配置 API，点击配置</span>
          </button>
        )}

        <button
          onClick={handleShutdown}
          className="p-1.5 rounded-lg border transition cursor-pointer hover:bg-rose-500/10 hover:text-rose-600 hover:border-rose-500/30"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
          title="安全关闭 SelfRead 本地服务"
        >
          <Power className="w-3.5 h-3.5" />
        </button>
      </div>
    </header>
  );
};
