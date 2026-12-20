import { create } from 'zustand';
import {
  api,
  CollectionItem,
  LibraryTagItem,
  ModelProfile,
  PaperSummary,
  PromptProfile,
  ProviderPreset,
} from '../api/client';

export type DisplayMode = 'interleaved' | 'split' | 'original' | 'translation';
export type TranslationStyle = 'dashed' | 'border' | 'card' | 'plain';
export type ThemeMode = 'light' | 'sepia' | 'dark';

interface AppState {
  activeView: 'library' | 'reader';
  openPaperIds: string[];
  activePaperId: string | null;

  papers: PaperSummary[];
  collections: CollectionItem[];
  libraryTags: LibraryTagItem[];
  models: ModelProfile[];
  prompts: PromptProfile[];
  presets: ProviderPreset[];

  selectedModelId: string | null;
  selectedPromptId: string;

  displayMode: DisplayMode;
  translationStyle: TranslationStyle;
  theme: ThemeMode;
  fontSize: number;

  apiDrawerOpen: boolean;
  apiDrawerTab: 'models' | 'prompts' | 'glossary';
  quickSwitcherOpen: boolean;
  toastMessage: string | null;

  bootstrap: () => Promise<void>;
  refreshPapers: () => Promise<void>;
  refreshCollections: () => Promise<void>;
  refreshTags: () => Promise<void>;
  refreshModels: () => Promise<void>;
  refreshPrompts: () => Promise<void>;

  openPaper: (paperId: string) => void;
  closePaperTab: (paperId: string) => void;
  goToLibrary: () => void;

  setSelectedModelId: (id: string | null) => void;
  setSelectedPromptId: (id: string) => void;
  setDisplayMode: (m: DisplayMode) => void;
  setTranslationStyle: (s: TranslationStyle) => void;
  setTheme: (t: ThemeMode) => void;
  setFontSize: (sz: number) => void;

  openApiDrawer: (tab?: 'models' | 'prompts' | 'glossary') => void;
  closeApiDrawer: () => void;
  setQuickSwitcherOpen: (open: boolean) => void;
  showToast: (msg: string) => void;
  persistWorkspace: () => void;
}

