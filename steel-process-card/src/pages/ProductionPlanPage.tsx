import { useEffect, useMemo, useState } from 'react';
import type { ProductionPlanAttachment } from '../../shared/types';
import { useAuth } from '../auth/AuthProvider';
import { ProductionPlanAttachmentPanel, ProductionPlanPreviewDialog } from '../components/ProductionPlanAttachmentPanel';
import { ProductionPlanCardsDialog } from '../components/ProductionPlanCardsDialog';
import { useToast } from '../components/ToastProvider';
import { api } from '../lib/api';

const allowedTypes = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'];

function validateFile(file: File) {
  if (!allowedTypes.includes(file.type)) {
    return '仅支持 PNG、JPG、WEBP 图片或 PDF 文件。';
  }
  if (file.size > 15 * 1024 * 1024) {
    return '生产计划单不能超过 15MB。';
  }
  return '';
}

function FileHistory({item}:{item:ProductionPlanAttachment}) {
  const [preview,setPreview] = useState<{url:string;type:string}>();
  useEffect(()=>()=>{ if (preview) URL.revokeObjectURL(preview.url); },[preview]);
  const [rows,setRows] = useState<Awaited<ReturnType<typeof api.planHistory>>>();
  const [error,setError] = useState('');
  return <details className="v11-files" onToggle={event=>{
    if (!event.currentTarget.open) return;
    setError('');
    void api.planHistory(item.id).then(setRows).catch(()=>setError('读取失败，请重新展开'));
  }}>
    <summary>附件历史</summary>
    <ProductionPlanPreviewDialog open={!!preview} previewUrl={preview?.url ?? ''} mimeType={preview?.type ?? ''}
      fileName={item.planNumber} onClose={()=>setPreview(undefined)} />
    {error || (rows ? rows.map((row,index)=><div key={row.fileKey}>
      <button className="link-button" type="button" onClick={async()=>{
        try {
          const blob = await api.getProductionPlanContent(row.fileKey);
          setPreview({url:URL.createObjectURL(blob),type:row.mimeType});
        } catch { setError('无法查看文件，请核对附件备份。'); }
      }}>
        查看 V{rows.length-index}{row.current?'（当前）':''}
      </button>
      <small>{row.uploadedByName} · {new Date(row.createdAt).toLocaleString('zh-CN')}</small>
      {!row.cards.length && <small>未关联工艺卡</small>}
      {row.cards.map(c=><a key={c.id} href={`/cards/${c.id}/print`} target="_blank" rel="noreferrer">
        {c.product_name} · {c.material} · 工艺卡 V{c.version_no}
      </a>)}
    </div>) : '正在读取…')}
  </details>;
}

