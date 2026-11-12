import { useMemo, useState } from 'react';
import { createEmptyDetail } from '../../shared/process-catalog';
import type {
  CardOperation,
  DepartmentOption,
  HeatTreatmentRecipe,
  OperationDefinition,
  OperationDetail,
  OperationFieldDefinition,
} from '../../shared/types';

type OperationEditorProps = {
  definition: OperationDefinition;
  operation: CardOperation;
  departmentOptions: DepartmentOption[];
  heatTreatmentRecipes?: HeatTreatmentRecipe[];
  cardMaterial?: string;
  readOnly?: boolean;
  onToggleEnabled: () => void;
  onChange: (updater: (current: CardOperation) => CardOperation) => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  disableMoveUp: boolean;
  disableMoveDown: boolean;
};


function getRecipeMaterialLabel(recipe: HeatTreatmentRecipe) {
  return recipe.materialGrade || recipe.materialCode || recipe.materialAlias || '未命名材料';
}

function getRecipeMaterialAliases(recipe: HeatTreatmentRecipe) {
  return Array.from(new Set(
    [recipe.materialCode, recipe.materialGrade, recipe.materialAlias]
      .map((value) => value.trim())
      .filter(Boolean),
  ));
}

function matchesRecipeMaterial(recipe: HeatTreatmentRecipe, keyword: string) {
  const terms = keyword.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const searchableText = getRecipeMaterialAliases(recipe).join(' ').toLowerCase();
  return terms.every((term) => searchableText.includes(term));
}

function findTemperature(processText: string) {
  const matches = Array.from(
    processText.matchAll(/(\d+(?:\.\d+)?(?:\s*(?:[~～-]|±)\s*\d+(?:\.\d+)?)?)(?=\s*(?:℃|°C))/gi),
    (match) => match[1]?.replace(/\s+/g, '') ?? '',
  ).filter(Boolean);
  return matches.length === 1 ? matches[0] ?? '' : '';
}

function findDuration(processText: string) {
  if (/\d+(?:\.\d+)?\s*h\s*\d+(?:\.\d+)?\s*min/i.test(processText)) {
    return '';
  }
  const matches = Array.from(
    processText.matchAll(/((?:至少|最短|不小于)?\s*(?:\d+(?:\.\d+)?|[½¼¾])(?:\s*[~～-]\s*(?:\d+(?:\.\d+)?|[½¼¾]))?)(?=\s*(?:h|小时))/gi),
    (match) => match[1]?.trim() ?? '',
  ).filter(Boolean);
  return matches.length === 1 ? matches[0] ?? '' : '';
}

function findCoolingMethod(processText: string) {
  const methods = Array.from(new Set(
    Array.from(processText.matchAll(/流动水冷却|炉冷|水冷|水淬|油冷|油淬|液体淬火|空冷|快冷/g), (match) => match[0]),
  ));
  return methods.join('→');
}

