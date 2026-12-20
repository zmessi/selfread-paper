export interface PaperSummary {
  id: string;
  collection_id: string | null;
  title: string;
  title_zh: string;
  authors: string[];
  source_type: 'markdown_dir' | string;
  source_path: string;
  parser_engine: string;
  status: string;
  is_starred: boolean;
  read_status: 'unread' | 'reading' | 'finished';
  read_progress_pct: number;
  last_read_block_id: string | null;
  last_opened_at: string | null;
  total_translatable_blocks: number;
  translated_blocks: number;
  tags: string[];
  created_at: string;
  updated_at: string;
}

export interface TranslationRecord {
  id: string;
  translated_text: string;
  prompt_profile_id: string | null;
  prompt_name: string;
  model_profile_id: string | null;
  model_name: string;
  is_manual_edited: boolean;
  created_at: string;
}

export type HighlightColor = 'yellow' | 'green' | 'blue' | 'pink' | 'purple';

export interface HighlightItem {
  id: string;
  paper_id: string;
  block_id: string;
  target: 'original' | 'translation';
  quote: string;
  color: HighlightColor;
  note: string;
  created_at: string;
  updated_at: string;
}

export interface PaperBlock {
  id: string;
  order_index: number;
  section_path: string;
  zone: 'front_matter' | 'abstract' | 'body' | 'references' | 'appendix';
  block_type:
    | 'heading'
    | 'paragraph'
    | 'figure'
    | 'table'
    | 'formula'
    | 'code'
    | 'list'
    | 'blockquote'
    | 'footnote'
    | 'reference_item';
  heading_level: number;
  content_raw: string;
  meta: Record<string, any>;
  translatable: boolean;
  auto_translate: boolean;
  translation_locked: boolean;
  version_count: number;
  annotation: { id: string; note_markdown: string; updated_at: string } | null;
  highlights: HighlightItem[];
  translation: TranslationRecord | null;
}

export interface TocItem {
  block_id: string;
  title: string;
  title_zh: string;
  level: number;
  zone: string;
  section_path: string;
}

export interface PaperDetail {
  paper: PaperSummary;
  toc: TocItem[];
  blocks: PaperBlock[];
  citations: Record<string, { target_block_id: string; raw_text: string }>;
}

export interface CollectionItem {
  id: string;
  name: string;
  color: string;
  tags: string[];
  paper_count: number;
}

export interface LibraryTagItem {
  name: string;
  paper_count: number;
  collection_count: number;
}

export interface ModelProfile {
  id: string;
  name: string;
  provider_type: string;
  base_url: string;
  api_key_masked: string;
  has_api_key: boolean;
  model_name: string;
  temperature: number;
  max_tokens: number;
  max_concurrency: number;
  rpm_limit: number;
  extra_headers_json: string;
  last_test_status: 'ok' | 'error' | 'untested';
  last_test_latency_ms: number | null;
  last_test_error: string;
  is_default: boolean;
}

export interface ProviderPreset {
  id: string;
  label: string;
  provider_type: string;
  base_url: string;
  default_model: string;
  requires_key: boolean;
}

export interface PromptProfile {
  id: string;
  code: string;
  name: string;
  description: string;
  system_prompt: string;
  user_prompt_template: string;
  use_glossary: boolean;
  use_context_window: boolean;
  is_builtin: boolean;
  version: number;
}

export interface GlossaryTerm {
  id: string;
  scope: string;
  source_term: string;
  target_term: string;
  enabled: boolean;
  notes: string;
}

export interface TranslateEstimate {
  total_translatable: number;
  skipped_local_count: number;
  skipped_locked_count: number;
  reused_cache_count: number;
  pending_new_count: number;
  skipped_reference_count: number;
  estimated_requests: number;
  estimated_input_tokens: number;
  estimated_output_tokens: number;
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      detail = data.detail || detail;
    } catch {
      // ignore
    }
    throw new Error(detail);
  }
  return res.json();
}

