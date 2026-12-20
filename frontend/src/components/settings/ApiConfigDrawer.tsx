import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { api, GlossaryTerm, ModelProfile, PromptProfile } from '../../api/client';
import { useAppStore } from '../../stores/useAppStore';

export const ApiConfigDrawer: React.FC = () => {
  const {
    apiDrawerOpen,
    apiDrawerTab,
    closeApiDrawer,
    openApiDrawer,
    models,
    prompts,
    presets,
    refreshModels,
    refreshPrompts,
    setSelectedModelId,
    showToast,
  } = useAppStore();

  // Model form state
  const [editingModelId, setEditingModelId] = useState<string | null>(null);
  const [formName, setFormName] = useState('');
  const [formBaseUrl, setFormBaseUrl] = useState('https://api.deepseek.com/v1');
  const [formApiKey, setFormApiKey] = useState('');
  const [formModelName, setFormModelName] = useState('deepseek-chat');
  const [formTemp, setFormTemp] = useState(0.2);
  const [formMaxTokens, setFormMaxTokens] = useState(2048);
  const [formConcurrency, setFormConcurrency] = useState(3);
  const [formIsDefault, setFormIsDefault] = useState(true);
  const [showKey, setShowKey] = useState(false);
  const [remoteModels, setRemoteModels] = useState<string[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [savingModel, setSavingModel] = useState(false);

  // Prompt editor state
  const [selectedPrompt, setSelectedPrompt] = useState<PromptProfile | null>(null);
  const [pName, setPName] = useState('');
  const [pDesc, setPDesc] = useState('');
  const [pSystem, setPSystem] = useState('');
  const [pUserTpl, setPUserTpl] = useState('');
  const [pUseGlossary, setPUseGlossary] = useState(false);
  const [pUseContext, setPUseContext] = useState(true);

  // Glossary state
  const [terms, setTerms] = useState<GlossaryTerm[]>([]);
  const [newSrcTerm, setNewSrcTerm] = useState('');
  const [newTgtTerm, setNewTgtTerm] = useState('');

  useEffect(() => {
    if (apiDrawerOpen && apiDrawerTab === 'glossary') {
      api.listGlossary('ai').then((r) => setTerms(r.terms)).catch(() => {});
    }
    if (apiDrawerOpen && apiDrawerTab === 'prompts' && prompts.length > 0 && !selectedPrompt) {
      selectPromptForEdit(prompts[0]);
    }
  }, [apiDrawerOpen, apiDrawerTab, prompts]);

  const resetModelForm = () => {
    setEditingModelId(null);
    setFormName('');
    setFormBaseUrl('https://api.deepseek.com/v1');
    setFormApiKey('');
    setFormModelName('deepseek-chat');
    setFormTemp(0.2);
    setFormMaxTokens(2048);
    setFormConcurrency(3);
    setFormIsDefault(models.length === 0);
    setRemoteModels([]);
    setShowKey(false);
  };

  const loadModelForEdit = (m: ModelProfile) => {
    setEditingModelId(m.id);
    setFormName(m.name);
    setFormBaseUrl(m.base_url);
    setFormApiKey(m.api_key_masked);
    setFormModelName(m.model_name);
    setFormTemp(m.temperature);
    setFormMaxTokens(m.max_tokens);
    setFormConcurrency(m.max_concurrency);
    setFormIsDefault(m.is_default);
    setRemoteModels([]);
    setShowKey(false);
  };

  const applyPreset = (presetId: string) => {
    const p = presets.find((x) => x.id === presetId);
    if (!p) return;
    setFormBaseUrl(p.base_url);
    if (p.default_model) setFormModelName(p.default_model);
    if (!formName) setFormName(p.label.split(' ')[0]);
  };

  const handleFetchRemote = async () => {
    setFetchingModels(true);
    try {
      const res = await api.fetchRemoteModels(formBaseUrl, formApiKey, editingModelId || undefined);
      setRemoteModels(res.models);
      showToast(`已拉取 ${res.models.length} 个可用模型`);
    } catch (e: any) {
      showToast(e.message || '拉取模型列表失败');
    } finally {
      setFetchingModels(false);
    }
  };

  const handleSaveModel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formName.trim() || !formBaseUrl.trim() || !formModelName.trim()) {
      showToast('请填写配置名称、Base URL 和模型名称');
      return;
    }
    setSavingModel(true);
    try {
      const payload = {
        name: formName.trim(),
        provider_type: 'openai_compat',
        base_url: formBaseUrl.trim(),
        api_key: formApiKey,
        model_name: formModelName.trim(),
        temperature: formTemp,
        max_tokens: formMaxTokens,
        max_concurrency: formConcurrency,
        is_default: formIsDefault,
      };
      if (editingModelId) {
        await api.updateModel(editingModelId, payload);
        showToast('API 配置已更新');
      } else {
        const res = await api.createModel(payload);
        setSelectedModelId(res.model.id);
        showToast('API 配置已保存');
      }
      await refreshModels();
      resetModelForm();
    } catch (err: any) {
      showToast(err.message || '保存失败');
    } finally {
      setSavingModel(false);
    }
  };

  const handleTestModel = async (id: string) => {
    setTestingId(id);
    try {
      const res = await api.testModel(id);
      await refreshModels();
      if (res.ok) {
        showToast(`连通性测试通过 (${res.latency_ms}ms)`);
      } else {
        showToast(`测试失败: ${res.error}`);
      }
    } catch (err: any) {
      showToast(err.message || '测试失败');
    } finally {
      setTestingId(null);
    }
  };

  const handleDeleteModel = async (id: string) => {
    if (!window.confirm('确认删除此 API 配置？')) return;
    await api.deleteModel(id);
    await refreshModels();
    if (editingModelId === id) resetModelForm();
    showToast('已删除 API 配置');
  };

  const selectPromptForEdit = (p: PromptProfile) => {
    setSelectedPrompt(p);
    setPName(p.name);
    setPDesc(p.description);
    setPSystem(p.system_prompt);
    setPUserTpl(p.user_prompt_template);
    setPUseGlossary(p.use_glossary);
    setPUseContext(p.use_context_window);
  };

  const handleSavePrompt = async () => {
    if (!pName.trim() || !pSystem.trim()) return;
    const payload = {
      name: pName,
      description: pDesc,
      system_prompt: pSystem,
      user_prompt_template: pUserTpl,
      use_glossary: pUseGlossary,
      use_context_window: pUseContext,
    };
    if (selectedPrompt) {
      await api.updatePrompt(selectedPrompt.id, payload);
      showToast('提示词模板已更新');
    } else {
      await api.createPrompt(payload);
      showToast('自定义提示词已创建');
    }
    await refreshPrompts();
  };

  const handleAddTerm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSrcTerm.trim() || !newTgtTerm.trim()) return;
    await api.addGlossaryTerm(newSrcTerm.trim(), newTgtTerm.trim());
    setNewSrcTerm('');
    setNewTgtTerm('');
    const r = await api.listGlossary('ai');
    setTerms(r.terms);
    showToast('已添加 AI 术语');
  };

  if (!apiDrawerOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/35 backdrop-blur-[1px]"
      onClick={closeApiDrawer}
    >
      <div
        className="w-full max-w-2xl h-full flex flex-col border-l shadow-2xl"
        style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="px-5 py-4 border-b flex items-center justify-between"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div>
            <h2 className="text-base font-semibold">API 参数、提示词与术语表配置</h2>
            <p className="text-xs opacity-60 mt-0.5">所有密钥与配置仅保存在本地，翻译时可随时下拉切换</p>
          </div>
          <button onClick={closeApiDrawer} className="p-1.5 rounded-lg hover:bg-black/5 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b px-5 gap-4 text-sm" style={{ borderColor: 'var(--border-subtle)' }}>
          {(
            [
              ['models', '模型 API 配置'],
              ['prompts', '翻译提示词 (通用 / AI专业)'],
              ['glossary', 'AI 专业术语表'],
            ] as const
          ).map(([tabKey, label]) => (
            <button
              key={tabKey}
              onClick={() => openApiDrawer(tabKey)}
              className={`py-2.5 border-b-2 font-medium transition cursor-pointer ${
                apiDrawerTab === tabKey
                  ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400'
                  : 'border-transparent opacity-65 hover:opacity-100'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {apiDrawerTab === 'models' && (
            <>
              {/* Saved Model Profiles */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wider opacity-60">
                    已保存的模型配置 ({models.length})
                  </h3>
                  {editingModelId && (
                    <button
                      onClick={resetModelForm}
                      className="text-xs text-indigo-600 hover:underline flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" /> 新建配置
                    </button>
                  )}
                </div>

                {models.length === 0 ? (
                  <div
                    className="p-4 rounded-xl border border-dashed text-center text-xs opacity-70"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    尚未配置任何模型 API。请在下方选择服务商预设并填入 API Key。
                  </div>
                ) : (
                  <div className="space-y-2">
                    {models.map((m) => (
                      <div
                        key={m.id}
                        className="p-3 rounded-xl border flex items-center justify-between gap-3"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: editingModelId === m.id ? 'var(--accent)' : 'var(--border-subtle)',
                        }}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-sm truncate">{m.name}</span>
                            {m.is_default && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 font-medium">
                                默认
                              </span>
                            )}
                            {m.last_test_status === 'ok' && (
                              <span className="text-[11px] text-emerald-600 flex items-center gap-0.5">
                                <CheckCircle2 className="w-3 h-3" /> {m.last_test_latency_ms}ms
                              </span>
                            )}
                            {m.last_test_status === 'error' && (
                              <span className="text-[11px] text-rose-500 flex items-center gap-0.5" title={m.last_test_error}>
                                <XCircle className="w-3 h-3" /> 失败
                              </span>
                            )}
                          </div>
                          <div className="text-xs opacity-60 truncate mt-0.5">
                            {m.model_name} · {m.base_url} · 并发 {m.max_concurrency}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            onClick={() => handleTestModel(m.id)}
                            disabled={testingId === m.id}
                            className="px-2.5 py-1 rounded-lg text-xs border hover:bg-black/5 transition cursor-pointer flex items-center gap-1"
                            style={{ borderColor: 'var(--border-subtle)' }}
                          >
                            {testingId === m.id && <Loader2 className="w-3 h-3 animate-spin" />}
                            测试
                          </button>
                          <button
                            onClick={() => loadModelForEdit(m)}
                            className="px-2.5 py-1 rounded-lg text-xs border hover:bg-black/5 transition cursor-pointer"
                            style={{ borderColor: 'var(--border-subtle)' }}
                          >
                            编辑
                          </button>
                          <button
                            onClick={() => handleDeleteModel(m.id)}
                            className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                            title="删除"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Add / Edit Form */}
              <form
                onSubmit={handleSaveModel}
                className="p-4 rounded-xl border space-y-4"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-surface)' }}
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold">
                    {editingModelId ? '编辑模型配置' : '新增模型 API 配置'}
                  </h3>
                  {!editingModelId && (
                    <select
                      onChange={(e) => applyPreset(e.target.value)}
                      defaultValue=""
                      className="text-xs px-2.5 py-1 rounded-lg border bg-transparent"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <option value="" disabled>
                        ⚡ 选择服务商快捷预设...
                      </option>
                      {presets.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium mb-1 opacity-75">配置名称 *</label>
                    <input
                      value={formName}
                      onChange={(e) => setFormName(e.target.value)}
                      placeholder="例如: DeepSeek-V3 日常"
                      className="w-full px-3 py-1.5 text-sm rounded-lg border bg-transparent"
                      style={{ borderColor: 'var(--border-subtle)' }}
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1 opacity-75">Base URL *</label>
                    <input
                      value={formBaseUrl}
                      onChange={(e) => setFormBaseUrl(e.target.value)}
                      placeholder="https://api.deepseek.com/v1"
                      className="w-full px-3 py-1.5 text-sm rounded-lg border bg-transparent font-mono text-xs"
                      style={{ borderColor: 'var(--border-subtle)' }}
                      required
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium mb-1 opacity-75">
                    API Key（本地 Ollama 可留空）
                  </label>
                  <div className="relative">
                    <input
                      type={showKey ? 'text' : 'password'}
                      value={formApiKey}
                      onChange={(e) => setFormApiKey(e.target.value)}
                      placeholder="sk-..."
                      className="w-full px-3 py-1.5 pr-9 text-sm rounded-lg border bg-transparent font-mono text-xs"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    />
                    <button
                      type="button"
                      onClick={() => setShowKey(!showKey)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 opacity-50 hover:opacity-100 cursor-pointer"
                    >
                      {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-medium opacity-75">模型名称 (Model ID) *</label>
                    <button
                      type="button"
                      onClick={handleFetchRemote}
                      disabled={fetchingModels}
                      className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1 cursor-pointer"
                    >
                      <RefreshCw className={`w-3 h-3 ${fetchingModels ? 'animate-spin' : ''}`} />
                      拉取远端模型列表
                    </button>
                  </div>
                  <input
                    value={formModelName}
                    onChange={(e) => setFormModelName(e.target.value)}
                    placeholder="例如: deepseek-chat / gpt-4o-mini / qwen-plus"
                    className="w-full px-3 py-1.5 text-sm rounded-lg border bg-transparent font-mono text-xs"
                    style={{ borderColor: 'var(--border-subtle)' }}
                    required
                  />
                  {remoteModels.length > 0 && (
                    <select
                      value={formModelName}
                      onChange={(e) => setFormModelName(e.target.value)}
                      className="mt-2 w-full px-2.5 py-1.5 text-xs rounded-lg border bg-transparent"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <option value="">-- 从远端模型中选择 --</option>
                      {remoteModels.map((rm) => (
                        <option key={rm} value={rm}>
                          {rm}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium mb-1 opacity-75">
                      Temperature ({formTemp})
                    </label>
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step="0.05"
                      value={formTemp}
                      onChange={(e) => setFormTemp(parseFloat(e.target.value))}
                      className="w-full accent-indigo-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1 opacity-75">最大并发段数</label>
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={formConcurrency}
                      onChange={(e) => setFormConcurrency(parseInt(e.target.value, 10) || 3)}
                      className="w-full px-2.5 py-1 text-sm rounded-lg border bg-transparent"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1 opacity-75">Max Tokens</label>
                    <input
                      type="number"
                      min={256}
                      max={16384}
                      step={256}
                      value={formMaxTokens}
                      onChange={(e) => setFormMaxTokens(parseInt(e.target.value, 10) || 2048)}
                      className="w-full px-2.5 py-1 text-sm rounded-lg border bg-transparent"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between pt-2">
                  <label className="flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formIsDefault}
                      onChange={(e) => setFormIsDefault(e.target.checked)}
                      className="accent-indigo-600"
                    />
                    设为默认翻译模型
                  </label>
                  <button
                    type="submit"
                    disabled={savingModel}
                    className="px-4 py-1.5 rounded-lg text-sm font-medium bg-indigo-600 text-white hover:bg-indigo-700 transition cursor-pointer"
                  >
                    {savingModel ? '保存中...' : editingModelId ? '保存修改' : '保存配置'}
                  </button>
                </div>
              </form>
            </>
          )}

          {apiDrawerTab === 'prompts' && (
            <div className="space-y-4">
              <div className="flex items-center gap-2 flex-wrap">
                {prompts.map((p) => (
                  <button
                    key={p.id}
                    onClick={() => selectPromptForEdit(p)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition cursor-pointer flex items-center gap-1.5 ${
                      selectedPrompt?.id === p.id
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'hover:bg-black/5'
                    }`}
                    style={{ borderColor: selectedPrompt?.id === p.id ? undefined : 'var(--border-subtle)' }}
                  >
                    <Sparkles className="w-3 h-3" />
                    {p.name}
                  </button>
                ))}
                <button
                  onClick={() => {
                    setSelectedPrompt(null);
                    setPName('自定义学术翻译');
                    setPDesc('');
                    setPSystem('你是一位专业的学术论文翻译专家，请将英文段落准确翻译为流畅中文，保留公式占位符与引用标注。');
                    setPUserTpl(
                      '<paper_info>\n标题: {paper_title}\n章节: {section_heading}\n</paper_info>\n{glossary_section}{context_section}<target_paragraph>\n{target_text}\n</target_paragraph>'
                    );
                    setPUseGlossary(false);
                    setPUseContext(true);
                  }}
                  className="px-2.5 py-1.5 rounded-lg text-xs border border-dashed hover:bg-black/5 cursor-pointer flex items-center gap-1"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <Plus className="w-3.5 h-3.5" /> 新建提示词
                </button>
              </div>

              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium mb-1 opacity-75">提示词名称</label>
                  <input
                    value={pName}
                    onChange={(e) => setPName(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm rounded-lg border bg-transparent"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1 opacity-75">System Prompt（系统指令）</label>
                  <textarea
                    rows={10}
                    value={pSystem}
                    onChange={(e) => setPSystem(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-lg border bg-transparent font-mono leading-relaxed"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  />
                </div>
                <div className="flex items-center gap-5 text-xs">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={pUseGlossary}
                      onChange={(e) => setPUseGlossary(e.target.checked)}
                      className="accent-indigo-600"
                    />
                    自动注入命中的 AI 专业术语表
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={pUseContext}
                      onChange={(e) => setPUseContext(e.target.checked)}
                      className="accent-indigo-600"
                    />
                    携带前一段只读上下文（保持连贯）
                  </label>
                </div>
                <div className="flex justify-end">
                  <button
                    onClick={handleSavePrompt}
                    className="px-4 py-1.5 rounded-lg text-sm font-medium bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer"
                  >
                    保存提示词模板
                  </button>
                </div>
              </div>
            </div>
          )}

          {apiDrawerTab === 'glossary' && (
            <div className="space-y-4">
              <form onSubmit={handleAddTerm} className="flex gap-2">
                <input
                  value={newSrcTerm}
                  onChange={(e) => setNewSrcTerm(e.target.value)}
                  placeholder="英文术语 (如 Role-playing agents)"
                  className="flex-1 px-3 py-1.5 text-xs rounded-lg border bg-transparent"
                  style={{ borderColor: 'var(--border-subtle)' }}
                />
                <input
                  value={newTgtTerm}
                  onChange={(e) => setNewTgtTerm(e.target.value)}
                  placeholder="中文标准译法 (如 角色扮演智能体)"
                  className="flex-1 px-3 py-1.5 text-xs rounded-lg border bg-transparent"
                  style={{ borderColor: 'var(--border-subtle)' }}
                />
                <button
                  type="submit"
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer"
                >
                  添加
                </button>
              </form>

              <div className="border rounded-xl overflow-hidden" style={{ borderColor: 'var(--border-subtle)' }}>
                <table className="w-full text-xs">
                  <thead style={{ backgroundColor: 'var(--bg-surface)' }}>
                    <tr>
                      <th className="text-left px-3 py-2 font-medium">英文术语</th>
                      <th className="text-left px-3 py-2 font-medium">中文标准译法</th>
                      <th className="w-10"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                    {terms.map((t) => (
                      <tr key={t.id}>
                        <td className="px-3 py-2 font-mono">{t.source_term}</td>
                        <td className="px-3 py-2">{t.target_term}</td>
                        <td className="px-2 py-2 text-right">
                          <button
                            onClick={async () => {
                              await api.deleteGlossaryTerm(t.id);
                              setTerms(terms.filter((x) => x.id !== t.id));
                            }}
                            className="p-1 text-rose-500 hover:bg-rose-500/10 rounded cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