function HeatTreatmentRecipePicker({
  recipes,
  cardMaterial,
  disabled,
  hasExistingDetails,
  onApply,
}: {
  recipes: HeatTreatmentRecipe[];
  cardMaterial: string;
  disabled: boolean;
  hasExistingDetails: boolean;
  onApply: (recipe: HeatTreatmentRecipe) => void;
}) {
  const [materialOverride, setMaterialOverride] = useState('');
  const [standardKey, setStandardKey] = useState('');
  const [recipeId, setRecipeId] = useState('');
  const [appliedMessage, setAppliedMessage] = useState('');
  const material = materialOverride || cardMaterial.trim();

  const materialOptions = useMemo(() => Array.from(new Set(
    recipes.flatMap((recipe) => [recipe.materialGrade, recipe.materialCode, recipe.materialAlias]).filter(Boolean),
  )).sort((left, right) => left.localeCompare(right, 'zh-CN')), [recipes]);

  const matchedByMaterial = useMemo(() => {
    if (!material.trim()) {
      return recipes;
    }
    return recipes.filter((recipe) => matchesRecipeMaterial(recipe, material));
  }, [material, recipes]);

  const standardOptions = useMemo(() => Array.from(new Map(
    matchedByMaterial.map((recipe) => [
      `${recipe.standardNo}|${recipe.standardVersion}`,
      { key: `${recipe.standardNo}|${recipe.standardVersion}`, label: `${recipe.standardNo} ${recipe.standardVersion}`.trim() || '企业/经验工艺（无标准号）' },
    ])).values()), [matchedByMaterial]);

  const effectiveStandardKey = standardOptions.some((item) => item.key === standardKey)
    ? standardKey
    : standardOptions[0]?.key ?? '';

  const candidates = useMemo(() => matchedByMaterial.filter(
    (recipe) => `${recipe.standardNo}|${recipe.standardVersion}` === effectiveStandardKey,
  ), [effectiveStandardKey, matchedByMaterial]);

  const effectiveRecipeId = candidates.some((item) => item.id === recipeId)
    ? recipeId
    : candidates[0]?.id ?? '';
  const selected = candidates.find((recipe) => recipe.id === effectiveRecipeId) ?? null;
  const handleApply = () => {
    if (!selected) {
      return;
    }
    if (hasExistingDetails && !window.confirm('带入标准工艺会替换当前热处理明细，确认继续吗？')) {
      return;
    }
    onApply(selected);
    setAppliedMessage(`已带入 ${selected.standardNo} ${selected.standardVersion} 的 ${selected.steps.length} 条处理明细。`);
  };

  return (
    <section className="heat-treatment-picker">
      <div className="heat-treatment-picker__header">
        <div>
          <strong>引用热处理标准工艺</strong>
          <span>先选择材料和标准，确认方案后再带入，带入内容仍可修改。</span>
        </div>
        <span className="heat-treatment-picker__count">标准库 {recipes.length} 条</span>
      </div>
      {recipes.length === 0 ? (
        <div className="operation-card__placeholder">标准工艺库暂无数据，请管理员先在“热处理标准工艺”中导入 Excel。</div>
      ) : (
        <>
          <div className="heat-treatment-picker__filters">
            <label className="field">
              <span>材料</span>
              <input list="heat-treatment-material-options" value={material} disabled={disabled} placeholder="默认取主信息材质，可搜索牌号或代码" onChange={(event) => { setMaterialOverride(event.target.value); setAppliedMessage(''); }} />
              <datalist id="heat-treatment-material-options">
                {materialOptions.map((option) => <option value={option} key={option} />)}
              </datalist>
            </label>
            <label className="field">
              <span>标准号/版本</span>
              <select value={effectiveStandardKey} disabled={disabled || standardOptions.length === 0} onChange={(event) => { setStandardKey(event.target.value); setRecipeId(''); setAppliedMessage(''); }}>
                {standardOptions.length === 0 ? <option value="">没有匹配标准</option> : null}
                {standardOptions.map((option) => <option value={option.key} key={option.key}>{option.label}</option>)}
              </select>
            </label>
            <label className="field">
              <span>组别/具体方案</span>
              <select value={effectiveRecipeId} disabled={disabled || candidates.length === 0} onChange={(event) => { setRecipeId(event.target.value); setAppliedMessage(''); }}>
                {candidates.length === 0 ? <option value="">没有匹配方案</option> : null}
                {candidates.map((recipe) => (
                  <option value={recipe.id} key={recipe.id}>
                    {[recipe.library.name, recipe.library.sourceType !== 'reference' ? `V${recipe.library.revision}` : '', recipe.groupName, recipe.applicability.slice(0, 36), recipe.steps.map((step) => step.stepType).join('+')].filter(Boolean).join(' · ')}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {selected ? (
            <div className="heat-treatment-recipe-preview">
              <div className="heat-treatment-recipe-preview__title">
                <strong>{getRecipeMaterialAliases(selected).join(' / ') || getRecipeMaterialLabel(selected)}</strong>
                <span>{selected.standardNo} {selected.standardVersion}{selected.groupName ? ` · ${selected.groupName}` : ''}</span>
              </div>
              <div className="heat-treatment-recipe-preview__steps">
                {selected.steps.map((step) => <p key={`${step.stepType}-${step.processText}`}><b>{step.stepType}</b><span>{step.processText}</span></p>)}
              </div>
              <p className="heat-treatment-recipe-preview__note">来源：{{ reference: '标准/书本资料', enterprise: '企业工艺', experience: '生产经验' }[selected.library.sourceType]}{selected.library.sourceType !== 'reference' ? ` · V${selected.library.revision}` : ''} · {selected.library.sourceReference}</p>
              {selected.library.equipment ? <p className="heat-treatment-recipe-preview__note">设备/装炉条件：{selected.library.equipment}</p> : null}
              {selected.applicability ? <p className="heat-treatment-recipe-preview__note">适用说明：{selected.applicability}</p> : null}
              {selected.performanceSummary ? <p className="heat-treatment-recipe-preview__note">性能参考：{selected.performanceSummary}</p> : null}
              {selected.note ? <p className="heat-treatment-recipe-preview__note">标准备注：{selected.note}</p> : null}
              <div className="heat-treatment-recipe-preview__actions">
                <span>{appliedMessage}</span>
                <button type="button" className="button button--primary" disabled={disabled} onClick={handleApply}>带入所选标准工艺</button>
              </div>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

function isCustomOperationCode(code: string) {
  return code.startsWith('custom-operation');
}

function getVisibleFields(definition: OperationDefinition, detail: OperationDetail) {
  return definition.fieldConfig.filter((field) => {
    if (!HEAT_TREATMENT_LIBRARY_ENABLED && field.key === 'standardProcessText' && !detail.params.standardProcessText) return false;
    if (field.showForDetailTypes && !field.showForDetailTypes.includes(detail.detailType)) {
      return false;
    }

    if (field.hideForDetailTypes?.includes(detail.detailType)) {
      return false;
    }

    return true;
  });
}

function renderFieldInput(
  field: OperationFieldDefinition,
  detail: OperationDetail,
  disabled: boolean,
  onChange: (detail: OperationDetail) => void,
  inputIdPrefix: string,
) {
  const value = detail.params[field.key] ?? '';
  const placeholder = field.placeholder ?? `请输入${field.label}`;

  const updateValue = (nextValue: string) =>
    onChange({
      ...detail,
      params: {
        ...detail.params,
        [field.key]: nextValue,
      },
    });

  if (field.inputType === 'select') {
    return (
      <select value={value} disabled={disabled} onChange={(event) => updateValue(event.target.value)}>
        <option value="">请选择</option>
        {(field.options ?? []).map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    );
  }

  if (field.inputType === 'combo') {
    const listId = `${inputIdPrefix}-options`;

    return (
      <>
        <input
          list={listId}
          value={value}
          disabled={disabled}
          placeholder={placeholder}
          onChange={(event) => updateValue(event.target.value)}
        />
        <datalist id={listId}>
          {(field.options ?? []).map((option) => (
            <option key={option} value={option} />
          ))}
        </datalist>
      </>
    );
  }

  if (field.inputType === 'textarea') {
    return (
      <textarea
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        onChange={(event) => updateValue(event.target.value)}
      />
    );
  }

  return (
    <input
      value={value}
      disabled={disabled}
      placeholder={placeholder}
      onChange={(event) => updateValue(event.target.value)}
    />
  );
}

function DetailFields({
  definition,
  detail,
  disabled,
  onChange,
}: {
  definition: OperationDefinition;
  detail: OperationDetail;
  disabled: boolean;
  onChange: (detail: OperationDetail) => void;
}) {
  const visibleFields = getVisibleFields(definition, detail);

  if (isCustomOperationCode(definition.code)) {
    const productRequirementField = visibleFields.find((field) => field.key === 'productRequirement');

    if (!productRequirementField) {
      return null;
    }

    return (
      <label className="field field--full">
        <span>{productRequirementField.label}</span>
        <textarea
          className="textarea--large"
          value={detail.params[productRequirementField.key] ?? ''}
          disabled={disabled}
          placeholder={productRequirementField.placeholder ?? `请输入${productRequirementField.label}`}
          onChange={(event) =>
            onChange({
              ...detail,
              params: {
                ...detail.params,
                [productRequirementField.key]: event.target.value,
              },
            })
          }
        />
      </label>
    );
  }

  return (
    <div className="detail-grid">
      {visibleFields.map((field) => (
        <label className="field" key={`${detail.detailSeq}-${field.key}`}>
          <span>{field.label}</span>
          {renderFieldInput(field, detail, disabled, onChange, `${definition.code}-${detail.detailSeq}-${field.key}`)}
        </label>
      ))}
    </div>
  );
}

function toggleSteelmakingOption(current: CardOperation, definition: OperationDefinition, optionCode: string) {
  const primaryCodes = definition.optionCatalog.slice(0, 3).map((item) => item.optionCode);
  const slagCode = definition.optionCatalog[3]?.optionCode;
  const next = new Set(current.selectedOptionCodes);

  if (primaryCodes.includes(optionCode)) {
    const hadSelectedPrimary = next.has(optionCode);
    const hadSlag = slagCode ? next.has(slagCode) : false;
    primaryCodes.forEach((code) => next.delete(code));

    if (!hadSelectedPrimary) {
      next.add(optionCode);
    }

    if (hadSlag && slagCode) {
      next.add(slagCode);
    }

    return Array.from(next);
  }

  if (slagCode && optionCode === slagCode) {
    if (next.has(optionCode)) {
      next.delete(optionCode);
      return Array.from(next);
    }

    next.add(optionCode);
    if (!primaryCodes.some((code) => next.has(code))) {
      next.add(primaryCodes[0]);
    }
  }

  return Array.from(next);
}

export function OperationEditor({
  definition,
  operation,
  departmentOptions,
  heatTreatmentRecipes = [],
  cardMaterial = '',
  readOnly = false,
  onToggleEnabled,
  onChange,
  onMoveUp,
  onMoveDown,
  disableMoveUp,
  disableMoveDown,
}: OperationEditorProps) {
  const selectedOptionCodes = new Set(operation.selectedOptionCodes);
  const departmentListId = `department-options-${definition.code}`;
  const isHeatTreatment = definition.code === 'heat-treatment';
  const isCustomOperation = isCustomOperationCode(definition.code);
  const customProcessManufacturing = operation.details[0]?.params.processManufacturing ?? '';
  const applyHeatTreatmentRecipe = (recipe: HeatTreatmentRecipe) =>
    onChange((current) => ({
      ...current,
      details: recipe.steps.map((step, index) => {
        const detail = createEmptyDetail(definition, index + 1, step.stepType);
        return {
          ...detail,
          params: {
            ...detail.params,
            holdingTemperature: findTemperature(step.processText),
            holdingDuration: findDuration(step.processText),
            coolingMethod: findCoolingMethod(step.processText),
            standardProcessText: step.processText,
            standardRecipeId: recipe.id,
            standardRecipeRevision: String(recipe.library.revision),
            standardRecipeName: recipe.library.name,
            standardNo: recipe.standardNo,
            standardVersion: recipe.standardVersion,
            standardMaterial: getRecipeMaterialLabel(recipe),
            standardGroup: recipe.groupName,
            standardSourceRow: String(recipe.sourceRow),
          },
        };
      }),
    }));
  const updateFirstDetailParam = (key: string, value: string) =>
    onChange((current) => {
      const details = current.details.length > 0 ? current.details : [createEmptyDetail(definition)];

      return {
        ...current,
        details: details.map((detail, index) =>
          index === 0
            ? {
                ...detail,
                params: {
                  ...detail.params,
                  [key]: value,
                },
              }
            : detail,
        ),
      };
    });

  return (
    <section className="operation-card is-enabled" id={`operation-${definition.code}`}>
      <header className="operation-card__header">
        <div>
          <p className="operation-card__code">{definition.code}</p>
          <h3>{isCustomOperation ? operation.customName.trim() || definition.name : definition.name}</h3>
        </div>

        <div className="operation-card__actions">
          <button type="button" className="button button--ghost" onClick={onMoveUp} disabled={readOnly || disableMoveUp}>
            上移
          </button>
          <button type="button" className="button button--ghost" onClick={onMoveDown} disabled={readOnly || disableMoveDown}>
            下移
          </button>
          <button type="button" className="button" onClick={onToggleEnabled} disabled={readOnly}>
            已启用
          </button>
        </div>
      </header>

      <div className="panel-grid">
        {isCustomOperation ? (
          <label className="field">
            <span>工序名称</span>
            <input
              value={operation.customName}
              disabled={readOnly}
              placeholder="请输入工序名称"
              onChange={(event) => onChange((current) => ({ ...current, customName: event.target.value }))}
            />
          </label>
        ) : null}

        <label className="field">
          <span>生产部门</span>
          <input
            list={departmentListId}
            value={operation.department}
            disabled={readOnly}
            placeholder="可选择，也可手动输入"
            onChange={(event) => onChange((current) => ({ ...current, department: event.target.value }))}
          />
          <datalist id={departmentListId}>
            {departmentOptions.map((option) => (
              <option key={option.id} value={option.label} />
            ))}
          </datalist>
        </label>

        <label className="field">
          <span>含税单价（选填）</span>
          <input type="number" min="0" step="any" value={operation.taxInclusivePrice ?? ''} disabled={readOnly} placeholder="不计价可留空"
            onChange={(event) => onChange((current) => ({ ...current, taxInclusivePrice: event.target.value }))} />
        </label>
        <label className="field">
          <span>计价单位</span>
          <select
            value={operation.priceUnit || 'kg'}
            disabled={readOnly}
            onChange={(event) =>
              onChange((current) => ({ ...current, priceUnit: event.target.value as 'kg' | 'ton' }))
            }
          >
            <option value="kg">元/kg</option>
            <option value="ton">元/吨</option>
          </select>
          <small>切换单位不换算金额，请核对单价。</small>
        </label>

        <label className="field">
          <span>交付时间</span>
          <input
            type="date"
            value={operation.deliveryTime}
            disabled={readOnly}
            onChange={(event) => onChange((current) => ({ ...current, deliveryTime: event.target.value }))}
          />
        </label>

        {isCustomOperation ? (
          <label className="field field--full">
            <span>工艺/制造</span>
            <textarea
              className="textarea--large"
              value={customProcessManufacturing}
              disabled={readOnly}
              placeholder="请输入工艺/制造"
              onChange={(event) => updateFirstDetailParam('processManufacturing', event.target.value)}
            />
          </label>
        ) : null}
      </div>

      {isHeatTreatment && HEAT_TREATMENT_LIBRARY_ENABLED ? (
        <HeatTreatmentRecipePicker
          recipes={heatTreatmentRecipes}
          cardMaterial={cardMaterial}
          disabled={readOnly}
          hasExistingDetails={operation.details.length > 0}
          onApply={applyHeatTreatmentRecipe}
        />
      ) : null}

      {definition.optionCatalog.length > 0 ? (
        <div className="option-group">
          <p>{isHeatTreatment ? '处理类型' : '工艺/制造方式'}</p>

          {isHeatTreatment ? (
            <div className="chip-grid chip-grid--toolbar">
              {definition.optionCatalog.map((option) => {
                const checked = operation.details.some((detail) => detail.detailType === option.label);

                return (
                  <button
                    type="button"
                    key={option.optionCode}
                    disabled={readOnly}
                    className={`chip-button ${checked ? 'is-active' : ''}`}
                    onClick={() =>
                      onChange((current) => {
                        const exists = current.details.some((detail) => detail.detailType === option.label);
                        const nextDetails = exists
                          ? current.details.filter((detail) => detail.detailType !== option.label)
                          : [
                              ...current.details,
                              createEmptyDetail(definition, current.details.length + 1, option.label),
                            ];

                        const orderedDetails = definition.optionCatalog
                          .map((catalogOption) =>
                            nextDetails.find((detail) => detail.detailType === catalogOption.label),
                          )
                          .filter((detail): detail is OperationDetail => Boolean(detail))
                          .map((detail, index) => ({ ...detail, detailSeq: index + 1 }));

                        return {
                          ...current,
                          details: orderedDetails,
                        };
                      })
                    }
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="chip-grid">
              {definition.optionCatalog.map((option) => {
                const checked = selectedOptionCodes.has(option.optionCode);

                return (
                  <label className={`chip ${checked ? 'is-active' : ''}`} key={option.optionCode}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={readOnly}
                      onChange={() =>
                        onChange((current) => {
                          if (definition.code === 'steelmaking') {
                            return {
                              ...current,
                              selectedOptionCodes: toggleSteelmakingOption(current, definition, option.optionCode),
                            };
                          }

                          const next = new Set(current.selectedOptionCodes);

                          if (definition.detailMode === 'single') {
                            next.clear();
                          }

                          if (next.has(option.optionCode)) {
                            next.delete(option.optionCode);
                          } else {
                            next.add(option.optionCode);
                          }

                          return {
                            ...current,
                            selectedOptionCodes: Array.from(next),
                          };
                        })
                      }
                    />
                    <span>{option.label}</span>
                  </label>
                );
              })}
            </div>
          )}

          {definition.code === 'steelmaking' ? (
            <div className="operation-card__placeholder">
              选择“电渣”时，会自动保留前三项中的一项；产品要求只填写一套。
            </div>
          ) : null}
        </div>
      ) : null}

      {definition.detailMode === 'checklist' ? (
        <div className="operation-card__placeholder">该工序使用多选项目结构化保存，打印时按勾选项目展示。</div>
      ) : null}

      {definition.detailMode !== 'checklist' ? (
        <div className="detail-section">
          <div className="detail-section__header">
            <h4>{definition.detailLabel}</h4>
          </div>

          <div className="detail-stack">
            {operation.details.length === 0 ? (
              <div className="operation-card__placeholder">
                {isHeatTreatment ? '请先选择处理类型，再填写对应明细。' : '请填写该工序的产品要求。'}
              </div>
            ) : null}

            {operation.details.map((detail, index) => (
              <div className="detail-card" key={`${definition.code}-${detail.detailSeq}-${index}`}>
                {definition.detailMode === 'multiple' ? (
                  <div className="detail-card__toolbar">
                    <strong>{detail.detailType || `明细 ${index + 1}`}</strong>
                  </div>
                ) : null}

                <DetailFields
                  definition={definition}
                  detail={detail}
                  disabled={readOnly}
                  onChange={(nextDetail) =>
                    onChange((current) => ({
                      ...current,
                      details: current.details.map((item, itemIndex) =>
                        itemIndex === index ? nextDetail : item,
                      ),
                    }))
                  }
                />
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <label className="field field--full">
        <span>其他要求</span>
        <textarea
          className="textarea--large"
          value={operation.otherRequirements}
          disabled={readOnly}
          onChange={(event) => onChange((current) => ({ ...current, otherRequirements: event.target.value }))}
        />
      </label>
    </section>
  );
}
import { HEAT_TREATMENT_LIBRARY_ENABLED } from '../../shared/features';