export const useAppStore = create<AppState>((set, get) => ({
  activeView: 'library',
  openPaperIds: [],
  activePaperId: null,

  papers: [],
  collections: [],
  libraryTags: [],
  models: [],
  prompts: [],
  presets: [],

  selectedModelId: null,
  selectedPromptId: 'prompt_ai_academic',

  displayMode: 'interleaved',
  translationStyle: 'dashed',
  theme: 'light',
  fontSize: 16,

  apiDrawerOpen: false,
  apiDrawerTab: 'models',
  quickSwitcherOpen: false,
  toastMessage: null,

  bootstrap: async () => {
    const [wsRaw, papersRes, colsRes, tagsRes, modelsRes, promptsRes, presetsRes] = await Promise.all([
      api.getWorkspaceState().catch(() => ({} as Record<string, any>)),
      api.listPapers().catch(() => ({ papers: [], counts: {}, tags: [] })),
      api.listCollections().catch(() => ({ collections: [] })),
      api.listTags().catch(() => ({ tags: [] })),
      api.listModels().catch(() => ({ models: [] })),
      api.listPrompts().catch(() => ({ prompts: [] })),
      api.getProviderPresets().catch(() => ({ presets: [] })),
    ]);
    const ws: Record<string, any> = wsRaw || {};

    const paperIdsSet = new Set(papersRes.papers.map((p) => p.id));
    const openIds = ((ws.open_paper_ids as string[]) || []).filter((id) => paperIdsSet.has(id));
    const activePaperId = ws.active_paper_id && paperIdsSet.has(ws.active_paper_id) ? ws.active_paper_id : null;
    const defaultModel =
      modelsRes.models.find((m) => m.id === ws.selected_model_id) ||
      modelsRes.models.find((m) => m.is_default) ||
      modelsRes.models[0] ||
      null;

    const theme: ThemeMode = (ws.theme as ThemeMode) || 'light';
    document.documentElement.setAttribute('data-theme', theme);

    set({
      papers: papersRes.papers,
      collections: colsRes.collections,
      libraryTags: tagsRes.tags,
      models: modelsRes.models,
      prompts: promptsRes.prompts,
      presets: presetsRes.presets,
      openPaperIds: openIds,
      activePaperId,
      activeView: ws.active_view === 'reader' && activePaperId ? 'reader' : 'library',
      selectedModelId: defaultModel ? defaultModel.id : null,
      selectedPromptId: ws.selected_prompt_id || 'prompt_ai_academic',
      displayMode: (ws.display_mode as DisplayMode) || 'interleaved',
      translationStyle: (ws.translation_style as TranslationStyle) || 'dashed',
      theme,
      fontSize: Number(ws.font_size) || 16,
    });
  },

  refreshPapers: async () => {
    const res = await api.listPapers();
    set({ papers: res.papers });
  },

  refreshCollections: async () => {
    const res = await api.listCollections();
    set({ collections: res.collections });
  },

  refreshTags: async () => {
    const res = await api.listTags();
    set({ libraryTags: res.tags });
  },

  refreshModels: async () => {
    const res = await api.listModels();
    const curId = get().selectedModelId;
    const stillExists = res.models.some((m) => m.id === curId);
    const nextId = stillExists
      ? curId
      : (res.models.find((m) => m.is_default) || res.models[0])?.id || null;
    set({ models: res.models, selectedModelId: nextId });
  },

  refreshPrompts: async () => {
    const res = await api.listPrompts();
    set({ prompts: res.prompts });
  },

  openPaper: (paperId: string) => {
    const cur = get().openPaperIds;
    const nextTabs = cur.includes(paperId) ? cur : [...cur.slice(-6), paperId];
    set({ openPaperIds: nextTabs, activePaperId: paperId, activeView: 'reader' });
    get().persistWorkspace();
  },

  closePaperTab: (paperId: string) => {
    const nextTabs = get().openPaperIds.filter((id) => id !== paperId);
    let nextActive = get().activePaperId;
    let nextView = get().activeView;
    if (nextActive === paperId) {
      if (nextTabs.length > 0) {
        nextActive = nextTabs[nextTabs.length - 1];
      } else {
        nextActive = null;
        nextView = 'library';
      }
    }
    set({ openPaperIds: nextTabs, activePaperId: nextActive, activeView: nextView });
    get().persistWorkspace();
  },

  goToLibrary: () => {
    set({ activeView: 'library' });
    get().persistWorkspace();
  },

  setSelectedModelId: (id) => {
    set({ selectedModelId: id });
    get().persistWorkspace();
  },
  setSelectedPromptId: (id) => {
    set({ selectedPromptId: id });
    get().persistWorkspace();
  },
  setDisplayMode: (m) => {
    set({ displayMode: m });
    get().persistWorkspace();
  },
  setTranslationStyle: (s) => {
    set({ translationStyle: s });
    get().persistWorkspace();
  },
  setTheme: (t) => {
    document.documentElement.setAttribute('data-theme', t);
    set({ theme: t });
    get().persistWorkspace();
  },
  setFontSize: (sz) => {
    set({ fontSize: sz });
    get().persistWorkspace();
  },

  openApiDrawer: (tab = 'models') => set({ apiDrawerOpen: true, apiDrawerTab: tab }),
  closeApiDrawer: () => set({ apiDrawerOpen: false }),
  setQuickSwitcherOpen: (open) => set({ quickSwitcherOpen: open }),

  showToast: (msg) => {
    set({ toastMessage: msg });
    window.setTimeout(() => {
      if (get().toastMessage === msg) {
        set({ toastMessage: null });
      }
    }, 3200);
  },

  persistWorkspace: () => {
    const s = get();
    api
      .saveWorkspaceState({
        open_paper_ids: s.openPaperIds,
        active_view: s.activeView,
        active_paper_id: s.activePaperId,
        selected_model_id: s.selectedModelId,
        selected_prompt_id: s.selectedPromptId,
        display_mode: s.displayMode,
        translation_style: s.translationStyle,
        theme: s.theme,
        font_size: s.fontSize,
      })
      .catch(() => {});
  },
}));
