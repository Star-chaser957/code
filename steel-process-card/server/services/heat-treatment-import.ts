import JSZip from 'jszip';
import type { HeatTreatmentRecipeStep } from '../../shared/types';

export type ImportedHeatTreatmentRecipe = {
  standardNo: string;
  standardVersion: string;
  standardName: string;
  category: string;
  materialCode: string;
  materialGrade: string;
  materialAlias: string;
  groupName: string;
  applicability: string;
  note: string;
  performanceSummary: string;
  steps: HeatTreatmentRecipeStep[];
  sourceRow: number;
};

const EMPTY_MARKS = new Set(['', '-', '/', '—', '——', '‑', '…']);
const MAX_WORKSHEET_XML_LENGTH = 24 * 1024 * 1024;
const MAX_DATA_ROWS = 5000;

function decodeXml(value: string) {
  return value
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_match, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function readTextNodes(xml: string) {
  return Array.from(xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g), (match) => decodeXml(match[1] ?? '')).join('');
}

function columnIndex(cellReference: string) {
  const letters = cellReference.match(/^[A-Z]+/i)?.[0]?.toUpperCase() ?? '';
  return Array.from(letters).reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

function cleanCell(value: unknown) {
  const normalized = String(value ?? '').replace(/\r\n?/g, '\n').trim();
  return EMPTY_MARKS.has(normalized) ? '' : normalized;
}

function normalizeStandardNo(value: string) {
  const compactAstM = value.match(/^ASTM[_\s]?([A-Z])\s*(\d+)$/i);
  return compactAstM ? `ASTM ${compactAstM[1]?.toUpperCase()}${compactAstM[2]}` : value;
}

function parseWorksheetRows(sheetXml: string, sharedStrings: string[][]) {
  const rows: string[][] = [];

  for (const rowMatch of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: string[] = [];
    const rowXml = rowMatch[1] ?? '';

    for (const cellMatch of rowXml.matchAll(/<c\b([^>]*?)(?:\/\s*>|>([\s\S]*?)<\/c>)/g)) {
      const attributes = cellMatch[1] ?? '';
      const cellXml = cellMatch[2] ?? '';
      const reference = attributes.match(/\br="([^"]+)"/)?.[1] ?? '';
      const type = attributes.match(/\bt="([^"]+)"/)?.[1] ?? '';
      const index = columnIndex(reference);
      if (index < 0 || index > 100) {
        continue;
      }

      let value = '';
      if (type === 'inlineStr') {
        value = readTextNodes(cellXml);
      } else {
        const rawValue = decodeXml(cellXml.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? '');
        value = type === 's' ? (sharedStrings[Number(rawValue)] ?? []).join('') : rawValue;
      }
      row[index] = value;
    }

    rows.push(row);
  }

  return rows;
}

function buildPerformanceSummary(row: string[]) {
  const items: string[] = [];
  const testTemperature = cleanCell(row[14]);
  const add = (label: string, value: string, unit = '') => {
    const normalized = cleanCell(value);
    if (normalized) {
      items.push(`${label}：${normalized}${unit}`);
    }
  };

  if (testTemperature) {
    if (/^\d+(?:\.\d+)?$/.test(testTemperature)) {
      add('试验温度', testTemperature, '℃');
    } else if (testTemperature.includes('室温') || /[℃°]/.test(testTemperature)) {
      add('试验温度', testTemperature);
    } else {
      add('性能条件', testTemperature);
    }
  }
  add('抗拉强度', row[15] ?? '', 'MPa');
  add('屈服强度', row[16] ?? '', 'MPa');
  add('断后伸长率', row[17] ?? '', '%');
  add('断面收缩率', row[18] ?? '', '%');
  add('HBW', row[19] ?? '');
  add('HRB', row[20] ?? '');
  add('HRC', row[21] ?? '');
  add('HV', row[22] ?? '');
  add('室温冲击功', row[23] ?? '', 'J');
  return items.join('；');
}

export async function parseHeatTreatmentWorkbook(buffer: Buffer): Promise<ImportedHeatTreatmentRecipe[]> {
  const zip = await JSZip.loadAsync(buffer);
  const sharedStringsFile = zip.file('xl/sharedStrings.xml');
  const sharedStringsXml = sharedStringsFile ? await sharedStringsFile.async('string') : '';
  const sharedStrings = Array.from(
    sharedStringsXml.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g),
    (match) => Array.from((match[1] ?? '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g), (item) => decodeXml(item[1] ?? '')),
  );
  const worksheetPath = Object.keys(zip.files)
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name))
    .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }))[0];

  if (!worksheetPath) {
    throw new Error('Excel 中没有可读取的工作表。');
  }

  const worksheetXml = await zip.file(worksheetPath)?.async('string');
  if (!worksheetXml) {
    throw new Error('Excel 工作表内容为空。');
  }
  if (worksheetXml.length > MAX_WORKSHEET_XML_LENGTH) {
    throw new Error('Excel 工作表内容过大，最多支持约 5000 条标准工艺。');
  }

  const rows = parseWorksheetRows(worksheetXml, sharedStrings);
  if (rows.length < 3) {
    throw new Error('Excel 至少需要两行表头和一行标准工艺数据。');
  }
  if (rows.length - 2 > MAX_DATA_ROWS) {
    throw new Error(`Excel 数据超过 ${MAX_DATA_ROWS} 行，请拆分后再导入。`);
  }

  const recipes: ImportedHeatTreatmentRecipe[] = [];
  let standardNo = '';
  let standardVersion = '';
  let standardName = '';
  let category = '';
  let materialCode = '';
  let materialGrade = '';
  let materialAlias = '';

  rows.slice(2).forEach((row, rowIndex) => {
    const nextStandardNo = normalizeStandardNo(cleanCell(row[0]));
    if (nextStandardNo && nextStandardNo !== standardNo) {
      category = '';
      materialCode = '';
      materialGrade = '';
      materialAlias = '';
    }
    standardNo = nextStandardNo || standardNo;
    standardVersion = cleanCell(row[1]) || standardVersion;
    standardName = cleanCell(row[2]) || standardName;
    category = cleanCell(row[3]) || category;

    const rowMaterialCode = cleanCell(row[4]);
    const rowMaterialGrade = cleanCell(row[5]);
    const rowMaterialAlias = cleanCell(row[6]);
    if (rowMaterialCode || rowMaterialGrade || rowMaterialAlias) {
      materialCode = rowMaterialCode;
      materialGrade = rowMaterialGrade;
      materialAlias = rowMaterialAlias;
    }

    const steps = [
      ['固溶', row[8]],
      ['时效', row[9]],
      ['退火', row[10]],
      ['淬火', row[11]],
      ['回火', row[12]],
    ]
      .map(([stepType, processText]) => ({ stepType: String(stepType), processText: cleanCell(processText) }))
      .filter((step) => step.processText);

    if (!standardNo || !(materialCode || materialGrade || materialAlias) || steps.length === 0) {
      return;
    }

    recipes.push({
      standardNo,
      standardVersion,
      standardName,
      category,
      materialCode,
      materialGrade,
      materialAlias,
      groupName: cleanCell(row[7]),
      applicability: cleanCell(row[13]),
      note: cleanCell(row[28]),
      performanceSummary: buildPerformanceSummary(row),
      steps,
      sourceRow: rowIndex + 3,
    });
  });

  if (recipes.length === 0) {
    throw new Error('没有识别到有效数据，请确认文件格式与《材料热处理标准工艺》模板一致。');
  }
  return recipes;
}