export const api = {
  // Papers & Library
  listPapers: (params?: Record<string, string>) => {
    const qs = params ? '?' + new URLSearchParams(params).toString() : '';
    return req<{ papers: PaperSummary[]; counts: Record<string, number>; tags: [string, number][] }>(
      `/api/papers${qs}`
    );
  },
  getPaper: (id: string) => req<PaperDetail>(`/api/papers/${id}`),
  updatePaper: (id: string, body: Record<string, any>) =>
    req<{ paper: PaperSummary }>(`/api/papers/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  deletePaper: (id: string) => req<{ deleted: boolean }>(`/api/papers/${id}`, { method: 'DELETE' }),
  searchLibrary: (q: string) =>
    req<{ papers: PaperSummary[]; snippets: any[] }>(`/api/search?q=${encodeURIComponent(q)}`),

  importMarkdownPath: (folderPath: string, collectionId?: string | null) =>
    req<{ paper: PaperSummary; duplicate?: boolean; message?: string; reused_local_translations?: number }>(
      '/api/papers/import/markdown-path',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folder_path: folderPath, collection_id: collectionId || null }),
      }
    ),
  importMarkdownFiles: (files: FileList | File[], collectionId?: string | null) => {
    const fd = new FormData();
    Array.from(files).forEach((f) => {
      const relName = (f as any).webkitRelativePath || f.name;
      fd.append('files', f, relName);
    });
    if (collectionId) fd.append('collection_id', collectionId);
    return req<{ paper: PaperSummary; duplicate?: boolean; message?: string; reused_local_translations?: number }>(
      '/api/papers/import/markdown-upload',
      { method: 'POST', body: fd }
    );
  },

  // Collections, Tags & Workspace
  listCollections: () => req<{ collections: CollectionItem[] }>('/api/collections'),
  createCollection: (name: string, color = '#4F46E5', tags: string[] = []) =>
    req<{ collection: CollectionItem }>('/api/collections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, color, tags }),
    }),
  updateCollection: (id: string, body: { name?: string; color?: string; tags?: string[] }) =>
    req<{ collection: CollectionItem }>(`/api/collections/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  applyCollectionTags: (id: string, tags?: string[]) =>
    req<{ updated_count: number; tags: string[] }>(`/api/collections/${id}/apply-tags`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(tags ? { tags } : {}),
    }),
  deleteCollection: (id: string) => req<{ deleted: boolean }>(`/api/collections/${id}`, { method: 'DELETE' }),
  listTags: () => req<{ tags: LibraryTagItem[] }>('/api/tags'),
  createTag: (name: string) =>
    req<{ tags: string[] }>('/api/tags', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }),
  deleteTag: (name: string) =>
    req<{ deleted: boolean; name: string }>(`/api/tags/${encodeURIComponent(name)}`, { method: 'DELETE' }),
  getWorkspaceState: () => req<Record<string, any>>('/api/workspace-state'),
  saveWorkspaceState: (state: Record<string, any>) =>
    req<{ saved: boolean }>('/api/workspace-state', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(state),
    }),

  // Translation
  estimateTranslation: (paperId: string, body: Record<string, any>) =>
    req<TranslateEstimate>(`/api/papers/${paperId}/translate/estimate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  startTranslation: (paperId: string, body: Record<string, any>) =>
    req<{ started: boolean; total_blocks: number }>(`/api/papers/${paperId}/translate/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  controlTranslation: (paperId: string, action: 'pause' | 'resume' | 'cancel') =>
    req<any>(`/api/papers/${paperId}/translate/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    }),
  updateViewport: (paperId: string, blockIds: string[]) =>
    req<any>(`/api/papers/${paperId}/translate/viewport`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ block_ids: blockIds }),
    }),
  translateBlock: (blockId: string, modelProfileId: string, promptProfileId: string, forceRetranslate = true) =>
    req<any>(`/api/blocks/${blockId}/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model_profile_id: modelProfileId,
        prompt_profile_id: promptProfileId,
        force_retranslate: forceRetranslate,
      }),
    }),
  saveManualTranslation: (blockId: string, translatedText: string, lock = true) =>
    req<{ translation: TranslationRecord }>(`/api/blocks/${blockId}/translation`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ translated_text: translatedText, lock }),
    }),
  listBlockTranslations: (blockId: string) =>
    req<{ active_translation_id: string | null; versions: any[] }>(`/api/blocks/${blockId}/translations`),
  activateBlockTranslation: (blockId: string, translationId: string) =>
    req<{ translation: any }>(`/api/blocks/${blockId}/translations/${translationId}/activate`, {
      method: 'POST',
    }),
  saveAnnotation: (blockId: string, noteMarkdown: string) =>
    req<{ annotation: { id: string; note_markdown: string; updated_at: string } | null }>(
      `/api/blocks/${blockId}/annotation`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note_markdown: noteMarkdown }),
      }
    ),
  createHighlight: (
    blockId: string,
    body: { target: 'original' | 'translation'; quote: string; color?: HighlightColor; note?: string }
  ) =>
    req<{ highlight: HighlightItem }>(`/api/blocks/${blockId}/highlights`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  updateHighlight: (highlightId: string, body: { color?: HighlightColor; note?: string }) =>
    req<{ highlight: HighlightItem }>(`/api/highlights/${highlightId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  deleteHighlight: (highlightId: string) =>
    req<{ deleted: boolean }>(`/api/highlights/${highlightId}`, { method: 'DELETE' }),

  // Models, Prompts, Glossary
  getProviderPresets: () => req<{ presets: ProviderPreset[] }>('/api/provider-presets'),
  listModels: () => req<{ models: ModelProfile[] }>('/api/models'),
  createModel: (body: Record<string, any>) =>
    req<{ model: ModelProfile }>('/api/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  updateModel: (id: string, body: Record<string, any>) =>
    req<{ model: ModelProfile }>(`/api/models/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  deleteModel: (id: string) => req<{ deleted: boolean }>(`/api/models/${id}`, { method: 'DELETE' }),
  testModel: (id: string) =>
    req<{ ok: boolean; latency_ms: number; error: string }>(`/api/models/${id}/test`, { method: 'POST' }),
  fetchRemoteModels: (baseUrl: string, apiKey: string, modelId?: string) =>
    req<{ models: string[] }>('/api/models/fetch-remote-models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base_url: baseUrl, api_key: apiKey, model_id: modelId || null }),
    }),

  listPrompts: () => req<{ prompts: PromptProfile[] }>('/api/prompts'),
  createPrompt: (body: Record<string, any>) =>
    req<{ prompt: PromptProfile }>('/api/prompts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  updatePrompt: (id: string, body: Record<string, any>) =>
    req<{ prompt: PromptProfile }>(`/api/prompts/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  deletePrompt: (id: string) => req<{ deleted: boolean }>(`/api/prompts/${id}`, { method: 'DELETE' }),

  listGlossary: (scope = 'ai') => req<{ terms: GlossaryTerm[] }>(`/api/glossary?scope=${scope}`),
  addGlossaryTerm: (sourceTerm: string, targetTerm: string, notes = '') =>
    req<{ term: GlossaryTerm }>('/api/glossary', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'ai', source_term: sourceTerm, target_term: targetTerm, notes }),
    }),
  deleteGlossaryTerm: (id: string) => req<{ deleted: boolean }>(`/api/glossary/${id}`, { method: 'DELETE' }),

  shutdownServer: () => req<{ shutting_down: boolean }>('/api/system/shutdown', { method: 'POST' }),
};
