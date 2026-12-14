import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import dayjs from 'dayjs';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type {
  ProductionOperationProgress,
  ProductionScheduleCard,
  ProductionScheduleFilters,
  ProductionScheduleOperation,
  ProductionScheduleOverview,
} from '../../shared/types';
import { PROCESS_CATALOG } from '../../shared/process-catalog';
import { useToast } from '../components/ToastProvider';
import { api } from '../lib/api';

type SelectedOperation = {
  card: ProductionScheduleCard;
  operation: ProductionScheduleOperation;
};

type ScheduleComparison = {
  label: string;
  tone: 'success' | 'danger' | 'active' | 'pending';
  plannedDays: number;
  scheduledDays: number | null;
  baselineLabel: '原计划' | '实际排产';
  actualDays: number | null;
  cycleVarianceDays: number | null;
  completionVarianceDays: number | null;
};

const DAY_WIDTH = 42;
const CARD_WIDTH = 286;
const MAX_RANGE_DAYS = 62;


function buildDateRange(startDate: string, endDate: string) {
  const start = dayjs(startDate);
  const end = dayjs(endDate);
  if (!start.isValid() || !end.isValid() || end.isBefore(start, 'day')) {
    return [];
  }
  const count = Math.min(end.diff(start, 'day') + 1, MAX_RANGE_DAYS);
  return Array.from({ length: count }, (_, index) => start.add(index, 'day').format('YYYY-MM-DD'));
}

function operationColor(code: string) {
  const index = PROCESS_CATALOG.findIndex((item) => item.code === code);
  const seed = index >= 0 ? index : Array.from(code).reduce((total, character) => total * 31 + character.charCodeAt(0), 0);
  return `hsl(${Math.abs(seed * 137.508) % 360}, 52%, 36%)`;
}

function rangePosition(startDate: string, endDate: string, days: string[]) {
  if (!startDate || !endDate || days.length === 0) {
    return null;
  }
  const visibleStart = dayjs(startDate).isBefore(days[0], 'day')
    ? days[0]
    : startDate;
  const visibleEnd = dayjs(endDate).isAfter(days.at(-1), 'day')
    ? days.at(-1) ?? endDate
    : endDate;
  if (dayjs(visibleEnd).isBefore(visibleStart, 'day')) {
    return null;
  }
  const left = dayjs(visibleStart).diff(days[0], 'day') * DAY_WIDTH;
  const width = (dayjs(visibleEnd).diff(visibleStart, 'day') + 1) * DAY_WIDTH;
  return { left, width };
}

function getScheduleComparison(
  operation: ProductionScheduleOperation,
  progress: ProductionOperationProgress = operation.progress,
): ScheduleComparison {
  const plannedDays = dayjs(operation.plannedEndDate).diff(operation.plannedStartDate, 'day') + 1;
  const hasScheduledRange = Boolean(progress.scheduledStartDate && progress.scheduledEndDate);
  const baselineStartDate = hasScheduledRange ? progress.scheduledStartDate : operation.plannedStartDate;
  const baselineEndDate = hasScheduledRange ? progress.scheduledEndDate : operation.plannedEndDate;
  const scheduledDays = hasScheduledRange
    ? dayjs(progress.scheduledEndDate).diff(progress.scheduledStartDate, 'day') + 1
    : null;
  const baselineLabel = hasScheduledRange ? '实际排产' : '原计划';
  const actualDays = progress.actualStartDate && progress.actualEndDate
    ? dayjs(progress.actualEndDate).diff(progress.actualStartDate, 'day') + 1
    : null;
  if (progress.actualEndDate) {
    const difference = dayjs(progress.actualEndDate).diff(baselineEndDate, 'day');
    return {
      label: difference < 0 ? `较${baselineLabel}提前 ${Math.abs(difference)} 天` : difference > 0 ? `较${baselineLabel}延期 ${difference} 天` : `按${baselineLabel}完成`,
      tone: difference > 0 ? 'danger' : 'success',
      plannedDays,
      scheduledDays,
      baselineLabel,
      actualDays,
      cycleVarianceDays: actualDays === null
        ? null
        : actualDays - dayjs(baselineEndDate).diff(baselineStartDate, 'day') - 1,
      completionVarianceDays: difference,
    };
  }

  if (progress.actualStartDate) {
    const overdueDays = dayjs().startOf('day').diff(baselineEndDate, 'day');
    return {
      label: overdueDays > 0 ? `已延期 ${overdueDays} 天，尚未完成` : '正常进行',
      tone: overdueDays > 0 ? 'danger' : 'active',
      plannedDays,
      scheduledDays,
      baselineLabel,
      actualDays: null,
      cycleVarianceDays: null,
      completionVarianceDays: overdueDays > 0 ? overdueDays : null,
    };
  }

  return {
    label: '实际数据待补充',
    tone: 'pending',
    plannedDays,
    scheduledDays,
    baselineLabel,
    actualDays: null,
    cycleVarianceDays: null,
    completionVarianceDays: null,
  };
}

