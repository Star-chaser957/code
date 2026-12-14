import { CARD_STATUS_LABELS, FIXED_REMARK } from '../../shared/types';
import type { OperationDefinition, ProcessCardPayload } from '../../shared/types';
import { buildPrintCells, formatPrintValueWithUnit } from '../lib/print';

type PrintTemplateProps = {
  card: ProcessCardPayload;
  definitions: OperationDefinition[];
  logoSrc?: string;
};

export function PrintTemplate({
  card,
  definitions,
  logoSrc = '/logo.png',
}: PrintTemplateProps) {
  const definitionMap = new Map(definitions.map((definition) => [definition.code, definition]));
  const showPrice = card.operations.some((operation) => operation.taxInclusivePrice !== undefined);
  const enabledOperations = [...card.operations]
    .filter((operation) => operation.enabled)
    .sort((left, right) => left.sortOrder - right.sortOrder);

  return (
    <div className="print-page">
      {card.status==='approved' && card.effectiveVersion?.id===card.id &&
        <div className="v11-watermark v11-unchecked">未核验 · 请使用页面打印按钮</div>}
      {(card.status !== 'approved' || (card.effectiveVersion !== undefined && card.effectiveVersion?.id !== card.id)) &&
        <div className="v11-watermark">{card.status === 'voided' ? '已作废' : card.status === 'superseded' || card.status === 'approved' ? '历史版本' : '未批准'} · 禁止用于生产</div>}
      <header className="print-header">
        <div className="print-brand">
          <img src={logoSrc} alt="Steel Process Card" />
          <span>XH/D-03068</span>
        </div>
        <div className="print-title">
          <h1>生产工艺卡</h1>
          <span>V{card.versionNo} · {CARD_STATUS_LABELS[card.status]}</span>
        </div>
        <div className="print-header__spacer" aria-hidden="true" />
      </header>

      <table className="print-meta">
        <colgroup>
          <col className="meta-col-label" />
          <col className="meta-col-value" />
          <col className="meta-col-label meta-col-label--wide" />
          <col className="meta-col-value" />
          <col className="meta-col-label meta-col-label--compact" />
          <col className="meta-col-value" />
        </colgroup>
        <tbody>
          <tr>
            <th>计划单号</th>
            <td>{card.planNumber}</td>
            <th>客户代码</th>
            <td>{card.customerCode}</td>
            <th>接单日期</th>
            <td>{card.orderDate}</td>
          </tr>
          <tr>
            <th>产品名称</th>
            <td>{card.productName}</td>
            <th>规格</th>
            <td>{card.specification.trim() ? formatPrintValueWithUnit(card.specification.trim(), 'mm') : ''}</td>
            <th>交付日期</th>
            <td>{card.deliveryDate}</td>
          </tr>
          <tr>
            <th>材质</th>
            <td>{card.material}</td>
            <th>长度</th>
            <td>{card.lengthTolerance.trim() ? formatPrintValueWithUnit(card.lengthTolerance.trim(), 'mm') : ''}</td>
            <th>数量</th>
            <td>{card.quantity.trim() ? formatPrintValueWithUnit(card.quantity.trim(), 'kg') : ''}</td>
          </tr>
          <tr>
            <th>交货状态</th>
            <td colSpan={5}>{card.deliveryStatus}</td>
          </tr>
          <tr>
            <th>执行标准</th>
            <td colSpan={5}>{card.standard}</td>
          </tr>
          <tr>
            <th>技术要求</th>
            <td colSpan={5}>{card.technicalRequirements}</td>
          </tr>
          {card.versionNo > 1 ? (
            <tr className="print-revision-row">
              <th>修订记录</th>
              <td colSpan={5}>
                V{card.versionNo}；原因：{card.revisionReason || '-'}；生效范围：{card.revisionEffectiveScope || '-'}
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>

      <table className="print-process">
        <thead>
          <tr>
            <th className="col-process-name">工序</th>
            <th className="col-department">生产部门</th>
            <th className={showPrice ? 'col-price' : 'col-special'}>{showPrice ? '含税单价' : '特殊特性'}</th>
            <th className="col-method">工艺/制造</th>
            <th className="col-quality">产品要求</th>
            <th className="col-delivery">交付时间</th>
            <th className="col-other">其他要求</th>
          </tr>
        </thead>
        <tbody>
          {enabledOperations.map((operation) => {
            const definition = definitionMap.get(operation.operationCode);

            if (!definition) {
              return null;
            }

            const cells = buildPrintCells(definition, operation);

            return (
              <tr key={definition.code}>
                <td>
                  <strong>{cells.checkedName}</strong>
                </td>
                <td>{operation.department}</td>
                <td>{showPrice ? (operation.taxInclusivePrice?.trim() ? <>{operation.taxInclusivePrice}<br />{operation.priceUnit === 'ton' ? '元/吨' : '元/kg'}</> : '—') : operation.specialCharacteristic}</td>
                <td>
                  {cells.processLines.map((line, lineIndex) => (
                    <div key={`${lineIndex}-${line}`}>{line}</div>
                  ))}
                </td>
                <td>
                  {cells.qualityLines.map((line, lineIndex) => (
                    <div key={`${lineIndex}-${line}`}>{line}</div>
                  ))}
                </td>
                <td>{operation.deliveryTime}</td>
                <td>{operation.otherRequirements}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <table className="print-footer">
        <colgroup>
          <col className="footer-col-label" />
          <col className="footer-col-value" />
          <col className="footer-col-label" />
          <col className="footer-col-value" />
          <col className="footer-col-label" />
          <col className="footer-col-value" />
        </colgroup>
        <tbody>
          <tr>
            <th>编制/日期</th>
            <td>
              {card.preparedBy} {card.preparedDate}
            </td>
            <th>确认/日期</th>
            <td>
              {card.confirmedBy} {card.confirmedDate}
            </td>
            <th>审核/日期</th>
            <td>
              {card.reviewedBy} {card.reviewedDate}
            </td>
          </tr>
          <tr>
            <th>批准/日期</th>
            <td>
              {card.approvedBy} {card.approvedDate}
            </td>
            <th>备注</th>
            <td colSpan={4}>{showPrice ? '' : FIXED_REMARK}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}
