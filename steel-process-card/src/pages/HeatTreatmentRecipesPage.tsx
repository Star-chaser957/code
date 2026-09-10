import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HeatTreatmentRecipe } from '../../shared/types';
import { useAuth } from '../auth/AuthProvider';
import { api } from '../lib/api';

const SOURCE_LABELS = { reference: '标准/书本资料', enterprise: '企业工艺', experience: '生产经验' };

function cloneRecipe(recipe: HeatTreatmentRecipe): HeatTreatmentRecipe {
  return {
    ...recipe,
    library: { ...recipe.library },
    steps: recipe.steps.map((step) => ({ ...step })),
  };
}

function matchesSearch(recipe: HeatTreatmentRecipe, keyword: string) {
  const terms = keyword.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) {
    return true;
  }
  const searchableText = [
    recipe.standardNo,
    recipe.standardVersion,
    recipe.standardName,
    recipe.materialCode,
    recipe.materialGrade,
    recipe.materialAlias,
    recipe.groupName,
    recipe.category,
    recipe.library.name,
    recipe.library.sourceReference,
    recipe.applicability,
  ].join(' ').toLowerCase();
  return terms.every((term) => searchableText.includes(term));
}

export function HeatTreatmentRecipesPage() {
  const { isAdmin } = useAuth();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<HeatTreatmentRecipe[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [draft, setDraft] = useState<HeatTreatmentRecipe | null>(null);
  const [keyword, setKeyword] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [activeFilter, setActiveFilter] = useState('');
  const [history, setHistory] = useState<Array<{ item: HeatTreatmentRecipe; changedBy: string; createdAt: string }>>([]);
  const [pendingImport, setPendingImport] = useState<{ file: File; items: Awaited<ReturnType<typeof api.previewHeatTreatmentRecipes>>['items'] } | null>(null);

  const load = useCallback(async (preferredId = '') => {
    setLoading(true);
    try {
      const response = await api.listHeatTreatmentRecipes({ includeInactive: true });
      setItems(response.items);
      const nextId = preferredId || response.items[0]?.id || '';
      const selected = response.items.find((item) => item.id === nextId) ?? response.items[0] ?? null;
      setSelectedId(selected?.id ?? '');
      setDraft(selected ? { ...cloneRecipe(selected), library: { ...selected.library, changeReason: '' } } : null);
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '标准工艺加载失败。');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filteredItems = useMemo(() => {
    return items.filter((item) => matchesSearch(item, keyword) && (!sourceFilter || item.library.sourceType === sourceFilter)
      && (!activeFilter || item.isActive === (activeFilter === 'active')));
  }, [items, keyword, sourceFilter, activeFilter]);

  const statistics = useMemo(() => ({
    standards: new Set(items.map((item) => `${item.standardNo}|${item.standardVersion}`)).size,
    materials: new Set(items.map((item) => item.materialGrade || item.materialCode || item.materialAlias)).size,
    active: items.filter((item) => item.isActive).length,
  }), [items]);

  const selectRecipe = (recipe: HeatTreatmentRecipe) => {
    setSelectedId(recipe.id);
    setDraft({ ...cloneRecipe(recipe), library: { ...recipe.library, changeReason: '' } });
    setMessage('');
    setError('');
    setHistory([]);
  };

  const newRecipe = (source?: HeatTreatmentRecipe) => {
    const recipe: HeatTreatmentRecipe = source ? cloneRecipe(source) : {
      id: '', standardNo: '', standardVersion: '', standardName: '', category: '', materialCode: '', materialGrade: '', materialAlias: '',
      groupName: '', applicability: '', note: '', performanceSummary: '', steps: [{ stepType: '固溶', processText: '' }],
      isActive: true, sourceRow: 0, createdAt: '', updatedAt: '',
      library: { name: '', sourceType: 'experience', sourceReference: '', sourceRecipeId: '', sourceRevision: 0, equipment: '', revision: 1, changeReason: '' },
    };
    recipe.id = '';
    recipe.isActive = true;
    recipe.library = { ...recipe.library, revision: 1, changeReason: '',
      sourceType: source ? 'enterprise' : 'experience', sourceRecipeId: source?.id ?? '', sourceRevision: source?.library.revision ?? 0 };
    setDraft(recipe); setSelectedId(''); setHistory([]); setError(''); setMessage('');
  };

  const handleImport = async (file?: File) => {
    if (!file || !isAdmin) {
      return;
    }
    setImporting(true);
    setMessage('');
    setError('');
    try {
      const response = await api.previewHeatTreatmentRecipes(file);
      setPendingImport({ file, items: response.items });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '导入失败。');
    } finally {
      setImporting(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const confirmImport = async () => {
    if (!pendingImport) return;
    setImporting(true);
    try {
      const { summary } = await api.importHeatTreatmentRecipes(pendingImport.file);
      await load(); setPendingImport(null);
      setMessage(`追加 ${summary.importedCount} 条，跳过完全重复 ${summary.skippedCount} 条。`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : '导入失败。'); }
    finally { setImporting(false); }
  };

  const handleSave = async () => {
    if (!draft || !isAdmin) {
      return;
    }
    if (!draft.library.name.trim() || !(draft.materialCode.trim() || draft.materialGrade.trim() || draft.materialAlias.trim()) || draft.library.changeReason.trim().length < 2) {
      setError('请填写工艺名称、至少一个材料标识和本次修改原因。');
      return;
    }
    if (draft.steps.length === 0 || draft.steps.some((step) => !step.stepType.trim() || !step.processText.trim())) {
      setError('每条标准工艺至少需要一个完整的处理步骤。');
      return;
    }
    setSaving(true);
    setMessage('');
    setError('');
    try {
      const response = await api.updateHeatTreatmentRecipe(draft.id, {
        library: draft.library,
        standardNo: draft.standardNo,
        standardVersion: draft.standardVersion,
        standardName: draft.standardName,
        category: draft.category,
        materialCode: draft.materialCode,
        materialGrade: draft.materialGrade,
        materialAlias: draft.materialAlias,
        groupName: draft.groupName,
        applicability: draft.applicability,
        note: draft.note,
        performanceSummary: draft.performanceSummary,
        steps: draft.steps,
        isActive: draft.isActive,
      });
      setMessage(`工艺已保存为 V${response.item?.library.revision}，历史工艺卡参数保持原样。`);
      await load(response.item?.id ?? draft.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存失败。');
    } finally {
      setSaving(false);
    }
  };

  const copyEnterprise = async () => {
    const source = items.find((item) => item.id === draft?.id);
    if (!source) return;
    setSaving(true);
    try {
      const response = await api.updateHeatTreatmentRecipe('', { ...source, isActive: true,
        library: { ...source.library, name: `${source.library.name}（企业工艺）`, sourceType: 'enterprise',
          revision: 1, sourceRecipeId: source.id, sourceRevision: source.library.revision, changeReason: '从参考工艺复制建立企业工艺' } });
      setSourceFilter(''); setKeyword(''); setActiveFilter(''); setHistory([]);
      await load(response.item?.id);
      setMessage('企业工艺已创建并选中，可以直接编辑参数后保存。');
    } catch (reason) { setError(reason instanceof Error ? reason.message : '复制失败。'); }
    finally { setSaving(false); }
  };
  const toggleReference = async (active: boolean) => {
    if (!draft?.id) return;
    setSaving(true);
    try {
      await api.setHeatTreatmentRecipeActive(draft.id, active);
      await load(draft.id);
      setMessage(active ? '资料已启用。' : '资料已停用，历史工艺卡不受影响。');
    } catch (reason) { setError(reason instanceof Error ? reason.message : '状态保存失败。'); }
    finally { setSaving(false); }
  };
  const referenceReadonly = Boolean(draft?.id && draft.library.sourceType === 'reference');

  return (
    <div className="page heat-recipe-page">
      <header className="page__header">
        <div>
          <h2>热处理工艺库</h2>
          <p className="page__eyebrow">Heat Treatment Library</p>
          <p>积累参考资料、企业工艺与生产经验，按适用条件选用，每次修改保留版本。</p>
        </div>
        <div className="toolbar">
          {isAdmin ? <button type="button" className="button button--primary" onClick={() => newRecipe()}>新增工艺</button> : null}
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            hidden
            onChange={(event) => void handleImport(event.target.files?.[0])}
          />
          <button
            type="button"
            className="button button--primary"
            disabled={!isAdmin || importing}
            onClick={() => fileInputRef.current?.click()}
          >
            {importing ? '正在导入...' : '导入标准工艺 Excel'}
          </button>
        </div>
      </header>

      {message ? <div className="state">{message}</div> : null}
      {error ? <div className="state state--error">{error}</div> : null}
      {pendingImport ? <section className="panel">
        <h3>导入预览 · {pendingImport.items.length} 条</h3>
        <p>沿用现有标准工艺 Excel 模板。确认后追加为参考资料，完全重复的条目跳过，已有资料保留。</p>
        <div style={{ maxHeight: 220, overflow: 'auto' }}><table className="data-table"><thead><tr><th>材料</th><th>标准版本</th><th>工艺</th></tr></thead><tbody>
          {pendingImport.items.map((item, index) => <tr key={index}><td>{item.materialGrade || item.materialCode}</td><td>{item.standardNo} {item.standardVersion}</td><td>{item.steps.map((step) => step.stepType).join(' / ')}</td></tr>)}
        </tbody></table></div>
        <div className="toolbar"><button className="button button--primary" disabled={importing} onClick={() => void confirmImport()}>确认追加导入</button><button className="button button--ghost" disabled={importing} onClick={() => setPendingImport(null)}>取消</button></div>
      </section> : null}

      <section className="heat-recipe-stats">
        <div><strong>{items.length}</strong><span>工艺方案</span></div>
        <div><strong>{statistics.standards}</strong><span>标准版本</span></div>
        <div><strong>{statistics.materials}</strong><span>材料标识</span></div>
        <div><strong>{statistics.active}</strong><span>启用方案</span></div>
      </section>

      <section className="heat-recipe-workspace">
        <aside className="panel heat-recipe-list-panel">
          <label className="field"><span>来源</span><select value={sourceFilter} onChange={(event) => setSourceFilter(event.target.value)}><option value="">全部来源</option>{Object.entries(SOURCE_LABELS).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
          <label className="field"><span>使用状态</span><select value={activeFilter} onChange={(event) => setActiveFilter(event.target.value)}><option value="">全部状态</option><option value="active">启用</option><option value="inactive">停用</option></select></label>
          <label className="field">
            <span>搜索材料或标准</span>
            <input value={keyword} placeholder="牌号、数字代码、旧牌号、标准号" onChange={(event) => setKeyword(event.target.value)} />
          </label>
          <div className="heat-recipe-list-count">{loading ? '加载中...' : `显示 ${filteredItems.length} 条`}</div>
          <div className="heat-recipe-list">
            {filteredItems.map((item) => (
              <button
                type="button"
                key={item.id}
                className={`heat-recipe-list-item ${item.id === selectedId ? 'is-active' : ''}`}
                onClick={() => selectRecipe(item)}
              >
                <span><strong>{[item.materialCode, item.materialGrade, item.materialAlias].filter(Boolean).join(' / ')}</strong>{!item.isActive ? <em>已停用</em> : null}</span>
                <small>{item.standardNo} {item.standardVersion}{item.groupName ? ` · ${item.groupName}` : ''}</small>
                <small>{item.steps.map((step) => step.stepType).join(' + ')}</small>
                <small>{SOURCE_LABELS[item.library.sourceType]}{item.library.sourceType !== 'reference' ? ` · V${item.library.revision}` : ''} · {item.library.name}</small>
              </button>
            ))}
            {!loading && filteredItems.length === 0 ? <div className="state">没有匹配的标准工艺。</div> : null}
          </div>
        </aside>

        <fieldset disabled={!isAdmin || saving} className="panel heat-recipe-editor" style={{ minWidth: 0 }}>
          {!draft ? <div className="state">导入 Excel 后可在这里查看和维护标准工艺。</div> : (
            <>
              <div className="panel__header">
                <div>
                  <h3>{draft.materialGrade || draft.materialCode || draft.materialAlias}</h3>
                  <span>来源行：{draft.sourceRow || '-'}</span>
                </div>
                <label className="toggle-field">
                  <input type="checkbox" checked={draft.isActive} onChange={(event) => referenceReadonly ? void toggleReference(event.target.checked) : setDraft({ ...draft, isActive: event.target.checked })} />
                  <span>{draft.isActive ? '启用' : '停用'}</span>
                </label>
              </div>

              {referenceReadonly ? <p>标准/书本资料为只读。需要调整生产参数时，请复制为企业工艺。</p> : null}
              {isAdmin && draft.id ? <div className="toolbar"><button className="button button--primary" onClick={() => void copyEnterprise()}>复制为企业工艺</button>{!referenceReadonly ? <button className="button button--ghost" onClick={async () => {
                try { setHistory((await api.getHeatTreatmentRecipeVersions(draft.id)).items); }
                catch (reason) { setError(reason instanceof Error ? reason.message : '历史加载失败。'); }
              }}>查看历史版本</button> : null}</div> : null}
              {history.map((entry) => <details key={entry.item.library.revision}><summary>V{entry.item.library.revision} · {entry.changedBy} · {entry.item.library.changeReason}</summary><p>{entry.createdAt}</p><p>{entry.item.library.name} · {entry.item.materialGrade} · {entry.item.standardNo} {entry.item.standardVersion}</p><p>{entry.item.applicability}</p><p>{entry.item.library.equipment}</p>{entry.item.steps.map((step, index) => <p style={{ whiteSpace: 'pre-wrap' }} key={index}>{step.stepType}：{step.processText}</p>)}<p>{entry.item.performanceSummary}</p><p>{entry.item.note}</p></details>)}
              <fieldset disabled={referenceReadonly} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
              <div className="form-grid form-grid--editor">
                <label className="field"><span>工艺名称</span><input value={draft.library.name} onChange={(event) => setDraft({ ...draft, library: { ...draft.library, name: event.target.value } })} /></label>
                <label className="field"><span>来源类型</span><select value={draft.library.sourceType} onChange={(event) => setDraft({ ...draft, library: { ...draft.library, sourceType: event.target.value as HeatTreatmentRecipe['library']['sourceType'] } })}>{Object.entries(SOURCE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
                <label className="field"><span>书名/页码/来源说明</span><input value={draft.library.sourceReference} onChange={(event) => setDraft({ ...draft, library: { ...draft.library, sourceReference: event.target.value } })} /></label>
                <label className="field"><span>设备/装炉条件</span><input value={draft.library.equipment} onChange={(event) => setDraft({ ...draft, library: { ...draft.library, equipment: event.target.value } })} /></label>
              </div>
              {draft.library.sourceRecipeId ? <p>源工艺：{items.find((item) => item.id === draft.library.sourceRecipeId)?.library.name || '关联资料'} · V{draft.library.sourceRevision}</p> : null}

              <div className="form-grid form-grid--editor">
                {[
                  ['standardNo', '标准号'], ['standardVersion', '版本'], ['standardName', '标准名称'], ['category', '类别'],
                  ['materialCode', '数字代码'], ['materialGrade', '牌号'], ['materialAlias', '旧牌号/商业名'], ['groupName', '组别/状态'],
                ].map(([key, label]) => (
                  <label className="field" key={key}>
                    <span>{label}</span>
                    <input value={String(draft[key as keyof HeatTreatmentRecipe] ?? '')} onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} />
                  </label>
                ))}
              </div>

              <div className="heat-recipe-steps">
                <div className="detail-section__header">
                  <h4>处理步骤</h4>
                  <button type="button" className="button button--ghost button--small" onClick={() => setDraft({ ...draft, steps: [...draft.steps, { stepType: '其他', processText: '' }] })}>新增步骤</button>
                </div>
                {draft.steps.map((step, index) => (
                  <div className="heat-recipe-step" key={`${step.stepType}-${index}`}>
                    <label className="field">
                      <span>类型</span>
                      <select value={step.stepType} onChange={(event) => setDraft({ ...draft, steps: draft.steps.map((item, itemIndex) => itemIndex === index ? { ...item, stepType: event.target.value } : item) })}>
                        {['退火', '固溶', '淬火', '回火', '调质', '时效', '其他'].map((type) => <option key={type}>{type}</option>)}
                      </select>
                    </label>
                    <label className="field field--full">
                      <span>标准工艺原文</span>
                      <textarea value={step.processText} onChange={(event) => setDraft({ ...draft, steps: draft.steps.map((item, itemIndex) => itemIndex === index ? { ...item, processText: event.target.value } : item) })} />
                    </label>
                    <button type="button" className="button button--ghost button--small" disabled={draft.steps.length === 1} onClick={() => setDraft({ ...draft, steps: draft.steps.filter((_item, itemIndex) => itemIndex !== index) })}>删除</button>
                  </div>
                ))}
              </div>

              {[
                ['applicability', '适用条件/制度备注'],
                ['performanceSummary', '性能要求参考'],
                ['note', '补充备注'],
              ].map(([key, label]) => (
                <label className="field field--full" key={key}>
                  <span>{label}</span>
                  <textarea value={String(draft[key as keyof HeatTreatmentRecipe] ?? '')} onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} />
                </label>
              ))}

              </fieldset>
              {!referenceReadonly ? <div className="toolbar toolbar--end">
                <label className="field"><span>本次新增/修改原因（必填）</span><input value={draft.library.changeReason} onChange={(event) => setDraft({ ...draft, library: { ...draft.library, changeReason: event.target.value } })} /></label>
                <button type="button" className="button button--primary" disabled={saving || !isAdmin} onClick={() => void handleSave()}>{saving ? '保存中...' : draft.id ? `保存为 V${draft.library.revision + 1}` : '保存新工艺'}</button>
              </div> : null}
            </>
          )}
        </fieldset>
      </section>
    </div>
  );
}