function ScheduleHistory() {
  const [keyword,setKeyword] = useState('');
  const [result,setResult] = useState<Awaited<ReturnType<typeof api.scheduleHistory>>>();
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  async function search() {
    setBusy(true);
    setError('');
    try { setResult(await api.scheduleHistory(keyword)); }
    catch (e) { setError(e instanceof Error ? e.message : '查询失败'); }
    finally { setBusy(false); }
  }
  return <details className="panel" onToggle={e => {
    if (e.currentTarget.open && !result && !busy) void search();
  }}>
    <summary style={{cursor:'pointer',fontWeight:700}}>排程历史归档</summary>
    <p>只读显示升级后版本替代或作废时已登记的进度，不计入当前负荷。</p>
    <form className="toolbar" onSubmit={e=>{e.preventDefault();void search();}}>
      <input aria-label="归档关键词" placeholder="计划单号、产品、材质" value={keyword} onChange={e=>setKeyword(e.target.value)} />
      <button className="button button--primary" disabled={busy}>{busy?'查询中':'查询归档'}</button>
    </form>
    {error ? <p role="alert">{error}</p> : result && (result.items.length ? <>
      {result.more && <p>仅显示最近 200 条，请缩小查询范围。</p>}
      <div style={{overflow:'auto',maxHeight:'48vh'}}>
        <table style={{minWidth:930,width:'100%',textAlign:'left'}}>
          <thead><tr>{['计划单 / 原版','产品 / 材质 / 规格','工序','排产 / 重量','实际 / 产量','登记人 / 说明','归档日期'].map(t=><th key={t}>{t}</th>)}</tr></thead>
          <tbody>{result.items.map((r,i)=><tr key={i}>
            <td><a href={`/cards/${r.id}/print`} target="_blank" rel="noreferrer">{r.plan_number} · V{r.version_no}</a></td>
            <td>{r.product_name}<br/>{r.material} {r.specification}</td><td>{r.operation}</td>
            <td>{r.scheduled || '-'}<br/>{r.weight && r.weight+' kg'}</td>
            <td>{r.actual || '-'}<br/>{r.output && r.output+' kg'}</td>
            <td style={{maxWidth:180,overflowWrap:'anywhere'}}>{r.operator}<br/>{r.note}</td>
            <td>{r.status==='voided'?'作废':'版本替代'}<br/>{new Date(r.updated_at).toLocaleDateString('zh-CN')}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </> : <p>暂无匹配的历史进度。</p>)}
  </details>;
}

function ReviewChanges({id}:{id:string}) {
  const [changes,setChanges] = useState<Awaited<ReturnType<typeof api.getProcessCardRevisionDiff>>>();
  useEffect(()=>{
    let active=true;
    void api.getProcessCardRevisionDiff(id).then(data=>{if(active)setChanges(data);})
      .catch(()=>{if(active)setChanges(null);});
    return ()=>{active=false;};
  },[id]);
  return <div className="v11-warning">
    <strong>待复核 · 请核对继承进度与本次工艺卡变更</strong>
    {changes?.changes.length ? changes.changes.map((c,i)=><div className="v11-change" key={i}>
      <b>{c.field}</b><span>V{changes.sourceVersionNo}：{c.before || '-'}</span><span>V{changes.currentVersionNo}：{c.after || '-'}</span>
    </div>) : <p>{changes===undefined?'正在加载…':'请打开工艺卡核对历史版本。'}</p>}
  </div>;
}

function emptyProgress(): ProductionOperationProgress {
  return {
    status: 'not_started',
    scheduledQuantity: '',
    scheduledStartDate: '',
    scheduledEndDate: '',
    actualStartDate: '',
    actualEndDate: '',
    completedQuantity: '',
    note: '',
    updatedByName: '',
    updatedAt: '',
  };
}

function TimelineView({
  cards,
  days,
  selected,
  onSelect,
  onOpenCard,
}: {
  cards: ProductionScheduleCard[];
  days: string[];
  selected: SelectedOperation | null;
  onSelect: (selection: SelectedOperation) => void;
  onOpenCard: (cardId: string) => void;
}) {
  const timelineWidth = days.length * DAY_WIDTH;
  const dayCells = days.map(date => <i className={[0,6].includes(dayjs(date).day()) ? 'is-weekend' : ''} key={date} />);
  const scrollRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ x: number; scrollLeft: number } | null>(null);
  const rowStyle = { gridTemplateColumns: `${CARD_WIDTH}px ${timelineWidth}px` };
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [focusedOrder, setFocusedOrder] = useState<string | null>(null);
  const groups = new Map<string, ProductionScheduleCard[]>();
  cards.forEach((card) => {
    const key = JSON.stringify([card.customerCode, card.planNumber || card.id]);
    groups.set(key, [...(groups.get(key) || []), card]);
  });
  const activeFocus = focusedOrder && groups.has(focusedOrder) ? focusedOrder : null;

  return (
    <>
    <div className="schedule-group-guide">
      <span>按订单分组，每张工艺卡独立展示；同名工序不代表合批生产。路线仅含当前筛选下已填写时间的工序。</span>
      {activeFocus ? <button type="button" className="button button--ghost button--small" onClick={() => setFocusedOrder(null)}>显示全部订单</button> : null}
    </div>
    <div className="schedule-scroll" ref={scrollRef}>
      <div className="schedule-timeline" style={{ minWidth: CARD_WIDTH + timelineWidth }}>
        <div className="schedule-timeline__header" style={rowStyle}>
          <div className="schedule-timeline__corner">订单 / 产品</div>
          <div className="schedule-timeline__days schedule-timeline__days--draggable"
            tabIndex={0} aria-label="日期时间轴，可左右拖动或使用左右方向键滚动" title="拖动日期表头可左右查看"
            onPointerDown={(event) => {
              if (event.button !== 0 || !scrollRef.current) return;
              dragRef.current = { x: event.clientX, scrollLeft: scrollRef.current.scrollLeft };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              if (dragRef.current && scrollRef.current) scrollRef.current.scrollLeft = dragRef.current.scrollLeft + dragRef.current.x - event.clientX;
            }}
            onPointerUp={(event) => {
              dragRef.current = null;
              if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
            }}
            onPointerCancel={() => { dragRef.current = null; }}
            onLostPointerCapture={() => { dragRef.current = null; }}
            onKeyDown={(event) => {
              if (scrollRef.current && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
                event.preventDefault();
                scrollRef.current.scrollLeft += event.key === 'ArrowLeft' ? -DAY_WIDTH * 3 : DAY_WIDTH * 3;
              }
            }}>
            {days.map((date) => (
              <div className={`schedule-day ${dayjs(date).day() === 0 || dayjs(date).day() === 6 ? 'is-weekend' : ''}`} key={date}>
                <strong>{dayjs(date).format('M/D')}</strong>
                <span>{['周日', '周一', '周二', '周三', '周四', '周五', '周六'][dayjs(date).day()]}</span>
              </div>
            ))}
          </div>
        </div>
        {Array.from(groups).filter(([key]) => !activeFocus || key === activeFocus).map(([key, orderCards]) => (
          <Fragment key={key}>
          <div className="schedule-order-heading">
            <button type="button" aria-expanded={!collapsed.includes(key)} onClick={() => setCollapsed((current) => current.includes(key) ? current.filter((item) => item !== key) : [...current, key])}>
              <span>{collapsed.includes(key) ? '+' : '-'}</span> {orderCards[0].planNumber || '未填订单号'}
              <small>客户 {orderCards[0].customerCode || '未填写'} · {orderCards.length} 张工艺卡</small>
            </button>
            <button type="button" onClick={() => { setFocusedOrder(key); setCollapsed((current) => current.filter((item) => item !== key)); }}>只看此订单</button>
          </div>
        {!collapsed.includes(key) && orderCards.map((card, index) => (
          <div className="schedule-timeline__row" style={rowStyle} key={card.id}>
            <button type="button" className="schedule-card-cell schedule-card-cell--lanes" onClick={() => onOpenCard(card.id)}>
              <strong>{index + 1}. {card.productName || '未填产品'}</strong>
              <span className="schedule-card-specification">{card.specification || '未填规格'} · {card.material || '未填材质'}</span>
              <small>工艺路线 · V{card.versionNo}</small>
              <span className="schedule-card-route">{card.operations.map((operation) => operation.operationName).join(' → ')}</span>
              <span className="schedule-lane-label schedule-lane-label--plan">计划</span>
              <span className="schedule-lane-label schedule-lane-label--scheduled">排产</span>
              <span className="schedule-lane-label schedule-lane-label--actual">实际</span>
            </button>
            <div className="schedule-track" style={{ width: timelineWidth }}>
              {dayCells}
              {card.operations.map((operation) => {
                const plannedPosition = rangePosition(operation.plannedStartDate, operation.plannedEndDate, days);
                const comparison = getScheduleComparison(operation);
                const isSelected = selected?.card.id === card.id && selected.operation.operationCode === operation.operationCode;
                const scheduledPosition = rangePosition(
                  operation.progress.scheduledStartDate,
                  operation.progress.scheduledEndDate,
                  days,
                );
                const runningActualEnd = operation.progress.actualEndDate || (
                  operation.progress.actualStartDate ? dayjs().format('YYYY-MM-DD') : ''
                );
                const actualPosition = rangePosition(operation.progress.actualStartDate, runningActualEnd, days);
                if (!plannedPosition && !scheduledPosition && !actualPosition) {
                  return null;
                }
                return (
                  <div className="schedule-operation-pair" key={operation.operationCode} style={{ '--operation-color': operationColor(operation.operationCode) } as CSSProperties}>
                    {plannedPosition ? <button
                      type="button"
                      className={`schedule-operation schedule-operation--plan ${isSelected ? 'is-selected' : ''}`}
                      style={{ left: plannedPosition.left, width: plannedPosition.width, '--operation-color': operationColor(operation.operationCode) } as CSSProperties}
                      title={`${operation.operationName}\n计划：${operation.plannedStartDate} 至 ${operation.plannedEndDate}`}
                      onClick={() => onSelect({ card, operation })}
                    >
                      <span>{operation.progress.reviewRequired ? '待复核 · ' : ''}{operation.operationName}</span>
                    </button> : null}
                    {scheduledPosition ? (
                      <button
                        type="button"
                        className={`schedule-operation schedule-operation--scheduled ${isSelected ? 'is-selected' : ''}`}
                        style={{ left: scheduledPosition.left, width: scheduledPosition.width } as CSSProperties}
                        title={`实际排产：${operation.progress.scheduledStartDate} 至 ${operation.progress.scheduledEndDate}`}
                        onClick={() => onSelect({ card, operation })}
                      >
                        <span>排产 · {operation.operationName}</span>
                      </button>
                    ) : null}
                    {actualPosition ? (
                      <button
                        type="button"
                        className={`schedule-operation schedule-operation--actual comparison-${comparison.tone} ${isSelected ? 'is-selected' : ''}`}
                        style={{ left: actualPosition.left, width: actualPosition.width } as CSSProperties}
                        title={`实际：${operation.progress.actualStartDate} 至 ${operation.progress.actualEndDate || '进行中'}\n${comparison.label}`}
                        onClick={() => onSelect({ card, operation })}
                      >
                        <span>实际 · {operation.operationName}</span>
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
          </Fragment>
        ))}
      </div>
    </div>
    </>
  );
}

function OperationLoadView({
  cards,
  days,
  onInspect,
}: {
  cards: ProductionScheduleCard[];
  days: string[];
  onInspect: (items: SelectedOperation[], title: string) => void;
}) {
  const operationGroups = useMemo(() => {
    const groups = new Map<string, { key: string; name: string; sortOrder: number; items: SelectedOperation[] }>();
    cards.forEach((card) => card.operations.forEach((operation) => {
      const loadStartDate = operation.progress.scheduledStartDate || operation.plannedStartDate;
      const loadEndDate = operation.progress.scheduledEndDate || operation.plannedEndDate;
      if (!loadStartDate || !loadEndDate || !rangePosition(loadStartDate, loadEndDate, days)) {
        return;
      }
      const key = `${operation.operationCode}\u0000${operation.operationName}`;
      const group = groups.get(key) ?? {
        key,
        name: operation.operationName,
        sortOrder: operation.sortOrder,
        items: [],
      };
      group.items.push({ card, operation });
      group.sortOrder = Math.min(group.sortOrder, operation.sortOrder);
      groups.set(key, group);
    }));
    return Array.from(groups.values()).sort((left, right) =>
      left.sortOrder - right.sortOrder || left.name.localeCompare(right.name, 'zh-CN'),
    );
  }, [cards, days]);

  const loads = useMemo(() => {
    const result = new Map<string, SelectedOperation[]>();
    cards.forEach((card) => card.operations.forEach((operation) => {
      const loadStartDate = operation.progress.scheduledStartDate || operation.plannedStartDate;
      const loadEndDate = operation.progress.scheduledEndDate || operation.plannedEndDate;
      if (!loadStartDate || !loadEndDate) {
        return;
      }
      const operationKey = `${operation.operationCode}\u0000${operation.operationName}`;
      days.forEach((date) => {
        if (date >= loadStartDate && date <= loadEndDate) {
          const key = `${operationKey}\u0000${date}`;
          result.set(key, [...(result.get(key) ?? []), { card, operation }]);
        }
      });
    }));
    return result;
  }, [cards, days]);

  return (
    <div className="schedule-scroll">
      <table className="schedule-load-table">
        <caption style={{ textAlign: 'left', padding: '8px 14px' }}>按工序任务统计占用，优先采用排产日期，未排产按计划估算。区间重量按相交任务整笔计入一次，不代表每日产量。</caption>
        <thead><tr><th>生产工序</th>{days.map((date) => <th key={date}><strong>{dayjs(date).format('D')}</strong><span>{dayjs(date).format('dd')}</span></th>)}</tr></thead>
        <tbody>
          {operationGroups.map((group) => (
            <tr key={group.key}>
              <th>
                <button type="button" className="schedule-load-operation" onClick={() => onInspect(group.items, `${group.name} · 当前日期范围`)}>
                  <strong>{group.name} · {group.items.length} 项任务</strong>
                  <span>已填排产 {group.items.filter(item => item.operation.progress.scheduledQuantity !== '').length}/{group.items.length} 项
                    {group.items.some(item => item.operation.progress.scheduledQuantity !== '') &&
                      ` · ${group.items.reduce((sum, item) => sum + Number(item.operation.progress.scheduledQuantity), 0).toLocaleString()} kg`}
                  </span>
                </button>
              </th>
              {days.map((date) => {
                const items = loads.get(`${group.key}\u0000${date}`) ?? [];
                const level = items.length >= 4 ? 'high' : items.length >= 2 ? 'medium' : items.length > 0 ? 'low' : '';
                return (
                  <td key={date}>
                    {items.length > 0 ? (
                      <button type="button" className={`load-cell level-${level}`} title={items.map((item) => `${item.card.planNumber} · ${item.operation.department || '未填部门'}`).join('\n')} onClick={() => onInspect(items, `${group.name} · ${dayjs(date).format('M月D日')}`)}>
                        <strong>{items.length}项</strong>
                        <span>{new Set(items.map(item => item.card.planNumber)).size}单</span>
                      </button>
                    ) : null}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TimeReviewView({
  cards,
  onSelect,
}: {
  cards: ProductionScheduleCard[];
  onSelect: (selection: SelectedOperation) => void;
}) {
  const items = useMemo(() => cards
    .flatMap((card) => card.operations.map((operation) => ({ card, operation })))
    .sort((left, right) =>
      left.operation.plannedEndDate.localeCompare(right.operation.plannedEndDate) ||
      left.card.planNumber.localeCompare(right.card.planNumber, 'zh-CN'),
    ), [cards]);

  return (
    <div className="schedule-scroll">
      <table className="schedule-review-table">
        <thead><tr><th>计划单号</th><th>工序</th><th>计划时间</th><th>实际排产时间</th><th>实际时间</th><th>计划/排产用时</th><th>实际用时</th><th>对比结论</th><th>操作</th></tr></thead>
        <tbody>
          {items.map(({ card, operation }) => {
            const comparison = getScheduleComparison(operation);
            return (
              <tr key={`${card.id}-${operation.operationCode}`}>
                <td><strong>{card.planNumber}</strong><small>{card.productName} · {card.material || '未填材质'}</small></td>
                <td><strong>{operation.operationName}</strong><small>{operation.department || '未填部门'}</small></td>
                <td>{operation.plannedStartDate}<br />至 {operation.plannedEndDate}</td>
                <td>{operation.progress.scheduledStartDate || '未排产'}<br />至 {operation.progress.scheduledEndDate || '-'}<small>排产重量：{operation.progress.scheduledQuantity !== '' ? `${operation.progress.scheduledQuantity} kg` : '未填写'}</small></td>
                <td>{operation.progress.actualStartDate || '未登记'}<br />至 {operation.progress.actualEndDate || '-'}<small>累计产出：{operation.progress.completedQuantity !== '' ? `${operation.progress.completedQuantity} kg` : '未填写'}</small></td>
                <td>{comparison.plannedDays} 天{comparison.scheduledDays !== null ? <small>排产：{comparison.scheduledDays} 天</small> : null}</td>
                <td>{comparison.actualDays === null ? '-' : `${comparison.actualDays} 天`}</td>
                <td><span className={`schedule-comparison-badge tone-${comparison.tone}`}>{comparison.label}</span>{comparison.cycleVarianceDays !== null ? <small>周期偏差：{comparison.cycleVarianceDays > 0 ? '+' : ''}{comparison.cycleVarianceDays} 天</small> : null}</td>
                <td><button type="button" className="link-button" onClick={() => onSelect({ card, operation })}>{card.canMaintain ? '登记/复核' : '查看详情'}</button></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function ProductionSchedulePage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { pushToast } = useToast();
  const defaultStart = dayjs().startOf('month').format('YYYY-MM-DD');
  const defaultEnd = dayjs().endOf('month').format('YYYY-MM-DD');
  const filters = useMemo<ProductionScheduleFilters>(() => ({
    startDate: searchParams.get('startDate') || defaultStart,
    endDate: searchParams.get('endDate') || defaultEnd,
    operationCode: searchParams.get('operationCode') || '',
    keyword: searchParams.get('keyword') || '',
  }), [searchParams, defaultStart, defaultEnd]);
  const [draftFilters, setDraftFilters] = useState<ProductionScheduleFilters>(filters);
  const [overview, setOverview] = useState<ProductionScheduleOverview | null>(null);
  const [view, setView] = useState<'timeline' | 'load' | 'review'>('timeline');
  const [selected, setSelected] = useState<SelectedOperation | null>(null);
  const [loadSelection, setLoadSelection] = useState<{ title: string; items: SelectedOperation[] } | null>(null);
  const [progressDraft, setProgressDraft] = useState<ProductionOperationProgress>(emptyProgress);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const days = useMemo(() => buildDateRange(filters.startDate ?? '', filters.endDate ?? ''), [filters.endDate, filters.startDate]);
  const pendingReviews = (overview?.cards ?? []).flatMap(card=>card.operations
    .filter(op=>op.progress.reviewRequired).map(operation=>({card,operation})));
  const comparisonSummary = useMemo(() => {
    const operations = overview?.cards.flatMap((card) => card.operations) ?? [];
    const comparisons = operations.map((operation) => ({ operation, comparison: getScheduleComparison(operation) }));
    return {
      onTime: comparisons.filter(({ operation, comparison }) => operation.progress.actualEndDate && comparison.tone === 'success').length,
      delayed: comparisons.filter(({ comparison }) => comparison.tone === 'danger').length,
      pending: comparisons.filter(({ comparison }) => comparison.tone === 'pending').length,
    };
  }, [overview]);

  const load = async (nextFilters = filters) => {
    setLoading(true);
    try {
      const response = await api.getProductionSchedule(nextFilters);
      setOverview(response);
      setSelected(null);
      setLoadSelection(null);
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '生产排程加载失败。');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setDraftFilters(filters);
    void load(filters);
    // Filters are applied explicitly by the search button.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters]);

  const selectOperation = (selection: SelectedOperation) => {
    requestAnimationFrame(()=>document.querySelector('.schedule-progress-panel')?.scrollIntoView({block:'start'}));
    setSelected(selection);
    setProgressDraft({ ...selection.operation.progress });
  };

  const inspectLoad = (items: SelectedOperation[], title: string) => {
    setLoadSelection({ title, items });
    setSelected(null);
  };

  const applyFilters = () => {
    const nextDays = buildDateRange(draftFilters.startDate ?? '', draftFilters.endDate ?? '');
    if (nextDays.length === 0) {
      setError('请选择有效的开始和结束日期。');
      return;
    }
    if (dayjs(draftFilters.endDate).diff(dayjs(draftFilters.startDate), 'day') + 1 > MAX_RANGE_DAYS) {
      setError(`单次最多查看 ${MAX_RANGE_DAYS} 天，请缩短日期范围。`);
      return;
    }
    setError('');
    const params = new URLSearchParams();
    Object.entries(draftFilters).forEach(([key, value]) => {
      if (value) params.set(key, String(value));
    });
    if (params.toString() === searchParams.toString()) {
      void load(filters);
    } else {
      setSearchParams(params, { replace: true });
    }
  };

  const saveProgress = async (draft=progressDraft) => {
    if (!selected?.card.canMaintain) {
      return;
    }
    if (selected.operation.progress.reviewRequired && !window.confirm('已核对新版工艺要求与继承的进度？保存后将解除待复核标记。')) return;
    setSaving(true);
    try {
      await api.updateProductionProgress({
        cardId: selected.card.id,
        operationCode: selected.operation.operationCode,
        expectedUpdatedAt: draft.updatedAt,
        status: draft.actualEndDate ? 'completed' : draft.actualStartDate ? 'in_progress' : 'not_started',
        scheduledQuantity: draft.scheduledQuantity,
        scheduledStartDate: draft.scheduledStartDate,
        scheduledEndDate: draft.scheduledEndDate,
        actualStartDate: draft.actualStartDate,
        actualEndDate: draft.actualEndDate,
        completedQuantity: draft.completedQuantity,
        note: draft.note,
      });
      await load(filters);
      pushToast({ tone: 'success', title: '生产进度已更新', description: `${selected.card.planNumber} · ${selected.operation.operationName}` });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '生产进度保存失败。');
    } finally {
      setSaving(false);
    }
  };
  const selectedComparison = selected ? getScheduleComparison(selected.operation, progressDraft) : null;

  return (
    <div className="page production-schedule-page">
      <header className="page__header schedule-page-header">
        <div><p className="page__eyebrow">Production Schedule</p><h2>生产排程</h2><p>对照工艺卡计划、人工排产与现场实际时间，复核各工序执行偏差。</p></div>
        <div className="schedule-legend"><span>同一工序同色</span><span>第一行：计划</span><span>第二行：排产</span><span>第三行：实际</span></div>
      </header>

      <ScheduleHistory />
      <section className="panel schedule-filter-panel">
        <label className="field"><span>开始日期</span><input type="date" value={draftFilters.startDate} onChange={(event) => setDraftFilters({ ...draftFilters, startDate: event.target.value })} /></label>
        <label className="field"><span>结束日期</span><input type="date" value={draftFilters.endDate} onChange={(event) => setDraftFilters({ ...draftFilters, endDate: event.target.value })} /></label>
        <label className="field"><span>生产工序</span><select value={draftFilters.operationCode} onChange={(event) => setDraftFilters({ ...draftFilters, operationCode: event.target.value })}><option value="">全部工序</option>{overview?.operationOptions.map((operation) => <option value={operation.code} key={operation.code}>{operation.name}</option>)}</select></label>
        <label className="field schedule-filter-keyword"><span>订单或产品</span><input value={draftFilters.keyword} placeholder="计划单号、客户、产品、材质" onChange={(event) => setDraftFilters({ ...draftFilters, keyword: event.target.value })} onKeyDown={(event) => event.key === 'Enter' && applyFilters()} /></label>
        <button type="button" className="button button--primary" onClick={applyFilters}>查询排程</button>
      </section>

      {error ? <div className="state state--error">{error}</div> : null}

      <section className="schedule-summary">
        <article className={pendingReviews.length?'is-warning':''}>
          <button className="link-button" disabled={!pendingReviews.length} onClick={()=>{
            inspectLoad(pendingReviews,'待复核工序');
            requestAnimationFrame(()=>document.getElementById('review-items')?.scrollIntoView());
          }}>待复核工序</button><strong>{pendingReviews.length}</strong><small>当前筛选范围 · 查看明细</small>
        </article>
        <article><span>已排工艺卡</span><strong>{overview?.totalCardCount ?? 0}</strong><small>当前有效批准版本</small></article>
        <article><span>计划工序</span><strong>{overview?.totalOperationCount ?? 0}</strong><small>仅统计已填写时间</small></article>
        <article><span>按期或提前</span><strong>{comparisonSummary.onTime}</strong><small>已填写实际完成时间</small></article>
        <article className={comparisonSummary.delayed > 0 ? 'is-warning' : ''}><span>延期工序</span><strong>{comparisonSummary.delayed}</strong><small>已延期完成或正在延期</small></article>
        <article className={comparisonSummary.pending > 0 ? 'is-warning' : ''}><span>待补实际数据</span><strong>{comparisonSummary.pending}</strong><small>尚不能形成复核结论</small></article>
      </section>

      <section className="panel schedule-board-panel">
        <div className="panel__header schedule-board-header">
          <div><h3>{view === 'timeline' ? '计划 / 排产 / 实际时间轴' : view === 'load' ? '工序每日负荷' : '工序时间复核'}</h3><span>{dayjs(filters.startDate).format('M月D日')} 至 {dayjs(filters.endDate).format('M月D日')}，未填写计划时间的工序不展示</span></div>
          <div className="segmented-control"><button type="button" className={view === 'timeline' ? 'is-active' : ''} onClick={() => { setView('timeline'); setLoadSelection(null); }}>时间轴</button><button type="button" className={view === 'load' ? 'is-active' : ''} onClick={() => setView('load')}>工序负荷</button><button type="button" className={view === 'review' ? 'is-active' : ''} onClick={() => { setView('review'); setLoadSelection(null); }}>时间复核</button></div>
        </div>
        {loading ? <div className="state">正在整理已批准工艺卡...</div> : overview && overview.cards.length > 0 ? (
          view === 'timeline'
            ? <TimelineView cards={overview.cards} days={days} selected={selected} onSelect={selectOperation} onOpenCard={(cardId) => navigate(`/cards/${cardId}/print`, { state: { listReturnTo: `/production-schedule?${searchParams.toString()}` } })} />
            : view === 'load'
              ? <OperationLoadView cards={overview.cards} days={days} onInspect={inspectLoad} />
              : <TimeReviewView cards={overview.cards} onSelect={selectOperation} />
        ) : <div className="state">当前日期范围没有已批准工艺卡的排程数据。</div>}
      </section>

      {loadSelection ? (
        <section className="panel schedule-load-detail">
          <div className="panel__header"><div><h3>{loadSelection.title}</h3><span>共 {loadSelection.items.length} 道在排工序，选择一项登记实际进度</span></div><button type="button" className="button button--ghost button--small" onClick={() => setLoadSelection(null)}>收起</button></div>
          <div className="schedule-load-detail__items" id="review-items">
            {loadSelection.items.map((item) => (
              <button type="button" key={`${item.card.id}-${item.operation.operationCode}`} onClick={() => selectOperation(item)}>
                <span><strong>{item.card.planNumber}</strong><em>{getScheduleComparison(item.operation).label}</em></span>
                <b>{item.operation.operationName}</b>
                <small>{item.card.productName} · {item.card.material || '未填材质'} · {item.operation.department || '未填部门'} · 排产：{item.operation.progress.scheduledQuantity !== '' ? `${item.operation.progress.scheduledQuantity}kg` : '未填写'}</small>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {selected ? (
        <section className="panel schedule-progress-panel">
          <div className="panel__header"><div><h3>排产与实际进度登记</h3><span>{selected.card.planNumber} · {selected.card.productName} · {selected.operation.operationName}</span></div><button type="button" className="button button--ghost button--small" onClick={() => navigate(`/cards/${selected.card.id}/print`, { state: { listReturnTo: `/production-schedule?${searchParams.toString()}` } })}>查看工艺卡</button></div>
          <div className="schedule-progress-context"><span>生产部门<strong>{selected.operation.department || '未填写'}</strong></span><span>计划区间<strong>{selected.operation.plannedStartDate || '-'} 至 {selected.operation.plannedEndDate || '-'}</strong></span>{selected.operation.hasDateIssue ? <em>工序交付日期早于前序工序，已按单日显示，请核对。</em> : null}</div>
          {selected.operation.progress.reviewRequired && <>
            <ReviewChanges key={selected.card.id} id={selected.card.id}/>
            {selected.card.canMaintain && <div className="toolbar">
              <button className="button button--primary" disabled={saving} onClick={()=>void saveProgress(selected.operation.progress)}>确认沿用原进度</button>
              <button className="button" disabled={saving} onClick={()=>{
                setProgressDraft({...emptyProgress(),updatedAt:selected.operation.progress.updatedAt,reviewRequired:true});
                document.querySelector<HTMLInputElement>('.schedule-entry-group input')?.focus();
              }}>重新登记</button>
              <small>重新登记仅清空输入框，保存后生效。</small>
            </div>}
          </>}
          {selectedComparison ? (
            <div className={`schedule-comparison comparison-${selectedComparison.tone}`}>
              <div><span>系统复核结论</span><strong>{selectedComparison.label}</strong></div>
              <dl><div><dt>原计划用时</dt><dd>{selectedComparison.plannedDays} 天</dd></div><div><dt>实际排产用时</dt><dd>{selectedComparison.scheduledDays === null ? '待排产' : `${selectedComparison.scheduledDays} 天`}</dd></div><div><dt>实际用时</dt><dd>{selectedComparison.actualDays === null ? '待补充' : `${selectedComparison.actualDays} 天`}</dd></div><div><dt>较{selectedComparison.baselineLabel}周期偏差</dt><dd>{selectedComparison.cycleVarianceDays === null ? '-' : `${selectedComparison.cycleVarianceDays > 0 ? '+' : ''}${selectedComparison.cycleVarianceDays} 天`}</dd></div></dl>
            </div>
          ) : null}
          {!selected.card.canMaintain ? <div className="schedule-entry-groups schedule-entry-groups--readonly">
            <section className="schedule-entry-group"><h4>实际排产</h4><p>{progressDraft.scheduledStartDate || '未排产'} 至 {progressDraft.scheduledEndDate || '-'}</p><strong>排产重量：{progressDraft.scheduledQuantity !== '' ? `${progressDraft.scheduledQuantity} kg` : '未填写'}</strong></section>
            <section className="schedule-entry-group"><h4>实际生产</h4><p>{progressDraft.actualStartDate || '未登记'} 至 {progressDraft.actualEndDate || '-'}</p><strong>累计产出：{progressDraft.completedQuantity !== '' ? `${progressDraft.completedQuantity} kg` : '未填写'}</strong></section>
            <p className="schedule-readonly-note">说明：{progressDraft.note || '无'}。管理员或具有编制角色的账号负责维护。</p>
          </div> : <>
          <div className="schedule-entry-groups">
<section className="schedule-entry-group"><h4>实际排产</h4><p>填写本工序安排的时间和重量</p><div className="schedule-entry-fields">
<label className="field"><span>实际排产开始日期</span><input type="date" value={progressDraft.scheduledStartDate} onChange={(event) => setProgressDraft({ ...progressDraft, scheduledStartDate: event.target.value })} /></label>
<label className="field"><span>实际排产结束日期</span><input type="date" value={progressDraft.scheduledEndDate} onChange={(event) => setProgressDraft({ ...progressDraft, scheduledEndDate: event.target.value })} /></label>
<label className="field"><span>实际排产重量（kg）</span><input type="number" min="0" step="any" value={progressDraft.scheduledQuantity} onChange={(event) => setProgressDraft({ ...progressDraft, scheduledQuantity: event.target.value })} /></label></div></section>
<section className="schedule-entry-group"><h4>实际生产</h4><p>填写现场实际发生的时间和累计产出重量</p><div className="schedule-entry-fields">
<label className="field"><span>实际生产开始日期</span><input type="date" value={progressDraft.actualStartDate} onChange={(event) => setProgressDraft({ ...progressDraft, actualStartDate: event.target.value })} /></label>
<label className="field"><span>实际生产结束日期</span><input type="date" value={progressDraft.actualEndDate} onChange={(event) => setProgressDraft({ ...progressDraft, actualEndDate: event.target.value })} /></label>
<label className="field"><span>实际生产重量（kg）</span><input type="number" min="0" step="any" value={progressDraft.completedQuantity} onChange={(event) => setProgressDraft({ ...progressDraft, completedQuantity: event.target.value })} /></label></div></section>
          </div>
          <label className="field"><span>补充说明</span><textarea value={progressDraft.note} placeholder="调整排产原因、累计产出重量说明等" onChange={(event) => setProgressDraft({ ...progressDraft, note: event.target.value })} /></label>
          <div className="toolbar toolbar--end"><button type="button" className="button button--primary" disabled={saving} onClick={() => void saveProgress()}>{saving ? '保存中...' : '保存排产与实际记录'}</button></div>
          </>}
          {selected.operation.progress.updatedAt ? <p className="schedule-progress-updated">上次更新：{selected.operation.progress.updatedByName || '-'} · {new Date(selected.operation.progress.updatedAt).toLocaleString('zh-CN')}</p> : null}
        </section>
      ) : null}
    </div>
  );
}
