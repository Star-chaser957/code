import type {
  CardOperation,
  OperationDefinition,
  OperationDetail,
  OperationFieldDefinition,
} from '../../shared/types';

const filledMark = '■';
const emptyMark = '□';

export function formatPrintValueWithUnit(value: string, unit?: string) {
  if (!unit) {
    return value;
  }
  const suffixPatterns: Record<string, RegExp> = {
    mm: /(?:\(mm\)|（mm）|mm|毫米)\s*$/i,
    kg: /(?:\(kg\)|（kg）|kg|千克|公斤)\s*$/i,
    支: /(?:\(支\)|（支）|支)\s*$/,
    '℃': /(?:\(℃\)|（℃）|℃|°c)\s*$/i,
    h: /(?:\(h\)|（h）|h|小时)\s*$/i,
    'μm': /(?:\(μm\)|（μm）|μm|um)\s*$/i,
    'mm/m': /(?:\(mm\/m\)|（mm\/m）|mm\/m)\s*$/i,
  };
  const normalized = value.replace(suffixPatterns[unit] ?? new RegExp(`\\(${unit}\\)$`), '').trim();
  return `${normalized}(${unit})`;
}

function isFieldVisible(field: OperationFieldDefinition, detail: OperationDetail) {
  if (field.showForDetailTypes && !field.showForDetailTypes.includes(detail.detailType)) {
    return false;
  }

  if (field.hideForDetailTypes?.includes(detail.detailType)) {
    return false;
  }

  return true;
}

const compactFieldText = (
  fields: OperationFieldDefinition[],
  params: Record<string, string>,
  detailType = '',
) =>
  fields
    .filter((field) => isFieldVisible(field, { detailSeq: 0, detailType, params }))
    .filter((field) => !(field.key === 'performance' && params.standardRecipeId))
    .map((field) => {
      const value = params[field.key]?.trim();
      return value ? `${field.printLabel ?? field.label}：${formatPrintValueWithUnit(value, field.unit)}` : '';
    })
    .filter(Boolean);

export const getSelectedOptionLabels = (definition: OperationDefinition, operation: CardOperation) =>
  definition.optionCatalog
    .filter((option) => operation.selectedOptionCodes.includes(option.optionCode))
    .map((option) => option.label);

function isCustomOperationCode(code: string) {
  return code.startsWith('custom-operation');
}

export const buildPrintCells = (definition: OperationDefinition, operation: CardOperation) => {
  if (isCustomOperationCode(definition.code)) {
    const customProcessLines = operation.details
      .map((detail) => detail.params.processManufacturing?.trim())
      .filter((value): value is string => Boolean(value));
    const customQualityLines = operation.details
      .map((detail) => detail.params.productRequirement?.trim())
      .filter((value): value is string => Boolean(value));

    return {
      checkedName: `${filledMark}${operation.customName.trim() || definition.name}`,
      processLines: customProcessLines.length > 0 ? customProcessLines : ['/'],
      qualityLines: customQualityLines,
    };
  }

  if (definition.detailMode === 'multiple') {
    const chosenTypes = operation.details.map((detail) => detail.detailType);

    return {
      checkedName: `${filledMark}${definition.name}`,
      processLines: definition.optionCatalog.map(
        (option) => `${chosenTypes.includes(option.label) ? filledMark : emptyMark}${option.label}`,
      ),
      qualityLines: operation.details.flatMap((detail) => {
        const lines = compactFieldText(definition.fieldConfig, detail.params, detail.detailType);
        return lines.length > 0
          ? [`${detail.detailType}：`, ...lines.map((line) => `  ${line}`)]
          : [detail.detailType];
      }),
    };
  }

  if (definition.detailMode === 'checklist') {
    return {
      checkedName: `${filledMark}${definition.name}`,
      processLines: definition.optionCatalog.map(
        (option) =>
          `${operation.selectedOptionCodes.includes(option.optionCode) ? filledMark : emptyMark}${option.label}`,
      ),
      qualityLines: [],
    };
  }

  if (definition.detailMode === 'multiSelect') {
    return {
      checkedName: `${filledMark}${definition.name}`,
      processLines: definition.optionCatalog.map(
        (option) =>
          `${operation.selectedOptionCodes.includes(option.optionCode) ? filledMark : emptyMark}${option.label}`,
      ),
      qualityLines: operation.details.flatMap((detail) =>
        compactFieldText(definition.fieldConfig, detail.params, detail.detailType),
      ),
    };
  }

  const selected = getSelectedOptionLabels(definition, operation);

  return {
    checkedName: `${filledMark}${definition.name}`,
    processLines:
      definition.optionCatalog.length > 0
        ? definition.optionCatalog.map(
            (option) => `${selected.includes(option.label) ? filledMark : emptyMark}${option.label}`,
          )
        : ['/'],
    qualityLines: operation.details.flatMap((detail) =>
      compactFieldText(definition.fieldConfig, detail.params, detail.detailType),
    ),
  };
};