export function ProductionPlanPage() {
  const { user, isAdmin, hasWorkflowRole } = useAuth();
  const { pushToast } = useToast();
  const canManage = isAdmin || hasWorkflowRole('prepare');
  const [items, setItems] = useState<ProductionPlanAttachment[]>([]);
  const [planNumber, setPlanNumber] = useState('');
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [pendingPreviewUrl, setPendingPreviewUrl] = useState('');
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const [previewItem, setPreviewItem] = useState<ProductionPlanAttachment | null>(null);
  const [relationItem, setRelationItem] = useState<ProductionPlanAttachment | null>(null);
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const filteredItems = useMemo(() => items.filter((item) => item.planNumber.toLowerCase().includes(keyword.trim().toLowerCase())), [items, keyword]);
  const totalPages = Math.max(1, Math.ceil(filteredItems.length / 12));
  const currentPage = Math.min(page, totalPages);
  const visibleItems = useMemo(() => filteredItems.slice((currentPage - 1) * 12, currentPage * 12), [filteredItems, currentPage]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const loadItems = async () => {
    setLoading(true);
    try {
      const response = await api.listProductionPlans();
      setItems(response.items);
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '生产计划单附件加载失败。');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadItems();
  }, []);

  useEffect(() => {
    if (!pendingFile) {
      setPendingPreviewUrl('');
      return;
    }
    const objectUrl = URL.createObjectURL(pendingFile);
    setPendingPreviewUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [pendingFile]);

  useEffect(() => {
    let active = true;
    const objectUrls: string[] = [];
    setPreviewUrls({});
    let nextIndex = 0;
    const worker = async () => {
      while (active && nextIndex < visibleItems.length) {
        const item = visibleItems[nextIndex++];
        try {
          const url = URL.createObjectURL(await api.getProductionPlanContent(item.id));
          if (!active) { URL.revokeObjectURL(url); return; }
          objectUrls.push(url);
          setPreviewUrls((current) => ({ ...current, [item.id]: url }));
        } catch {
          // Leave the attachment card available even if its preview fails.
        }
      }
    };
    void Promise.all(Array.from({ length: 3 }, () => worker()));
    return () => {
      active = false;
      objectUrls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [visibleItems]);

  const selectPendingFile = (file: File) => {
    const validationError = validateFile(file);
    if (validationError) {
      setError(validationError);
      return;
    }
    setPendingFile(file);
    setError('');
  };

  const handleUpload = async () => {
    if (!planNumber.trim() || !pendingFile) {
      setError('请填写计划单号并选择附件。');
      return;
    }
    setSaving(true);
    try {
      await api.uploadProductionPlan(planNumber.trim(), pendingFile);
      setPlanNumber('');
      setPendingFile(null);
      await loadItems();
      pushToast({ tone: 'success', title: '计划单已上传', description: '现在可以在新建工艺卡中按计划单号匹配。' });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '生产计划单上传失败。');
    } finally {
      setSaving(false);
    }
  };

  const handleReplace = async (item: ProductionPlanAttachment, file?: File) => {
    if (!file) {
      return;
    }
    const validationError = validateFile(file);
    if (validationError) {
      setError(validationError);
      return;
    }
    setSaving(true);
    try {
      await api.uploadProductionPlan(item.planNumber, file, item.id);
      await loadItems();
      pushToast({ tone: 'success', title: '附件已替换', description: item.planNumber });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '附件替换失败。');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (item: ProductionPlanAttachment) => {
    if (!window.confirm(`确定删除生产计划单“${item.planNumber}”吗？`)) {
      return;
    }
    setSaving(true);
    try {
      await api.deleteProductionPlan(item.id);
      await loadItems();
      pushToast({ tone: 'success', title: '计划单已删除', description: item.planNumber });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '生产计划单删除失败。');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="page production-plan-page">
      <ProductionPlanPreviewDialog
        open={Boolean(previewItem)}
        previewUrl={previewItem?.id === 'pending' ? pendingPreviewUrl : previewItem ? previewUrls[previewItem.id] || '' : ''}
        mimeType={previewItem?.mimeType || ''}
        fileName={previewItem?.planNumber || '生产计划单'}
        onClose={() => setPreviewItem(null)}
      />
      <ProductionPlanCardsDialog plan={relationItem} onClose={() => setRelationItem(null)} />
      <header className="page__header">
        <div><p className="page__eyebrow">Production Plans</p><h2>计划单列表</h2><p>按计划单号集中管理原图或 PDF，同一份计划单可以关联多张工艺卡。</p></div>
      </header>

      {error ? <div className="state state--error">{error}</div> : null}

      {canManage ? (
        <section className="panel production-plan-upload-panel">
          <div className="panel__header"><div><h3>上传计划单</h3><span>只登记计划单号和原始附件，不读取或解析文件内容。</span></div></div>
          <div className="production-plan-upload-grid">
            <label className="field"><span>计划单号</span><input value={planNumber} onChange={(event) => setPlanNumber(event.target.value)} placeholder="例如 XM26080036" /></label>
            <ProductionPlanAttachmentPanel
              attachment={null}
              pendingFile={pendingFile}
              previewUrl={pendingPreviewUrl}
              editable
              onSelect={selectPendingFile}
              onDelete={() => setPendingFile(null)}
              onOpen={() => pendingFile && setPreviewItem({ fileKey: '', id: 'pending', planNumber, fileName: pendingFile.name, mimeType: pendingFile.type, size: pendingFile.size, uploadedByName: user?.displayName || '', createdAt: new Date().toISOString(), linkedCardCount: 0 })}
            />
            <div className="toolbar production-plan-upload-actions"><button type="button" className="button button--primary" disabled={saving} onClick={() => void handleUpload()}>{saving ? '正在上传...' : '上传并保存'}</button></div>
          </div>
        </section>
      ) : null}

      <section className="panel">
        <div className="panel__header"><div><h3>计划单列表</h3><span>共 {filteredItems.length} 份</span></div><input className="production-plan-search" value={keyword} onChange={(event) => { setKeyword(event.target.value); setPage(1); setPreviewItem(null); }} placeholder="搜索计划单号" /></div>
        {loading ? <div className="state">正在读取附件...</div> : (
          <div className="production-plan-library">
            {visibleItems.map((item) => (
              <article className="production-plan-library__item" key={item.id}>
                <div className="production-plan-library__heading"><div><strong>{item.planNumber}</strong><button type="button" className={`production-plan-link-count ${item.linkedCardCount > 0 ? 'has-links' : ''}`} onClick={() => setRelationItem(item)}>已关联 <b>{item.linkedCardCount}</b> 张工艺卡<small>点击查看</small></button></div><small>{new Date(item.createdAt).toLocaleDateString('zh-CN')}</small></div>
                <ProductionPlanAttachmentPanel attachment={item} previewUrl={previewUrls[item.id] || ''} compact onOpen={() => setPreviewItem(item)} />
                <FileHistory key={item.fileKey} item={item} />
                {canManage ? <div className="toolbar production-plan-library__actions"><label className="button button--ghost button--small">替换附件<input type="file" accept="image/png,image/jpeg,image/webp,application/pdf" hidden disabled={saving} onChange={(event) => void handleReplace(item, event.target.files?.[0])} /></label><button type="button" className="button button--danger-ghost button--small" disabled={saving || item.linkedCardCount > 0} title={item.linkedCardCount > 0 ? '已关联工艺卡，不能删除' : ''} onClick={() => void handleDelete(item)}>删除</button></div> : null}
              </article>
            ))}
            {filteredItems.length === 0 ? <div className="state">当前没有符合条件的生产计划单附件。</div> : null}
          </div>
        )}
        <div className="toolbar toolbar--end">
          <span>第 {currentPage} / {totalPages} 页，每页 12 份</span>
          <button type="button" className="button button--ghost" disabled={currentPage <= 1} onClick={() => { setPreviewItem(null); setPage(currentPage - 1); }}>上一页</button>
          <button type="button" className="button button--ghost" disabled={currentPage >= totalPages} onClick={() => { setPreviewItem(null); setPage(currentPage + 1); }}>下一页</button>
        </div>
      </section>
    </div>
  );
}
