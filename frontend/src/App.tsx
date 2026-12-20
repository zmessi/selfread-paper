import React, { useEffect } from 'react';
import { GlobalTopBar } from './components/layout/GlobalTopBar';
import { QuickSwitcherModal } from './components/layout/QuickSwitcherModal';
import { LibraryDashboard } from './components/library/LibraryDashboard';
import { PaperReader } from './components/reader/PaperReader';
import { ApiConfigDrawer } from './components/settings/ApiConfigDrawer';
import { useAppStore } from './stores/useAppStore';

export const App: React.FC = () => {
  const { activeView, activePaperId, toastMessage, bootstrap, goToLibrary } = useAppStore();

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === '1') {
        e.preventDefault();
        goToLibrary();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goToLibrary]);

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden">
      <GlobalTopBar />

      {activeView === 'reader' && activePaperId ? (
        <PaperReader paperId={activePaperId} />
      ) : (
        <LibraryDashboard />
      )}

      <ApiConfigDrawer />
      <QuickSwitcherModal />

      {toastMessage && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-xl bg-gray-900 text-white text-xs shadow-xl border border-white/10">
          {toastMessage}
        </div>
      )}
    </div>
  );
};

export default App;
