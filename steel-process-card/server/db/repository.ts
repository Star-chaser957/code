import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import dayjs from 'dayjs';
import isoWeek from 'dayjs/plugin/isoWeek.js';
import { z } from 'zod';
import { appConfig, projectRoot } from '../config';
import { createDatabaseClient } from './client';
import { migrateScheduleVersions, transitionSchedule } from './schedule-version';

const effectiveScheduleCard = `c.status = 'approved' AND NOT EXISTS (
  SELECT 1 FROM process_cards newer WHERE newer.business_card_id = c.business_card_id
    AND newer.status = 'approved' AND (newer.version_no > c.version_no
      OR (newer.version_no = c.version_no AND newer.id > c.id))
)`;
import { createDemoProcessCard, createEmptyOperation, PROCESS_CATALOG } from '../../shared/process-catalog';
import type {
  ApprovalAction,
  ApprovalActionRequest,
  ApprovalLog,
  AuditLogChange,
  AuditLogCategory,
  AuditLogEntry,
  AuditLogFilters,
  AuthUser,
  BatchExportRequest,
  CardOperation,
  CardPermissions,
  CardWorkflowStatus,
  DashboardActivityItem,
  DashboardDistributionItem,
  DashboardOverview,
  DashboardStatSummary,
  DashboardTaskSummary,
  DashboardTrendPoint,
  DepartmentOption,
  HeatTreatmentImportSummary,
  HeatTreatmentRecipe,
  HeatTreatmentRecipeUpdateRequest,
  LoginResponse,
  NotificationItem,
  NotificationOverview,
  OperationDefinition,
  OperationDetail,
  ProcessCardListFilters,
  ProcessCardListResponse,
  ProcessCardPayload,
  ProcessCardRevisionDiff,
  ProcessCardRevisionRequest,
  ProductionProgressUpdateRequest,
  ProductionScheduleCard,
  ProductionScheduleFilters,
  ProductionScheduleOperation,
  ProductionScheduleOverview,
  ProductionPlanAttachment,
  ProductionPlanCardRelations,
  ProductionPlanCardSummary,
  ProductPrefillCandidate,
  UserRole,
  UserAccount,
  UserAccountCreateRequest,
  UserAccountUpdateRequest,
  UserOwnPasswordChangeRequest,
  UserSummary,
  UserPasswordResetRequest,
  WorkflowRole,
  WorkflowStep,
} from '../../shared/types';
import type { ImportedHeatTreatmentRecipe } from '../services/heat-treatment-import';
import {
  APPROVAL_ACTION_LABELS,
  APPROVAL_ACTION_COMMENT_REQUIRED,
  DEFAULT_DEPARTMENT_OPTIONS,
  FIXED_REMARK,
  MAIN_INFO_FIELDS,
} from '../../shared/types';

dayjs.extend(isoWeek);

const recordSchema = z.record(z.string(), z.string());

const processCardSchema = z.object({
  updatedAt: z.string().optional(),
  planFileKey: z.string().optional(),
  id: z.string().optional(),
  cardNo: z.string(),
  planNumber: z.string(),
  customerCode: z.string(),
  orderDate: z.string(),
  productName: z.string(),
  material: z.string(),
  specification: z.string(),
  lengthTolerance: z.string().optional().default(''),
  quantity: z.string(),
  deliveryDate: z.string(),
  deliveryStatus: z.string(),
  standard: z.string(),
  technicalRequirements: z.string(),
  remark: z.string(),
  preparedBy: z.string(),
  preparedDate: z.string(),
  confirmedBy: z.string(),
  confirmedDate: z.string(),
  reviewedBy: z.string(),
  reviewedDate: z.string(),
  approvedBy: z.string(),
  approvedDate: z.string(),
  confirmedUserId: z.string(),
  reviewedUserId: z.string(),
  approvedUserId: z.string(),
  sourceCardId: z.string().optional(),
  revisionReason: z.string().optional().default(''),
  revisionEffectiveScope: z.string().optional().default(''),
  supersededByCardId: z.string().optional().default(''),
  operations: z.array(
    z.object({
      id: z.string().optional(),
      operationCode: z.string(),
      sortOrder: z.number().int(),
      enabled: z.boolean(),
      customName: z.string().optional().default(''),
      department: z.string(),
      specialCharacteristic: z.string(),
      taxInclusivePrice: z.string().trim().regex(/^(?:\d+(?:\.\d+)?)?$/, '含税单价须为非负数字').max(24).default(''),
      priceUnit: z.enum(['kg', 'ton']).default('kg'),
      deliveryTime: z.string(),
      otherRequirements: z.string(),
      remark: z.string(),
      selectedOptionCodes: z.array(z.string()),
      details: z.array(
        z.object({
          id: z.string().optional(),
          detailSeq: z.number().int().nonnegative(),
          detailType: z.string(),
          displayText: z.string().optional(),
          params: recordSchema,
        }),
      ),
    }),
  ),
});

const departmentOptionSchema = z.object({
  id: z.string(),
  label: z.string().trim().min(1),
  sortOrder: z.number().int().nonnegative(),
});

const departmentOptionListSchema = z.array(departmentOptionSchema);

const heatTreatmentRecipeUpdateSchema = z.object({
  library: z.object({
    name: z.string().trim().min(1, '请填写工艺名称。'),
    sourceType: z.enum(['reference', 'enterprise', 'experience']),
    sourceReference: z.string().trim(),
    sourceRecipeId: z.string(),
    sourceRevision: z.number().int().nonnegative(),
    equipment: z.string().trim(),
    revision: z.number().int().positive(),
    changeReason: z.string().trim().min(2, '请填写新增或修改原因。'),
  }),
  standardNo: z.string().trim(),
  standardVersion: z.string().trim(),
  standardName: z.string().trim(),
  category: z.string().trim(),
  materialCode: z.string().trim(),
  materialGrade: z.string().trim(),
  materialAlias: z.string().trim(),
  groupName: z.string().trim(),
  applicability: z.string().trim(),
  note: z.string().trim(),
  performanceSummary: z.string().trim(),
  steps: z.array(
    z.object({
      stepType: z.string().trim().min(1),
      processText: z.string().trim().min(1),
    }),
  ).min(1),
  isActive: z.boolean(),
});

const userAccountCreateSchema = z.object({
  username: z.string().trim().min(3),
  displayName: z.string().trim().min(1),
  password: z.string().min(6),
  role: z.enum(['admin', 'user']),
  workflowRoles: z.array(z.enum(['prepare', 'confirm', 'review', 'approve'])),
  isActive: z.boolean().default(true),
});

const userAccountUpdateSchema = z.object({
  displayName: z.string().trim().min(1),
  role: z.enum(['admin', 'user']),
  workflowRoles: z.array(z.enum(['prepare', 'confirm', 'review', 'approve'])),
});

const userPasswordResetSchema = z.object({
  password: z.string().min(6),
});

const userOwnPasswordChangeSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(6),
});

const userActiveToggleSchema = z.object({
  isActive: z.boolean(),
});

const auditLogFiltersSchema = z.object({
  category: z.enum(['auth', 'process_card', 'approval', 'dictionary', 'user']).optional(),
  actorUserId: z.string().optional(),
  keyword: z.string().optional(),
});

const approvalActionSchema = z.object({
  expectedUpdatedAt: z.string().optional(),
  action: z.enum([
    'submit_confirm',
    'return_prepare',
    'submit_review',
    'withdraw_review',
    'reject_to_prepare',
    'reject_to_confirm',
    'submit_approve',
    'reject_to_review',
    'approve',
  ]),
  comment: z.string().optional(),
});

const processCardRevisionSchema = z.object({
  reason: z.string().trim().min(2, '请填写明确的修订原因。'),
  effectiveScope: z.string().trim().min(2, '请填写修订生效范围。'),
});

const productionProgressUpdateSchema = z.object({
  cardId: z.string().trim().min(1),
  operationCode: z.string().trim().min(1),
  status: z.enum(['not_started', 'in_progress', 'completed', 'paused', 'delayed']),
  expectedUpdatedAt: z.string().default(''),
  scheduledQuantity: z.string().trim().refine((value) => value === '' || (/^\d+(\.\d+)?$/.test(value) && Number.isFinite(Number(value))), '排产重量请输入非负数。').default(''),
  scheduledStartDate: z.string().trim(),
  scheduledEndDate: z.string().trim(),
  actualStartDate: z.string().trim(),
  actualEndDate: z.string().trim(),
  completedQuantity: z.string().trim().refine((value) => value === '' || (/^\d+(\.\d+)?$/.test(value) && Number.isFinite(Number(value))), '实际重量请输入非负数。'),
  note: z.string().trim(),
});

const mainInfoFieldLabels = new Map(
  MAIN_INFO_FIELDS.map((field) => [field.key, field.label] as const),
);

const REQUIRED_MAIN_INFO_KEYS = ['planNumber', 'productName'] as const;

type CardRow = {
  id: string;
  card_no: string;
  plan_number: string;
  customer_code: string;
  order_date: string;
  product_name: string;
  material: string;
  specification: string;
  length_tolerance: string;
  quantity: string;
  delivery_date: string;
  delivery_status: string;
  standard: string;
  technical_requirements: string;
  remark: string;
  prepared_by: string;
  prepared_date: string;
  confirmed_by: string;
  confirmed_date: string;
  reviewed_by: string;
  reviewed_date: string;
  approved_by: string;
  approved_date: string;
  status: CardWorkflowStatus;
  current_step: WorkflowStep;
  current_handler_user_id: string;
  created_by_user_id: string;
  confirmed_user_id: string;
  reviewed_user_id: string;
  approved_user_id: string;
  submitted_at: string;
  locked_at: string;
  version_no: number;
  source_card_id: string;
  revision_reason: string;
  revision_effective_scope: string;
  superseded_by_card_id: string;
  last_return_comment: string;
  created_at: string;
  updated_at: string;
};

type DefinitionRow = {
  code: string;
  name: string;
  default_order: number;
  detail_mode: OperationDefinition['detailMode'];
  allows_multiple_details: number;
  detail_label: string;
  field_config_json: string;
};

type OptionRow = {
  operation_code: string;
  option_code: string;
  label: string;
  sort_order: number;
};

type OperationRow = {
  id: string;
  operation_code: string;
  sort_order: number;
  enabled: number;
  custom_name: string;
  department: string;
  special_characteristic: string;
  tax_inclusive_price?: string | null;
  price_unit?: 'kg' | 'ton';
  delivery_time: string;
  other_requirements: string;
  remark: string;
};

type SelectedOptionRow = {
  card_operation_id: string;
  option_code: string;
};

type DetailRow = {
  id: string;
  card_operation_id: string;
  detail_seq: number;
  detail_type: string;
  display_text: string;
  params_json: string;
};

type ProductionScheduleRow = {
  business_card_id: string;
  prepared_user_id: string;
  card_id: string;
  source_card_id: string;
  plan_number: string;
  customer_code: string;
  product_name: string;
  material: string;
  specification: string;
  quantity: string;
  order_date: string;
  delivery_date: string;
  version_no: number;
  operation_code: string;
  operation_name: string;
  custom_name: string;
  department: string;
  sort_order: number;
  delivery_time: string;
};

type ProductionProgressRow = {
  review_required: number;
  business_card_id: string;
  operation_code: string;
  status: ProductionScheduleOperation['progress']['status'];
  scheduled_quantity: string;
  scheduled_start_date: string;
  scheduled_end_date: string;
  actual_start_date: string;
  actual_end_date: string;
  completed_quantity: string;
  note: string;
  updated_by_name: string;
  updated_at: string;
};

type DepartmentOptionRow = {
  id: string;
  label: string;
  sort_order: number;
};

type UserRow = {
  id: string;
  username: string;
  display_name: string;
  password_hash?: string;
  role: UserRole;
  is_active: number;
  workflow_roles?: string;
  created_at?: string;
  updated_at?: string;
};

type ApprovalLogRow = {
  id: string;
  action: ApprovalAction;
  from_status: CardWorkflowStatus;
  to_status: CardWorkflowStatus;
  actor_user_id: string;
  actor_username: string;
  actor_display_name: string;
  target_user_id: string;
  target_display_name: string;
  comment: string;
  created_at: string;
};

type AuditLogRow = {
  id: string;
  category: AuditLogCategory;
  entity_type: string;
  entity_id: string;
  action: string;
  actor_user_id: string;
  actor_display_name: string;
  target_user_id: string;
  target_display_name: string;
  summary: string;
  detail_text: string;
  changes_json: string;
  ip_address: string;
  created_at: string;
};

type NotificationReadRow = {
  notification_id: string;
};

type HeatTreatmentRecipeRow = {
  id: string;
  library_json: string;
  standard_no: string;
  standard_version: string;
  standard_name: string;
  category: string;
  material_code: string;
  material_grade: string;
  material_alias: string;
  group_name: string;
  applicability: string;
  note: string;
  performance_summary: string;
  steps_json: string;
  is_active: number;
  source_row: number;
  created_at: string;
  updated_at: string;
};

type ProductionPlanDocumentRow = {
  id: string;
  plan_number: string;
  original_name: string;
  stored_name: string;
  mime_type: string;
  file_size: number;
  uploaded_by_user_id: string;
  uploaded_by_name: string;
  created_at: string;
  updated_at: string;
  linked_card_count?: number;
};

type LegacyProductionPlanAttachmentRow = {
  id: string;
  card_id: string;
  original_name: string;
  stored_name: string;
  mime_type: string;
  file_size: number;
  uploaded_by_user_id: string;
  uploaded_by_name: string;
  created_at: string;
  plan_number: string;
};

const SESSION_TTL_MS = 1000 * 60 * 60 * appConfig.sessionTtlHours;
const WORKFLOW_ROLE_ORDER: WorkflowRole[] = ['prepare', 'confirm', 'review', 'approve'];

const csvToArray = (value?: string) =>
  value ? value.split(',').map((item) => item.trim()).filter(Boolean) : [];

const normalizeScheduleDate = (value?: string) => {
  const parsed = dayjs(value?.trim());
  return value?.trim() && parsed.isValid() ? parsed.format('YYYY-MM-DD') : '';
};

const parseQuantityNumber = (value: string) => {
  const matched = value.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  return matched ? Number(matched[0]) : 0;
};

const hasMeaningfulOperationContent = (operation: CardOperation) =>
  operation.enabled ||
  operation.selectedOptionCodes.length > 0 ||
  operation.details.some(
    (detail) =>
      detail.detailType.trim() ||
      Object.values(detail.params).some((value) => value.trim()),
  );

const toDefinition = (row: DefinitionRow, optionRows: OptionRow[]): OperationDefinition => ({
  code: row.code,
  name: row.name,
  defaultOrder: row.default_order,
  detailMode: row.detail_mode,
  allowsMultipleDetails: Boolean(row.allows_multiple_details),
  detailLabel: row.detail_label,
  fieldConfig: JSON.parse(row.field_config_json),
  optionCatalog: optionRows
    .filter((option) => option.operation_code === row.code)
    .sort((left, right) => left.sort_order - right.sort_order)
    .map((option) => ({
      operationCode: option.operation_code,
      optionCode: option.option_code,
      label: option.label,
      sortOrder: option.sort_order,
    })),
});

const toDepartmentOption = (row: DepartmentOptionRow): DepartmentOption => ({
  id: row.id,
  label: row.label,
  sortOrder: row.sort_order,
});

const parseWorkflowRoles = (value?: string): WorkflowRole[] =>
  WORKFLOW_ROLE_ORDER.filter((roleCode) => csvToArray(value).includes(roleCode));

const toUserSummary = (row: UserRow): UserSummary => ({
  id: row.id,
  username: row.username,
  displayName: row.display_name,
  role: row.role,
  workflowRoles: parseWorkflowRoles(row.workflow_roles),
  isActive: Boolean(row.is_active),
});

const toUserAccount = (row: UserRow): UserAccount => ({
  ...toUserSummary(row),
  createdAt: row.created_at ?? '',
  updatedAt: row.updated_at ?? '',
});

const toApprovalLog = (row: ApprovalLogRow): ApprovalLog => ({
  id: row.id,
  action: row.action,
  fromStatus: row.from_status,
  toStatus: row.to_status,
  actorUserId: row.actor_user_id,
  actorUsername: row.actor_username,
  actorDisplayName: row.actor_display_name,
  targetUserId: row.target_user_id,
  targetDisplayName: row.target_display_name,
  comment: row.comment,
  createdAt: row.created_at,
});

const toAuditLog = (row: AuditLogRow): AuditLogEntry => ({
  id: row.id,
  category: row.category,
  entityType: row.entity_type,
  entityId: row.entity_id,
  action: row.action,
  actorUserId: row.actor_user_id,
  actorDisplayName: row.actor_display_name,
  targetUserId: row.target_user_id,
  targetDisplayName: row.target_display_name,
  summary: row.summary,
  detailText: row.detail_text,
  changes: JSON.parse(row.changes_json) as AuditLogChange[],
  ipAddress: row.ip_address,
  createdAt: row.created_at,
});

const toHeatTreatmentRecipe = (row: HeatTreatmentRecipeRow): HeatTreatmentRecipe => ({
  id: row.id,
  library: {
    name: `${row.material_grade || row.material_code || row.material_alias} 热处理工艺`,
    sourceType: 'reference', sourceReference: '', sourceRecipeId: '', sourceRevision: 0,
    equipment: '', revision: 1, changeReason: '初始导入',
    ...JSON.parse(row.library_json || '{}'),
  },
  standardNo: row.standard_no,
  standardVersion: row.standard_version,
  standardName: row.standard_name,
  category: row.category,
  materialCode: row.material_code,
  materialGrade: row.material_grade,
  materialAlias: row.material_alias,
  groupName: row.group_name,
  applicability: row.applicability,
  note: row.note,
  performanceSummary: row.performance_summary,
  steps: JSON.parse(row.steps_json) as HeatTreatmentRecipe['steps'],
  isActive: Boolean(row.is_active),
  sourceRow: row.source_row,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const todayString = () => new Date().toISOString().slice(0, 10);

const isAdmin = (user: AuthUser | null | undefined) => user?.role === 'admin';

const hasWorkflowRole = (user: AuthUser | null | undefined, role: WorkflowRole) =>
  Boolean(user && (user.role === 'admin' || user.workflowRoles.includes(role)));

const normalizeAuditValue = (value: string | null | undefined) => value?.trim() ?? '';

const compareAuditField = (
  changes: AuditLogChange[],
  field: string,
  before: string | null | undefined,
  after: string | null | undefined,
) => {
  const left = normalizeAuditValue(before);
  const right = normalizeAuditValue(after);

  if (left !== right) {
    changes.push({ field, before: left || '-', after: right || '-' });
  }
};

const getOperationDefinition = (operationCode: string) =>
  PROCESS_CATALOG.find((definition) => definition.code === operationCode);

const getOperationName = (operation: CardOperation) =>
  operation.customName.trim() || getOperationDefinition(operation.operationCode)?.name || operation.operationCode;

const summarizeEnabledOperationNames = (operations: CardOperation[]) =>
  operations
    .filter((operation) => operation.enabled)
    .sort((left, right) => left.sortOrder - right.sortOrder)
    .map(getOperationName)
    .join(' → ');

const describeOperationOptions = (operation: CardOperation) => {
  const definition = getOperationDefinition(operation.operationCode);
  const labels = operation.selectedOptionCodes.map((code) =>
    definition?.optionCatalog.find((option) => option.optionCode === code)?.label || code,
  );
  return labels.join('、');
};

const describeOperationDetails = (operation: CardOperation) => {
  const definition = getOperationDefinition(operation.operationCode);
  return operation.details
    .map((detail, detailIndex) => {
      const detailType = definition?.optionCatalog.find((option) => option.optionCode === detail.detailType)?.label
        || detail.detailType.trim();
      const detailTypeAlreadyShown = operation.selectedOptionCodes.includes(detail.detailType)
        || operation.selectedOptionCodes.some((code) =>
          definition?.optionCatalog.find((option) => option.optionCode === code)?.label === detailType,
        );
      const params = Object.entries(detail.params)
        .filter(([, value]) => value.trim())
        .map(([key, value]) => {
          const field = definition?.fieldConfig.find((item) => item.key === key);
          return `${field?.label || key}：${value}`;
        });
      const values = [detailType && !detailTypeAlreadyShown ? `类型：${detailType}` : '', ...params].filter(Boolean);
      if (values.length === 0) {
        return '';
      }
      const prefix = operation.details.length > 1 ? `明细 ${detailIndex + 1}：` : '';
      return `${prefix}${values.join('；')}`;
    })
    .filter(Boolean)
    .join('\n');
};

const describeEnabledOperation = (operation: CardOperation) => {
  const values = [
    operation.department && `生产部门：${operation.department}`,
    operation.specialCharacteristic && `特殊特性：${operation.specialCharacteristic}`,
    describeOperationOptions(operation) && `工艺/制造：${describeOperationOptions(operation)}`,
    describeOperationDetails(operation) && `产品要求：${describeOperationDetails(operation)}`,
    operation.deliveryTime && `交付时间：${operation.deliveryTime}`,
    operation.otherRequirements && `其他要求：${operation.otherRequirements}`,
  ].filter(Boolean);
  return values.length > 0 ? `已启用\n${values.join('\n')}` : '已启用';
};

const compareOperationChanges = (
  changes: AuditLogChange[],
  beforeOperations: CardOperation[],
  afterOperations: CardOperation[],
) => {
  const beforeMap = new Map(beforeOperations.map((operation) => [operation.operationCode, operation]));
  const afterMap = new Map(afterOperations.map((operation) => [operation.operationCode, operation]));
  const operationCodes = new Set([...beforeMap.keys(), ...afterMap.keys()]);

  for (const operationCode of operationCodes) {
    const before = beforeMap.get(operationCode);
    const after = afterMap.get(operationCode);
    const wasEnabled = Boolean(before?.enabled);
    const isEnabled = Boolean(after?.enabled);
    const operation = after || before;
    if (!operation || (!wasEnabled && !isEnabled)) {
      continue;
    }

    const name = getOperationName(operation);
    if (wasEnabled !== isEnabled) {
      changes.push({
        field: `工序：${name}`,
        before: wasEnabled && before ? describeEnabledOperation(before) : '未启用',
        after: isEnabled && after ? describeEnabledOperation(after) : '未启用',
      });
      continue;
    }
    if (!before || !after) {
      continue;
    }

    compareAuditField(changes, `${name} · 工序名称`, before.customName, after.customName);
    compareAuditField(changes, `${name} · 生产部门`, before.department, after.department);
    compareAuditField(changes, `${name} · 特殊特性`, before.specialCharacteristic, after.specialCharacteristic);
    compareAuditField(changes, `${name} · 含税单价`, before.taxInclusivePrice || '', after.taxInclusivePrice || '');
    compareAuditField(changes, `${name} · 计价单位`, before.priceUnit === 'ton' ? '元/吨' : '元/kg', after.priceUnit === 'ton' ? '元/吨' : '元/kg');
    compareAuditField(changes, `${name} · 工艺/制造`, describeOperationOptions(before), describeOperationOptions(after));
    compareAuditField(changes, `${name} · 产品要求`, describeOperationDetails(before), describeOperationDetails(after));
    compareAuditField(changes, `${name} · 交付时间`, before.deliveryTime, after.deliveryTime);
    compareAuditField(changes, `${name} · 其他要求`, before.otherRequirements, after.otherRequirements);
  }

  const beforeEnabledCodes = beforeOperations.filter((item) => item.enabled).map((item) => item.operationCode).sort();
  const afterEnabledCodes = afterOperations.filter((item) => item.enabled).map((item) => item.operationCode).sort();
  if (beforeEnabledCodes.join('|') === afterEnabledCodes.join('|')) {
    compareAuditField(
      changes,
      '工序顺序',
      summarizeEnabledOperationNames(beforeOperations),
      summarizeEnabledOperationNames(afterOperations),
    );
  }
};

function getAvailableActions(card: CardRow, viewer: AuthUser | null): ApprovalAction[] {
  if (!viewer || card.status === 'approved' || card.status === 'superseded' || card.status === 'voided') {
    return [];
  }

  if (card.status === 'draft' || card.status === 'rejected_to_prepare') {
    if (
      isAdmin(viewer) ||
      (card.created_by_user_id === viewer.id && hasWorkflowRole(viewer, 'prepare'))
    ) {
      return ['submit_confirm'];
    }
    return [];
  }

  if (card.status === 'pending_confirm' || card.status === 'rejected_to_confirm') {
    if (
      isAdmin(viewer) ||
      (card.confirmed_user_id === viewer.id && hasWorkflowRole(viewer, 'confirm'))
    ) {
      return card.source_card_id ? ['submit_review'] : ['return_prepare', 'submit_review'];
    }
    return [];
  }

  if (card.status === 'pending_review' || card.status === 'rejected_to_review') {
    if (
      card.status === 'pending_review' &&
      card.confirmed_user_id === viewer.id &&
      hasWorkflowRole(viewer, 'confirm')
    ) {
      return ['withdraw_review'];
    }
    if (
      isAdmin(viewer) ||
      (card.reviewed_user_id === viewer.id && hasWorkflowRole(viewer, 'review'))
    ) {
      return card.source_card_id
        ? ['reject_to_confirm', 'submit_approve']
        : ['reject_to_prepare', 'reject_to_confirm', 'submit_approve'];
    }
    return [];
  }

  if (card.status === 'pending_approve') {
    if (
      isAdmin(viewer) ||
      (card.approved_user_id === viewer.id && hasWorkflowRole(viewer, 'approve'))
    ) {
      return card.source_card_id ? ['reject_to_confirm', 'approve'] : ['reject_to_review', 'approve'];
    }
    return [];
  }

  return [];
}

function getPermissions(card: CardRow, viewer: AuthUser | null): CardPermissions {
  const canRevise = Boolean(
    viewer &&
      card.status === 'approved' &&
      (isAdmin(viewer) ||
        (card.approved_user_id === viewer.id && hasWorkflowRole(viewer, 'approve')) ||
        (card.confirmed_user_id === viewer.id && hasWorkflowRole(viewer, 'confirm'))),
  );

  if (!viewer || card.status === 'approved' || card.status === 'superseded' || card.status === 'voided') {
    return {
      canEdit: false,
      canDelete: false,
      canRevise,
      availableActions: getAvailableActions(card, viewer),
    };
  }

  const canEdit =
    isAdmin(viewer) ||
    ((card.status === 'draft' || card.status === 'rejected_to_prepare') &&
      card.created_by_user_id === viewer.id &&
      hasWorkflowRole(viewer, 'prepare')) ||
    ((card.status === 'pending_confirm' || card.status === 'rejected_to_confirm') &&
      card.confirmed_user_id === viewer.id &&
      hasWorkflowRole(viewer, 'confirm'));

  const canDelete =
    (card.status === 'draft' || card.status === 'rejected_to_prepare') &&
    (isAdmin(viewer) || card.created_by_user_id === viewer.id);

  return {
    canEdit,
    canDelete,
    canRevise,
    availableActions: getAvailableActions(card, viewer),
  };
}

function getTargetUserIdForAction(card: CardRow, action: ApprovalAction) {
  switch (action) {
    case 'submit_confirm':
      return card.confirmed_user_id;
    case 'return_prepare':
    case 'reject_to_prepare':
      return card.created_by_user_id;
    case 'submit_review':
      return card.reviewed_user_id;
    case 'withdraw_review':
      return card.confirmed_user_id;
    case 'reject_to_confirm':
      return card.confirmed_user_id;
    case 'submit_approve':
      return card.approved_user_id;
    case 'reject_to_review':
      return card.reviewed_user_id;
    case 'approve':
      return card.approved_user_id;
  }
}

function getActionResult(card: CardRow, action: ApprovalAction, comment: string, actor: AuthUser) {
  const now = new Date().toISOString();
  const today = todayString();
  const base = {
    updated_at: now,
    last_return_comment: '',
    locked_at: card.locked_at,
    submitted_at: card.submitted_at,
    prepared_by: card.prepared_by,
    prepared_date: card.prepared_date,
    confirmed_by: card.confirmed_by,
    confirmed_date: card.confirmed_date,
    reviewed_by: card.reviewed_by,
    reviewed_date: card.reviewed_date,
    approved_by: card.approved_by,
    approved_date: card.approved_date,
  };

  switch (action) {
    case 'submit_confirm':
      return {
        ...base,
        status: 'pending_confirm' as const,
        current_step: 'confirm' as const,
        current_handler_user_id: card.confirmed_user_id,
        submitted_at: card.submitted_at || now,
        prepared_by: actor.displayName,
        prepared_date: today,
      };
    case 'return_prepare':
      return {
        ...base,
        status: 'rejected_to_prepare' as const,
        current_step: 'prepare' as const,
        current_handler_user_id: card.created_by_user_id,
        last_return_comment: comment,
      };
    case 'submit_review':
      return {
        ...base,
        status: 'pending_review' as const,
        current_step: 'review' as const,
        current_handler_user_id: card.reviewed_user_id,
        confirmed_by: actor.displayName,
        confirmed_date: today,
      };
    case 'withdraw_review':
      return {
        ...base,
        status: 'pending_confirm' as const,
        current_step: 'confirm' as const,
        current_handler_user_id: card.confirmed_user_id,
        confirmed_by: '',
        confirmed_date: '',
        reviewed_by: '',
        reviewed_date: '',
        approved_by: '',
        approved_date: '',
        last_return_comment: '确认人主动撤回审核，等待重新修改并提交。',
      };
    case 'reject_to_prepare':
      return {
        ...base,
        status: 'rejected_to_prepare' as const,
        current_step: 'prepare' as const,
        current_handler_user_id: card.created_by_user_id,
        last_return_comment: comment,
      };
    case 'reject_to_confirm':
      return {
        ...base,
        status: 'rejected_to_confirm' as const,
        current_step: 'confirm' as const,
        current_handler_user_id: card.confirmed_user_id,
        last_return_comment: comment,
      };
    case 'submit_approve':
      return {
        ...base,
        status: 'pending_approve' as const,
        current_step: 'approve' as const,
        current_handler_user_id: card.approved_user_id,
        reviewed_by: actor.displayName,
        reviewed_date: today,
      };
    case 'reject_to_review':
      return {
        ...base,
        status: 'rejected_to_review' as const,
        current_step: 'review' as const,
        current_handler_user_id: card.reviewed_user_id,
        last_return_comment: comment,
      };
    case 'approve':
      return {
        ...base,
        status: 'approved' as const,
        current_step: 'approve' as const,
        current_handler_user_id: '',
        approved_by: actor.displayName,
        approved_date: today,
        locked_at: now,
      };
  }
}

function requireCommentForAction(action: ApprovalAction, comment: string) {
  if (APPROVAL_ACTION_COMMENT_REQUIRED.includes(action) && !comment.trim()) {
    throw new Error('当前退回或驳回动作必须填写修改意见。');
  }
}

function buildProcessCardChanges(before: ProcessCardPayload | null, after: ProcessCardPayload): AuditLogChange[] {
  if (!before) {
    return [
      { field: '计划单号', before: '-', after: after.planNumber || '-' },
      { field: '产品名称', before: '-', after: after.productName || '-' },
      { field: '材质', before: '-', after: after.material || '-' },
      { field: '规格及公差（mm）', before: '-', after: after.specification || '-' },
      { field: '长度及公差（mm）', before: '-', after: after.lengthTolerance || '-' },
      { field: '启用工序', before: '-', after: summarizeEnabledOperationNames(after.operations) || '-' },
    ];
  }

  const changes: AuditLogChange[] = [];
  compareAuditField(changes, '计划单号', before.planNumber, after.planNumber);
  compareAuditField(changes, '客户代码', before.customerCode, after.customerCode);
  compareAuditField(changes, '接单日期', before.orderDate, after.orderDate);
  compareAuditField(changes, '产品名称', before.productName, after.productName);
  compareAuditField(changes, '材质', before.material, after.material);
  compareAuditField(changes, '规格及公差（mm）', before.specification, after.specification);
  compareAuditField(changes, '长度及公差（mm）', before.lengthTolerance, after.lengthTolerance);
  compareAuditField(changes, '数量（kg）', before.quantity, after.quantity);
  compareAuditField(changes, '交付日期', before.deliveryDate, after.deliveryDate);
  compareAuditField(changes, '交货状态', before.deliveryStatus, after.deliveryStatus);
  compareAuditField(changes, '执行标准', before.standard, after.standard);
  compareAuditField(changes, '技术要求', before.technicalRequirements, after.technicalRequirements);
  compareAuditField(changes, '确认人', before.confirmedUserId, after.confirmedUserId);
  compareAuditField(changes, '审核人', before.reviewedUserId, after.reviewedUserId);
  compareAuditField(changes, '批准人', before.approvedUserId, after.approvedUserId);
  compareOperationChanges(changes, before.operations, after.operations);
  return changes;
}

export class ProcessCardRepository {
  private readonly sqlite = createDatabaseClient();

  async init() {
    await this.sqlite.init();
    const schemaFileName = appConfig.dbClient === 'postgres' ? 'schema.postgres.sql' : 'schema.sql';
    const schema = await readFile(path.join(projectRoot, 'server', 'db', schemaFileName), 'utf8');
    this.sqlite.exec(schema);
    this.ensureWorkflowSchema();
    this.ensureSystemSchema();
    this.ensureColumn('sessions','desktop_parent',"TEXT NOT NULL DEFAULT ''");
    this.sqlite.exec(`CREATE TABLE IF NOT EXISTS desktop_tickets (
      digest TEXT PRIMARY KEY, parent TEXT NOT NULL REFERENCES sessions(token) ON DELETE CASCADE,
      target TEXT NOT NULL, expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_desktop_expiry ON desktop_tickets(expires_at);
    CREATE INDEX IF NOT EXISTS idx_desktop_parent ON desktop_tickets(parent);`);
    this.ensureColumn('process_cards', 'business_card_id', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('production_operation_progress', 'review_required', 'INTEGER NOT NULL DEFAULT 0');
    migrateScheduleVersions(this.sqlite);
    this.sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_cards_created_id ON process_cards(created_at, id);
      CREATE INDEX IF NOT EXISTS idx_cards_status_created ON process_cards(status, created_at);
      CREATE INDEX IF NOT EXISTS idx_card_ops_route ON card_operations(card_id, enabled, sort_order);
      CREATE INDEX IF NOT EXISTS idx_cards_replaced ON process_cards(superseded_by_card_id);`);
    this.migrateLegacyProductionPlanAttachments();
    this.ensureColumn('process_card_plan_links', 'file_key', "TEXT NOT NULL DEFAULT ''");
    this.sqlite.exec('CREATE INDEX IF NOT EXISTS idx_link_file ON process_card_plan_links(file_key)');
    this.sqlite.exec(`CREATE TABLE IF NOT EXISTS plan_file_history (
      file_key TEXT PRIMARY KEY, document_id TEXT NOT NULL, metadata TEXT NOT NULL
    )`);
    this.sqlite.transaction(() => {
      for (const row of this.sqlite.query<ProductionPlanDocumentRow>('SELECT * FROM production_plan_documents d WHERE NOT EXISTS (SELECT 1 FROM plan_file_history h WHERE h.file_key = d.stored_name)')) {
        this.snapshotPlan(row);
      }
      this.sqlite.run("UPDATE process_card_plan_links SET file_key = (SELECT stored_name FROM production_plan_documents WHERE id = production_plan_id) WHERE file_key = ''");
    });
    this.seedDefinitions(false);
    this.migrateLegacyFormingOperations();
    this.migrateLegacyCustomOperations();
    this.seedDefinitions();
    this.seedDepartmentOptions();
    if (appConfig.seedDefaultUsers) {
      this.seedUsers();
      this.seedUserRoles();
    }
    this.backfillLegacyWorkflowFields();
    if (appConfig.seedDemoCard) {
      await this.seedDemoCard();
    }
    await this.sqlite.persist();
  }

  private ensureColumn(table: string, column: string, definition: string) {
    const columns = this.sqlite.listColumns(table);
    if (!columns.includes(column)) {
      this.sqlite.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  private ensureWorkflowSchema() {
    this.ensureColumn('process_cards', 'status', "TEXT NOT NULL DEFAULT 'draft'");
    this.ensureColumn('process_cards', 'length_tolerance', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('card_operations', 'custom_name', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('card_operations', 'tax_inclusive_price', 'TEXT DEFAULT NULL');
    this.ensureColumn('card_operations', 'price_unit', "TEXT NOT NULL DEFAULT 'kg'");
    this.ensureColumn('process_cards', 'current_step', "TEXT NOT NULL DEFAULT 'prepare'");
    this.ensureColumn('process_cards', 'current_handler_user_id', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('process_cards', 'created_by_user_id', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('process_cards', 'confirmed_user_id', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('process_cards', 'reviewed_user_id', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('process_cards', 'approved_user_id', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('process_cards', 'submitted_at', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('process_cards', 'locked_at', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('process_cards', 'version_no', 'INTEGER NOT NULL DEFAULT 1');
    this.ensureColumn('process_cards', 'source_card_id', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('process_cards', 'revision_reason', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('process_cards', 'revision_effective_scope', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('process_cards', 'superseded_by_card_id', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('process_cards', 'last_return_comment', "TEXT NOT NULL DEFAULT ''");
  }

  private ensureSystemSchema() {
    this.ensureColumn('users', 'is_active', 'INTEGER NOT NULL DEFAULT 1');
    this.ensureColumn('production_operation_progress', 'scheduled_quantity', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('production_operation_progress', 'scheduled_start_date', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('production_operation_progress', 'scheduled_end_date', "TEXT NOT NULL DEFAULT ''");
    this.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        entity_type TEXT NOT NULL DEFAULT '',
        entity_id TEXT NOT NULL DEFAULT '',
        action TEXT NOT NULL,
        actor_user_id TEXT NOT NULL DEFAULT '',
        actor_display_name TEXT NOT NULL DEFAULT '',
        target_user_id TEXT NOT NULL DEFAULT '',
        target_display_name TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        detail_text TEXT NOT NULL DEFAULT '',
        changes_json TEXT NOT NULL DEFAULT '[]',
        ip_address TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_logs_category ON audit_logs (category);
      CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_user_id ON audit_logs (actor_user_id);
      CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON audit_logs (entity_type, entity_id);
      CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs (created_at);

      CREATE TABLE IF NOT EXISTS notification_reads (
        user_id TEXT NOT NULL,
        notification_id TEXT NOT NULL,
        read_at TEXT NOT NULL,
        PRIMARY KEY (user_id, notification_id)
      );
      CREATE INDEX IF NOT EXISTS idx_notification_reads_user_id ON notification_reads (user_id);

      CREATE TABLE IF NOT EXISTS heat_treatment_recipes (
        id TEXT PRIMARY KEY,
        standard_no TEXT NOT NULL DEFAULT '',
        standard_version TEXT NOT NULL DEFAULT '',
        standard_name TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT '',
        material_code TEXT NOT NULL DEFAULT '',
        material_grade TEXT NOT NULL DEFAULT '',
        material_alias TEXT NOT NULL DEFAULT '',
        group_name TEXT NOT NULL DEFAULT '',
        applicability TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        performance_summary TEXT NOT NULL DEFAULT '',
        steps_json TEXT NOT NULL DEFAULT '[]',
        is_active INTEGER NOT NULL DEFAULT 1,
        source_row INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_heat_treatment_standard ON heat_treatment_recipes (standard_no, standard_version);
      CREATE INDEX IF NOT EXISTS idx_heat_treatment_material_code ON heat_treatment_recipes (material_code);
      CREATE INDEX IF NOT EXISTS idx_heat_treatment_material_grade ON heat_treatment_recipes (material_grade);
      CREATE INDEX IF NOT EXISTS idx_heat_treatment_active ON heat_treatment_recipes (is_active);
      CREATE TABLE IF NOT EXISTS heat_treatment_recipe_versions (
        recipe_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        snapshot_json TEXT NOT NULL,
        changed_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (recipe_id, revision)
      );
    `);
    this.ensureColumn('heat_treatment_recipes', 'library_json', "TEXT NOT NULL DEFAULT '{}'");
  }

  private validateProcessCardRequiredFields(payload: {
    planNumber: string;
    productName: string;
    confirmedUserId: string;
    reviewedUserId: string;
    approvedUserId: string;
  }) {
    for (const fieldKey of REQUIRED_MAIN_INFO_KEYS) {
      const rawValue = payload[fieldKey];
      const value = typeof rawValue === 'string' ? rawValue.trim() : '';
      if (!value) {
        throw new Error(`${mainInfoFieldLabels.get(fieldKey) ?? '主信息字段'}不能为空。`);
      }
    }

    if (!payload.confirmedUserId.trim()) {
      throw new Error('请选择确认人后再保存。');
    }

    if (!payload.reviewedUserId.trim()) {
      throw new Error('请选择审核人后再保存。');
    }

    if (!payload.approvedUserId.trim()) {
      throw new Error('请选择批准人后再保存。');
    }
  }

  private assertWorkflowAssigneeExists(userId: string, label: string) {
    const [user] = this.sqlite.query<{ id: string; is_active: number }>(
      'SELECT id, is_active FROM users WHERE id = ?',
      [userId],
    );

    if (!user) {
      throw new Error(`${label}不存在，请重新选择。`);
    }

    if (!user.is_active) {
      throw new Error(`${label}已停用，请重新选择。`);
    }
  }

  private seedDefinitions(pruneRemoved = true) {
    this.sqlite.transaction(() => {
      const activeCodes = PROCESS_CATALOG.map((definition) => definition.code);

      if (pruneRemoved) {
        this.sqlite.run(
          `DELETE FROM operation_option_definitions WHERE operation_code NOT IN (${activeCodes
            .map(() => '?')
            .join(', ')})`,
          activeCodes,
        );
        this.sqlite.run(
          `DELETE FROM operation_definitions WHERE code NOT IN (${activeCodes.map(() => '?').join(', ')})`,
          activeCodes,
        );
      }

      for (const definition of PROCESS_CATALOG) {
        this.sqlite.run(
          `
            INSERT INTO operation_definitions
            (code, name, default_order, detail_mode, allows_multiple_details, detail_label, field_config_json)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (code) DO UPDATE SET
              name = EXCLUDED.name,
              default_order = EXCLUDED.default_order,
              detail_mode = EXCLUDED.detail_mode,
              allows_multiple_details = EXCLUDED.allows_multiple_details,
              detail_label = EXCLUDED.detail_label,
              field_config_json = EXCLUDED.field_config_json
          `,
          [
            definition.code,
            definition.name,
            definition.defaultOrder,
            definition.detailMode,
            definition.allowsMultipleDetails ? 1 : 0,
            definition.detailLabel,
            JSON.stringify(definition.fieldConfig),
          ],
        );

        this.sqlite.run('DELETE FROM operation_option_definitions WHERE operation_code = ?', [
          definition.code,
        ]);

        for (const option of definition.optionCatalog) {
          this.sqlite.run(
            `
              INSERT INTO operation_option_definitions
              (operation_code, option_code, label, sort_order)
              VALUES (?, ?, ?, ?)
            `,
            [option.operationCode, option.optionCode, option.label, option.sortOrder],
          );
        }
      }
    });
  }

  private migrateLegacyFormingOperations() {
    const legacyOperations = this.sqlite.query<
      OperationRow & {
        card_id: string;
      }
    >(
      `
        SELECT
          id,
          card_id,
          operation_code,
          sort_order,
          enabled,
          custom_name,
          department,
          special_characteristic,
          delivery_time,
          other_requirements,
          remark
        FROM card_operations
        WHERE operation_code = 'forming'
      `,
    );

    if (legacyOperations.length === 0) {
      return;
    }

    this.sqlite.transaction(() => {
      for (const operation of legacyOperations) {
        const selectedOptions = this.sqlite.query<SelectedOptionRow>(
          'SELECT card_operation_id, option_code FROM card_operation_selected_options WHERE card_operation_id = ?',
          [operation.id],
        );
        const details = this.sqlite.query<DetailRow>(
          `
            SELECT id, card_operation_id, detail_seq, detail_type, display_text, params_json
            FROM operation_details
            WHERE card_operation_id = ?
            ORDER BY detail_seq ASC
          `,
          [operation.id],
        );

        const hasRolling = selectedOptions.some((option) => option.option_code === 'forming-1');
        const hasForging = selectedOptions.some((option) => option.option_code === 'forming-2');
        const targetCodes =
          hasRolling && hasForging ? ['rolling', 'forging'] : [hasForging ? 'forging' : 'rolling'];

        this.sqlite.run('DELETE FROM card_operation_selected_options WHERE card_operation_id = ?', [operation.id]);
        this.sqlite.run('UPDATE card_operations SET operation_code = ? WHERE id = ?', [
          targetCodes[0],
          operation.id,
        ]);

        if (targetCodes.length > 1) {
          const duplicatedOperationId = randomUUID();
          this.sqlite.run(
            `
              INSERT INTO card_operations
              (id, card_id, operation_code, sort_order, enabled, custom_name, department, special_characteristic, delivery_time, other_requirements, remark)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `,
            [
              duplicatedOperationId,
              operation.card_id,
              targetCodes[1],
              operation.sort_order + 5,
              operation.enabled,
              operation.custom_name,
              operation.department,
              operation.special_characteristic,
              operation.delivery_time,
              operation.other_requirements,
              operation.remark,
            ],
          );

          for (const detail of details) {
            this.sqlite.run(
              `
                INSERT INTO operation_details
                (id, card_operation_id, detail_seq, detail_type, display_text, params_json)
                VALUES (?, ?, ?, ?, ?, ?)
              `,
              [
                randomUUID(),
                duplicatedOperationId,
                detail.detail_seq,
                detail.detail_type,
                detail.display_text,
                detail.params_json,
              ],
            );
          }
        }
      }
    });
  }

  private migrateLegacyCustomOperations() {
    const legacyOperations = this.sqlite.query<
      OperationRow & {
        card_id: string;
      }
    >(
      `
        SELECT
          id,
          card_id,
          operation_code,
          sort_order,
          enabled,
          custom_name,
          department,
          special_characteristic,
          delivery_time,
          other_requirements,
          remark
        FROM card_operations
        WHERE operation_code = 'custom-operation'
      `,
    );

    if (legacyOperations.length === 0) {
      return;
    }

    this.sqlite.transaction(() => {
      for (const operation of legacyOperations) {
        this.sqlite.run(
          'UPDATE card_operations SET operation_code = ?, custom_name = ? WHERE id = ?',
          ['custom-operation-1', operation.custom_name || '自定义工序', operation.id],
        );
      }
    });
  }

  private seedDepartmentOptions() {
    const [{ count }] = this.sqlite.query<{ count: number }>(
      'SELECT COUNT(*) AS count FROM department_options',
    );

    if (count > 0) {
      return;
    }

    const now = new Date().toISOString();
    this.sqlite.transaction(() => {
      DEFAULT_DEPARTMENT_OPTIONS.forEach((label, index) => {
        this.sqlite.run(
          `
            INSERT INTO department_options (id, label, sort_order, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?)
          `,
          [randomUUID(), label, index + 1, now, now],
        );
      });
    });
  }

  private hashPassword(password: string, salt = randomBytes(16).toString('hex')) {
    const hash = scryptSync(password, salt, 64).toString('hex');
    return `${salt}:${hash}`;
  }

  private verifyPassword(password: string, passwordHash: string) {
    const [salt, storedHash] = passwordHash.split(':');
    if (!salt || !storedHash) {
      return false;
    }

    const computedHash = scryptSync(password, salt, 64);
    const storedBuffer = Buffer.from(storedHash, 'hex');
    return storedBuffer.length === computedHash.length && timingSafeEqual(storedBuffer, computedHash);
  }

  private upsertSeedUser(input: {
    username: string;
    displayName: string;
    password: string;
    role: UserRole;
  }) {
    const [existing] = this.sqlite.query<{ id: string }>('SELECT id FROM users WHERE username = ?', [
      input.username,
    ]);

    if (existing) {
      return existing.id;
    }

    const now = new Date().toISOString();
    const id = randomUUID();
    this.sqlite.run(
      `
        INSERT INTO users (id, username, display_name, password_hash, role, is_active, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [
        id,
        input.username,
        input.displayName,
        this.hashPassword(input.password),
        input.role,
        1,
        now,
        now,
      ],
    );
    return id;
  }

  private seedUsers() {
    this.sqlite.transaction(() => {
      this.upsertSeedUser({
        username: 'admin',
        displayName: '系统管理员',
        password: 'admin123',
        role: 'admin',
      });
      this.upsertSeedUser({
        username: 'operator',
        displayName: '工艺编制员',
        password: 'operator123',
        role: 'user',
      });
      this.upsertSeedUser({
        username: 'confirmer',
        displayName: '工艺确认员',
        password: 'confirm123',
        role: 'user',
      });
      this.upsertSeedUser({
        username: 'reviewer',
        displayName: '工艺审核员',
        password: 'review123',
        role: 'user',
      });
      this.upsertSeedUser({
        username: 'approver',
        displayName: '工艺批准员',
        password: 'approve123',
        role: 'user',
      });
    });
  }

  private getUserIdByUsername(username: string) {
    const [row] = this.sqlite.query<{ id: string }>('SELECT id FROM users WHERE username = ?', [username]);
    return row?.id ?? '';
  }

  private ensureUserRole(userId: string, roleCode: WorkflowRole) {
    if (!userId) {
      return;
    }

    const [existing] = this.sqlite.query<{ id: string }>(
      'SELECT id FROM user_roles WHERE user_id = ? AND role_code = ?',
      [userId, roleCode],
    );
    if (existing) {
      return;
    }

    this.sqlite.run(
      `
        INSERT INTO user_roles (id, user_id, role_code, created_at)
        VALUES (?, ?, ?, ?)
      `,
      [randomUUID(), userId, roleCode, new Date().toISOString()],
    );
  }

  private seedUserRoles() {
    this.sqlite.transaction(() => {
      const adminId = this.getUserIdByUsername('admin');
      const operatorId = this.getUserIdByUsername('operator');
      const confirmerId = this.getUserIdByUsername('confirmer');
      const reviewerId = this.getUserIdByUsername('reviewer');
      const approverId = this.getUserIdByUsername('approver');

      WORKFLOW_ROLE_ORDER.forEach((roleCode) => this.ensureUserRole(adminId, roleCode));
      this.ensureUserRole(operatorId, 'prepare');
      this.ensureUserRole(confirmerId, 'confirm');
      this.ensureUserRole(reviewerId, 'review');
      this.ensureUserRole(approverId, 'approve');
    });
  }

  private backfillLegacyWorkflowFields() {
    const fallbackCreatorId = this.getUserIdByUsername('operator') || this.getUserIdByUsername('admin');

    this.sqlite.transaction(() => {
      this.sqlite.run(
        `
          UPDATE process_cards
          SET created_by_user_id = CASE
            WHEN TRIM(created_by_user_id) = '' THEN ?
            ELSE created_by_user_id
          END
        `,
        [fallbackCreatorId],
      );

      this.sqlite.run(
        `
          UPDATE process_cards
          SET status = CASE WHEN TRIM(status) = '' THEN 'draft' ELSE status END,
              current_step = CASE WHEN TRIM(current_step) = '' THEN 'prepare' ELSE current_step END,
              current_handler_user_id = CASE
                WHEN TRIM(current_handler_user_id) = '' THEN created_by_user_id
                ELSE current_handler_user_id
              END,
              version_no = CASE WHEN version_no IS NULL OR version_no <= 0 THEN 1 ELSE version_no END
        `,
      );
    });
  }

  private async seedDemoCard() {
    const [{ count }] = this.sqlite.query<{ count: number }>(
      'SELECT COUNT(*) AS count FROM process_cards',
    );

    if (count > 0) {
      return;
    }

    const users = await this.getUsers();
    const creator = users.find((user) => hasWorkflowRole(user, 'prepare')) ?? users[0];
    if (!creator) {
      return;
    }

    const demo = createDemoProcessCard(await this.getOperationDefinitions());
    demo.confirmedUserId = this.getUserIdByUsername('confirmer');
    demo.reviewedUserId = this.getUserIdByUsername('reviewer');
    demo.approvedUserId = this.getUserIdByUsername('approver');
    await this.saveProcessCard(demo, creator);
  }

  private writeAuditLog(input: {
    category: AuditLogCategory;
    entityType: string;
    entityId?: string;
    action: string;
    actor?: AuthUser | null;
    actorDisplayName?: string;
    targetUserId?: string;
    targetDisplayName?: string;
    summary: string;
    detailText?: string;
    changes?: AuditLogChange[];
    ipAddress?: string;
  }) {
    this.sqlite.run(
      `
        INSERT INTO audit_logs
        (id, category, entity_type, entity_id, action, actor_user_id, actor_display_name, target_user_id, target_display_name, summary, detail_text, changes_json, ip_address, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [
        randomUUID(),
        input.category,
        input.entityType,
        input.entityId ?? '',
        input.action,
        input.actor?.id ?? '',
        input.actor?.displayName ?? input.actorDisplayName ?? '',
        input.targetUserId ?? '',
        input.targetDisplayName ?? '',
        input.summary,
        input.detailText ?? '',
        JSON.stringify(input.changes ?? []),
        input.ipAddress ?? '',
        new Date().toISOString(),
      ],
    );
  }

  private getCardDisplayTitle(card: CardRow) {
    return card.plan_number || card.product_name || card.id;
  }

  private getCardTargetPath(card: CardRow, viewer: AuthUser) {
    return getPermissions(card, viewer).canEdit ? `/cards/${card.id}/edit` : `/cards/${card.id}/print`;
  }

  private getNotificationReadMap(userId: string) {
    const rows = this.sqlite.query<NotificationReadRow>(
      `
        SELECT notification_id
        FROM notification_reads
        WHERE user_id = ?
      `,
      [userId],
    );

    return new Set(rows.map((row) => row.notification_id));
  }

  private migrateLegacyProductionPlanAttachments() {
    if (this.sqlite.listColumns('process_card_attachments').length === 0) {
      return;
    }

    const rows = this.sqlite.query<LegacyProductionPlanAttachmentRow>(
      `
        SELECT a.*, c.plan_number
        FROM process_card_attachments a
        JOIN process_cards c ON c.id = a.card_id
      `,
    );

    for (const row of rows) {
      const [existing] = this.sqlite.query<ProductionPlanDocumentRow>(
        'SELECT * FROM production_plan_documents WHERE plan_number = ?',
        [row.plan_number],
      );
      const documentId = existing?.id ?? row.id;
      if (!existing) {
        this.sqlite.run(
          `
            INSERT INTO production_plan_documents
            (id, plan_number, original_name, stored_name, mime_type, file_size, uploaded_by_user_id, uploaded_by_name, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `,
          [row.id, row.plan_number, row.original_name, row.stored_name, row.mime_type, row.file_size, row.uploaded_by_user_id, row.uploaded_by_name, row.created_at, row.created_at],
        );
      }
      this.sqlite.run(
        `
          INSERT INTO process_card_plan_links (card_id, production_plan_id, created_at)
          VALUES (?, ?, ?)
          ON CONFLICT (card_id) DO NOTHING
        `,
        [row.card_id, documentId, row.created_at],
      );
    }
  }

  private collectRelatedCardIds(cardRows: CardRow[], viewer: AuthUser) {
    const relatedCardIds = new Set<string>();

    if (isAdmin(viewer)) {
      cardRows.forEach((row) => relatedCardIds.add(row.id));
      return relatedCardIds;
    }

    cardRows.forEach((row) => {
      if (row.created_by_user_id === viewer.id) {
        relatedCardIds.add(row.id);
      }
      if (hasWorkflowRole(viewer, 'confirm') && row.confirmed_user_id === viewer.id) {
        relatedCardIds.add(row.id);
      }
      if (hasWorkflowRole(viewer, 'review') && row.reviewed_user_id === viewer.id) {
        relatedCardIds.add(row.id);
      }
      if (hasWorkflowRole(viewer, 'approve') && row.approved_user_id === viewer.id) {
        relatedCardIds.add(row.id);
      }
    });

    return relatedCardIds;
  }

  private buildNotificationItems(
    cardRows: CardRow[],
    viewer: AuthUser,
    readMap: Set<string> = new Set(),
  ): NotificationItem[] {
    const items: NotificationItem[] = [];
    const pushCardNotice = (
      card: CardRow,
      level: NotificationItem['level'],
      type: NotificationItem['type'],
      suffix: string,
      title: string,
      description: string,
      actionLabel: string,
      to?: string,
    ) => {
      const id = `card-${card.id}-${suffix}-${card.updated_at}`;
      items.push({
        id,
        type,
        title,
        description,
        createdAt: card.updated_at,
        level,
        isRead: readMap.has(id),
        actionLabel,
        to: to ?? this.getCardTargetPath(card, viewer),
      });
    };

    for (const card of cardRows) {
      const cardTitle = this.getCardDisplayTitle(card);

      if (
        hasWorkflowRole(viewer, 'prepare') &&
        card.created_by_user_id === viewer.id &&
        card.status === 'draft'
      ) {
        pushCardNotice(card, 'todo', 'todo', 'draft', `${cardTitle} 仍是草稿`, '请尽快补全信息并提交确认。', '继续编制');
      }

      if (
        hasWorkflowRole(viewer, 'prepare') &&
        card.created_by_user_id === viewer.id &&
        card.status === 'rejected_to_prepare'
      ) {
        pushCardNotice(
          card,
          'warning',
          'todo',
          'rejected-to-prepare',
          `${cardTitle} 已退回编制`,
          card.last_return_comment.trim() || '请根据退回意见修改后重新提交。',
          '查看退回内容',
          `/cards/${card.id}/print`,
        );
      }

      if (
        hasWorkflowRole(viewer, 'confirm') &&
        card.current_handler_user_id === viewer.id &&
        (card.status === 'pending_confirm' || card.status === 'rejected_to_confirm')
      ) {
        pushCardNotice(
          card,
          card.status === 'rejected_to_confirm' ? 'warning' : 'todo',
          'todo',
          card.status === 'rejected_to_confirm' ? 'rejected-to-confirm' : 'pending-confirm',
          `${cardTitle} 待你确认`,
          card.status === 'rejected_to_confirm'
            ? card.last_return_comment.trim() || '该工艺卡已回到确认环节，请重新处理。'
            : '请核对内容后提交审核或退回编制。',
          '进入确认',
          card.status === 'rejected_to_confirm' ? `/cards/${card.id}/print` : undefined,
        );
      }

      if (
        hasWorkflowRole(viewer, 'review') &&
        card.current_handler_user_id === viewer.id &&
        (card.status === 'pending_review' || card.status === 'rejected_to_review')
      ) {
        pushCardNotice(
          card,
          card.status === 'rejected_to_review' ? 'warning' : 'todo',
          'todo',
          card.status === 'rejected_to_review' ? 'rejected-to-review' : 'pending-review',
          `${cardTitle} 待你审核`,
          card.status === 'rejected_to_review'
            ? card.last_return_comment.trim() || '该工艺卡已退回审核环节，请重新审阅。'
            : '建议先查看打印版式，再决定通过或驳回。',
          '进入审阅',
          `/cards/${card.id}/print`,
        );
      }

      if (
        hasWorkflowRole(viewer, 'approve') &&
        card.current_handler_user_id === viewer.id &&
        card.status === 'pending_approve'
      ) {
        pushCardNotice(
          card,
          'todo',
          'todo',
          'pending-approve',
          `${cardTitle} 待你批准`,
          '批准通过后工艺卡将锁定，请确认无误后再提交。',
          '进入批准',
          `/cards/${card.id}/print`,
        );
      }
    }

    const recentLogs = this.sqlite.query<AuditLogRow>(
      `
        SELECT *
        FROM audit_logs
        WHERE category = 'approval'
          AND entity_type = 'process_card'
          AND target_user_id = ?
          AND actor_user_id <> ?
        ORDER BY created_at DESC
        LIMIT 10
      `,
      [viewer.id, viewer.id],
    );
    const cardMap = new Map(cardRows.map((card) => [card.id, card]));

    for (const row of recentLogs) {
      const id = `log-${row.id}`;
      const relatedCard = cardMap.get(row.entity_id);
      items.push({
        id,
        type: 'notice',
        title: row.summary,
        description: row.detail_text || `${row.actor_display_name || '系统'} 已将工艺卡提交给你处理。`,
        createdAt: row.created_at,
        level: row.action.startsWith('reject_') || row.action === 'return_prepare' ? 'warning' : 'info',
        isRead: readMap.has(id),
        actionLabel: '查看单据',
        to: relatedCard
          ? (row.action.startsWith('reject_') || row.action === 'return_prepare'
              ? `/cards/${relatedCard.id}/print`
              : this.getCardTargetPath(relatedCard, viewer))
          : '/cards',
      });
    }

    const sortedItems = items.sort((left, right) => {
      if (left.isRead !== right.isRead) {
        return Number(left.isRead) - Number(right.isRead);
      }

      return right.createdAt.localeCompare(left.createdAt);
    });
    const todoItems = sortedItems.filter((item) => item.type === 'todo');
    const noticeItems = sortedItems.filter((item) => item.type === 'notice').slice(0, 12);

    return [...todoItems, ...noticeItems].sort((left, right) => {
      if (left.isRead !== right.isRead) {
        return Number(left.isRead) - Number(right.isRead);
      }

      return right.createdAt.localeCompare(left.createdAt);
    });
  }

  async getNotificationOverview(viewer: AuthUser): Promise<NotificationOverview> {
    const cardRows = this.sqlite.query<CardRow>(
      `
        SELECT *
        FROM process_cards
        ORDER BY updated_at DESC
      `,
    );

    const readMap = this.getNotificationReadMap(viewer.id);
    const items = this.buildNotificationItems(cardRows, viewer, readMap);

    return {
      totalCount: items.length,
      todoCount: items.filter((item) => item.type === 'todo').length,
      unreadCount: items.filter((item) => !item.isRead).length,
      items,
    };
  }

  async markNotificationRead(viewer: AuthUser, notificationId: string) {
    const nowIso = new Date().toISOString();

    this.sqlite.run(
      `
        INSERT INTO notification_reads (user_id, notification_id, read_at)
        VALUES (?, ?, ?)
        ON CONFLICT (user_id, notification_id) DO UPDATE SET
          read_at = excluded.read_at
      `,
      [viewer.id, notificationId, nowIso],
    );

    return this.getNotificationOverview(viewer);
  }

  async markAllNotificationsRead(viewer: AuthUser) {
    const overview = await this.getNotificationOverview(viewer);
    const nowIso = new Date().toISOString();

    for (const item of overview.items.filter((entry) => !entry.isRead)) {
      this.sqlite.run(
        `
          INSERT INTO notification_reads (user_id, notification_id, read_at)
          VALUES (?, ?, ?)
          ON CONFLICT (user_id, notification_id) DO UPDATE SET
            read_at = excluded.read_at
        `,
        [viewer.id, item.id, nowIso],
      );
    }

    return this.getNotificationOverview(viewer);
  }

  async getNextPendingWorkflowTask(viewer: AuthUser, step: 'review' | 'approve', excludeId = '') {
    if (!isAdmin(viewer) && !hasWorkflowRole(viewer, step)) {
      throw new Error(step === 'review' ? '当前账号没有审核权限。' : '当前账号没有批准权限。');
    }

    const status = step === 'review' ? 'pending_review' : 'pending_approve';
    const whereClauses = ['status = ?', 'id <> ?'];
    const params = [status, excludeId];

    if (!isAdmin(viewer)) {
      whereClauses.push('current_handler_user_id = ?');
      params.push(viewer.id);
    }

    const [row] = this.sqlite.query<{ id: string }>(
      `
        SELECT id
        FROM process_cards
        WHERE ${whereClauses.join(' AND ')}
        ORDER BY updated_at ASC, created_at ASC
        LIMIT 1
      `,
      params,
    );

    return { id: row?.id ?? null };
  }

  private snapshotPlan(row: ProductionPlanDocumentRow) {
    this.sqlite.run('INSERT INTO plan_file_history(file_key, document_id, metadata) VALUES(?,?,?) ON CONFLICT(file_key) DO NOTHING',
      [row.stored_name, row.id, JSON.stringify(row)]);
  }

  planHistory(id: string) {
    const current = this.getProductionPlanRecord(id);
    if (!current) throw new Error('计划单不存在。');
    const cards = this.sqlite.query<{file_key:string;id:string;version_no:number;product_name:string;material:string}>(
      `SELECT l.file_key,c.id,c.version_no,c.product_name,c.material FROM process_card_plan_links l
       JOIN process_cards c ON c.id=l.card_id WHERE l.production_plan_id=? ORDER BY c.version_no DESC`, [id]);
    return this.sqlite.query<{metadata:string}>('SELECT metadata FROM plan_file_history WHERE document_id=?',[id])
      .map(row => JSON.parse(row.metadata) as ProductionPlanDocumentRow)
      .sort((a,b)=>b.updated_at.localeCompare(a.updated_at))
      .map(row=>({...this.toProductionPlanAttachment(row,0),createdAt:row.updated_at,
        current:row.stored_name===current.stored_name,cards:cards.filter(c=>c.file_key===row.stored_name)}));
  }

  getPlanFile(key: string): ProductionPlanDocumentRow | null {
    const [row] = this.sqlite.query<{metadata:string}>('SELECT metadata FROM plan_file_history WHERE file_key = ?', [key]);
    return row ? JSON.parse(row.metadata) : null;
  }

  private toProductionPlanAttachment(row: ProductionPlanDocumentRow, linkedCount?: number): ProductionPlanAttachment {
    return {
      fileKey: row.stored_name,
      id: row.id,
      planNumber: row.plan_number,
      fileName: row.original_name,
      mimeType: row.mime_type,
      size: Number(row.file_size),
      uploadedByName: row.uploaded_by_name,
      createdAt: row.created_at,
      linkedCardCount: linkedCount ?? this.countLinkedBusinessCards(row.id),
    };
  }

  private getBusinessCardRootId(cardId: string, cardMap: Map<string, CardRow>) {
    let currentId = cardId;
    const visited = new Set<string>();
    while (currentId && !visited.has(currentId)) {
      visited.add(currentId);
      const sourceId = cardMap.get(currentId)?.source_card_id;
      if (!sourceId || !cardMap.has(sourceId)) {
        return currentId;
      }
      currentId = sourceId;
    }
    return cardId;
  }

  private getProductionPlanCardGroups(productionPlanId: string) {
    const cards = this.sqlite.query<CardRow>('SELECT * FROM process_cards');
    const cardMap = new Map(cards.map((card) => [card.id, card]));
    const links = this.sqlite.query<{ card_id: string; production_plan_id: string }>(
      'SELECT card_id, production_plan_id FROM process_card_plan_links',
    );
    const linkedToPlan = new Set(
      links.filter((link) => link.production_plan_id === productionPlanId).map((link) => link.card_id),
    );
    const groups = new Map<string, CardRow[]>();
    for (const card of cards) {
      if (['voided', 'superseded'].includes(card.status)) {
        linkedToPlan.delete(card.id);
        continue;
      }
      const rootId = this.getBusinessCardRootId(card.id, cardMap);
      groups.set(rootId, [...(groups.get(rootId) || []), card]);
    }
    return { cardMap, groups, linkedToPlan };
  }

  private getLatestCardInGroup(cards: CardRow[]) {
    return [...cards].sort((left, right) =>
      Number(right.version_no) - Number(left.version_no)
      || right.updated_at.localeCompare(left.updated_at),
    )[0];
  }

  private toProductionPlanCardSummary(card: CardRow, businessCardId: string): ProductionPlanCardSummary {
    return {
      id: card.id,
      businessCardId,
      productName: card.product_name,
      material: card.material,
      specification: card.specification,
      versionNo: Number(card.version_no),
      status: card.status,
    };
  }

  private countLinkedBusinessCards(productionPlanId: string) {
    const { cardMap, linkedToPlan } = this.getProductionPlanCardGroups(productionPlanId);
    return new Set([...linkedToPlan].map((cardId) => this.getBusinessCardRootId(cardId, cardMap))).size;
  }

  getProductionPlanCardRelations(productionPlanId: string): ProductionPlanCardRelations {
    const plan = this.getProductionPlanRecord(productionPlanId);
    if (!plan) {
      throw new Error('生产计划单不存在。');
    }
    const { groups, linkedToPlan } = this.getProductionPlanCardGroups(productionPlanId);
    const linked: ProductionPlanCardSummary[] = [];

    for (const [businessCardId, cards] of groups) {
      const latest = this.getLatestCardInGroup(cards.filter(card => linkedToPlan.has(card.id)));
      if (latest) {
        linked.push(this.toProductionPlanCardSummary(latest, businessCardId));
      }
    }

    const sortCards = (left: ProductionPlanCardSummary, right: ProductionPlanCardSummary) =>
      left.productName.localeCompare(right.productName, 'zh-CN') || left.material.localeCompare(right.material, 'zh-CN');
    return { linked: linked.sort(sortCards) };
  }

  getProductionPlanRecord(id: string) {
    const [row] = this.sqlite.query<ProductionPlanDocumentRow>(
      `
        SELECT d.*, COUNT(l.card_id) AS linked_card_count
        FROM production_plan_documents d
        LEFT JOIN process_card_plan_links l ON l.production_plan_id = d.id
        WHERE d.id = ?
        GROUP BY d.id
      `,
      [id],
    );
    return row ?? null;
  }

  getProductionPlanAttachment(id: string) {
    const row = this.getProductionPlanRecord(id);
    return row ? this.toProductionPlanAttachment(row) : null;
  }

  getProductionPlanForCard(cardId: string) {
    const [link] = this.sqlite.query<{file_key:string}>('SELECT file_key FROM process_card_plan_links WHERE card_id = ?', [cardId]);
    const row = link && this.getPlanFile(link.file_key);
    return row ? this.toProductionPlanAttachment(row,1) : null;
  }

  listProductionPlans(keyword = '') {
    const normalizedKeyword = keyword.trim();
    const rows = this.sqlite.query<ProductionPlanDocumentRow>(
      `
        SELECT d.*, COUNT(l.card_id) AS linked_card_count
        FROM production_plan_documents d
        LEFT JOIN process_card_plan_links l ON l.production_plan_id = d.id
        ${normalizedKeyword ? 'WHERE d.plan_number LIKE ? OR d.original_name LIKE ?' : ''}
        GROUP BY d.id
        ORDER BY d.updated_at DESC
      `,
      normalizedKeyword ? [`%${normalizedKeyword}%`, `%${normalizedKeyword}%`] : [],
    );
    const cards = this.sqlite.query<CardRow>('SELECT id, source_card_id, status FROM process_cards');
    const cardMap = new Map(cards.map((card) => [card.id, card]));
    const links = this.sqlite.query<{ card_id: string; production_plan_id: string }>(
      'SELECT card_id, production_plan_id FROM process_card_plan_links',
    );
    const counts = new Map<string, Set<string>>();
    for (const link of links) {
      if (['voided', 'superseded'].includes(cardMap.get(link.card_id)?.status ?? '')) continue;
      const roots = counts.get(link.production_plan_id) ?? new Set<string>();
      roots.add(this.getBusinessCardRootId(link.card_id, cardMap));
      counts.set(link.production_plan_id, roots);
    }
    return rows.map((row) => this.toProductionPlanAttachment(row, counts.get(row.id)?.size ?? 0));
  }

  matchProductionPlan(planNumber: string) {
    const [row] = this.sqlite.query<ProductionPlanDocumentRow>(
      `
        SELECT d.*, COUNT(l.card_id) AS linked_card_count
        FROM production_plan_documents d
        LEFT JOIN process_card_plan_links l ON l.production_plan_id = d.id
        WHERE d.plan_number = ?
        GROUP BY d.id
      `,
      [planNumber.trim()],
    );
    return row ? this.toProductionPlanAttachment(row) : null;
  }

  async saveProductionPlanAttachment(
    input: { id: string; planNumber: string; originalName: string; storedName: string; mimeType: string; size: number },
    actor: AuthUser,
    ipAddress = '',
  ) {
    if (!isAdmin(actor) && !hasWorkflowRole(actor, 'prepare')) {
      throw new Error('当前账号没有维护生产计划单附件的权限。');
    }
    const planNumber = input.planNumber.trim();
    if (!planNumber) {
      throw new Error('计划单号不能为空。');
    }
    const [sameNumber] = this.sqlite.query<ProductionPlanDocumentRow>(
      'SELECT * FROM production_plan_documents WHERE plan_number = ?',
      [planNumber],
    );
    if (sameNumber && sameNumber.id !== input.id) {
      throw new Error('该计划单号已经上传，请在原记录中替换附件。');
    }
    const previous = this.getProductionPlanRecord(input.id);
    if (previous && previous.plan_number !== planNumber && Number(previous.linked_card_count)) {
      throw new Error('已关联工艺卡的计划单不能更换单号。');
    }
    const now = new Date().toISOString();
    this.sqlite.transaction(() => {
      this.sqlite.run(
        `
          INSERT INTO production_plan_documents
          (id, plan_number, original_name, stored_name, mime_type, file_size, uploaded_by_user_id, uploaded_by_name, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (id) DO UPDATE SET
            plan_number = excluded.plan_number,
            original_name = excluded.original_name,
            stored_name = excluded.stored_name,
            mime_type = excluded.mime_type,
            file_size = excluded.file_size,
            uploaded_by_user_id = excluded.uploaded_by_user_id,
            uploaded_by_name = excluded.uploaded_by_name,
            updated_at = excluded.updated_at
        `,
        [input.id, planNumber, input.originalName, input.storedName, input.mimeType, input.size, actor.id, actor.displayName, now, now],
      );
      this.snapshotPlan(this.getProductionPlanRecord(input.id)!);
      this.writeAuditLog({
        category: 'process_card',
        entityType: 'production_plan',
        entityId: input.id,
        action: previous ? 'replace_production_plan' : 'upload_production_plan',
        actor,
        summary: `${previous ? '替换' : '上传'}生产计划单：${planNumber}`,
        detailText: input.originalName,
        changes: [{ field: '生产计划单', before: previous?.original_name ?? '-', after: input.originalName }],
        ipAddress,
      });
    });
    await this.sqlite.persist();
    return {
      item: this.getProductionPlanAttachment(input.id),
    };
  }


  async deleteProductionPlanAttachment(id: string, actor: AuthUser, ipAddress = '') {
    if (!isAdmin(actor) && !hasWorkflowRole(actor, 'prepare')) {
      throw new Error('当前账号没有维护生产计划单附件的权限。');
    }
    const previous = this.getProductionPlanRecord(id);
    if (!previous) {
      return { success: true, storedName: '' };
    }
    if (Number(previous.linked_card_count ?? 0) > 0) {
      throw new Error('该计划单已经关联工艺卡，请先取消关联后再删除。');
    }

    this.sqlite.transaction(() => {
      this.sqlite.run('DELETE FROM production_plan_documents WHERE id = ?', [id]);
      this.writeAuditLog({
        category: 'process_card',
        entityType: 'production_plan',
        entityId: id,
        action: 'delete_production_plan',
        actor,
        summary: `删除生产计划单：${previous.plan_number}`,
        detailText: previous.original_name,
        changes: [{ field: '生产计划单', before: previous.original_name, after: '-' }],
        ipAddress,
      });
    });
    await this.sqlite.persist();
    return { success: true, storedName: previous.stored_name };
  }

  async listAuditLogs(filters: AuditLogFilters): Promise<AuditLogEntry[]> {
    const parsed = auditLogFiltersSchema.parse(filters);
    const whereClauses = ['1 = 1'];
    const params: string[] = [];

    if (parsed.category?.trim()) {
      whereClauses.push('category = ?');
      params.push(parsed.category.trim());
    }

    if (parsed.actorUserId?.trim()) {
      whereClauses.push('actor_user_id = ?');
      params.push(parsed.actorUserId.trim());
    }

    if (parsed.keyword?.trim()) {
      whereClauses.push('(summary LIKE ? OR detail_text LIKE ? OR target_display_name LIKE ? OR actor_display_name LIKE ?)');
      params.push(
        `%${parsed.keyword.trim()}%`,
        `%${parsed.keyword.trim()}%`,
        `%${parsed.keyword.trim()}%`,
        `%${parsed.keyword.trim()}%`,
      );
    }

    const rows = this.sqlite.query<AuditLogRow>(
      `
        SELECT *
        FROM audit_logs
        WHERE ${whereClauses.join(' AND ')}
        ORDER BY created_at DESC
        LIMIT 300
      `,
      params,
    );

    return rows.map(toAuditLog);
  }

  async getDashboardOverview(viewer: AuthUser): Promise<DashboardOverview> {
    const cardRows = this.sqlite.query<CardRow>(
      `
        SELECT *
        FROM process_cards
        ORDER BY created_at DESC
      `,
    );

    const now = dayjs();
    const todayStart = now.startOf('day');
    const weekStart = now.startOf('isoWeek');
    const monthStart = now.startOf('month');
    const yearStart = now.startOf('year');

    const countCreatedSince = (start: dayjs.Dayjs) =>
      cardRows.filter((row) => dayjs(row.created_at).isAfter(start) || dayjs(row.created_at).isSame(start)).length;

    const tasks: DashboardTaskSummary = {
      draftCount: hasWorkflowRole(viewer, 'prepare') || isAdmin(viewer)
        ? cardRows.filter(
            (row) =>
              row.created_by_user_id === viewer.id &&
              row.status === 'draft',
          ).length
        : 0,
      pendingConfirmCount: hasWorkflowRole(viewer, 'confirm') || isAdmin(viewer)
        ? cardRows.filter(
            (row) =>
              row.current_handler_user_id === viewer.id &&
              row.status === 'pending_confirm',
          ).length
        : 0,
      pendingReviewCount: hasWorkflowRole(viewer, 'review') || isAdmin(viewer)
        ? cardRows.filter(
            (row) =>
              row.current_handler_user_id === viewer.id &&
              row.status === 'pending_review',
          ).length
        : 0,
      pendingApproveCount: hasWorkflowRole(viewer, 'approve') || isAdmin(viewer)
        ? cardRows.filter(
            (row) => row.current_handler_user_id === viewer.id && row.status === 'pending_approve',
          ).length
        : 0,
      returnedPrepareCount: hasWorkflowRole(viewer, 'prepare') || isAdmin(viewer)
        ? cardRows.filter(
            (row) =>
              row.status === 'rejected_to_prepare' &&
              row.created_by_user_id === viewer.id &&
              row.current_handler_user_id === viewer.id,
          ).length
        : 0,
      returnedConfirmCount: hasWorkflowRole(viewer, 'confirm') || isAdmin(viewer)
        ? cardRows.filter(
            (row) =>
              row.status === 'rejected_to_confirm' &&
              row.confirmed_user_id === viewer.id &&
              row.current_handler_user_id === viewer.id,
          ).length
        : 0,
      returnedReviewCount: hasWorkflowRole(viewer, 'review') || isAdmin(viewer)
        ? cardRows.filter(
            (row) =>
              row.status === 'rejected_to_review' &&
              row.reviewed_user_id === viewer.id &&
              row.current_handler_user_id === viewer.id,
          ).length
        : 0,
      returnedCount: 0,
      totalPendingCount: 0,
    };
    tasks.returnedCount =
      tasks.returnedPrepareCount + tasks.returnedConfirmCount + tasks.returnedReviewCount;
    tasks.totalPendingCount =
      tasks.draftCount +
      tasks.pendingConfirmCount +
      tasks.pendingReviewCount +
      tasks.pendingApproveCount +
      tasks.returnedCount;

    const stats: DashboardStatSummary = {
      todayCreated: countCreatedSince(todayStart),
      weekCreated: countCreatedSince(weekStart),
      monthCreated: countCreatedSince(monthStart),
      yearCreated: countCreatedSince(yearStart),
      approvedCount: cardRows.filter((row) => row.status === 'approved').length,
      voidedCount: cardRows.filter((row) => row.status === 'voided').length,
    };

    const trend: DashboardTrendPoint[] = Array.from({ length: 7 }, (_, index) => {
      const current = now.startOf('day').subtract(6 - index, 'day');
      const next = current.add(1, 'day');
      return {
        label: current.format('MM-DD'),
        value: cardRows.filter((row) => {
          const createdAt = dayjs(row.created_at);
          return (createdAt.isAfter(current) || createdAt.isSame(current)) && createdAt.isBefore(next);
        }).length,
      };
    });

    const buildPeriodTrend = (
      count: number,
      unit: 'week' | 'month' | 'year',
      labelFormat: string,
    ): DashboardTrendPoint[] =>
      Array.from({ length: count }, (_, index) => {
        const current = now.startOf(unit === 'week' ? 'isoWeek' : unit).subtract(count - 1 - index, unit);
        const next = current.add(1, unit);
        return {
          label: unit === 'week' ? `${current.format('MM-DD')}周` : current.format(labelFormat),
          value: cardRows.filter((row) => {
            const createdAt = dayjs(row.created_at);
            return (createdAt.isAfter(current) || createdAt.isSame(current)) && createdAt.isBefore(next);
          }).length,
        };
      });

    const trends = {
      day: trend,
      week: buildPeriodTrend(8, 'week', 'MM-DD'),
      month: buildPeriodTrend(12, 'month', 'YYYY-MM'),
      year: buildPeriodTrend(5, 'year', 'YYYY'),
    };

    const statusDistribution: DashboardDistributionItem[] = [
      { label: '草稿', value: cardRows.filter((row) => row.status === 'draft').length },
      {
        label: '待确认',
        value: cardRows.filter((row) => row.status === 'pending_confirm' || row.status === 'rejected_to_confirm').length,
      },
      {
        label: '待审核',
        value: cardRows.filter((row) => row.status === 'pending_review' || row.status === 'rejected_to_review').length,
      },
      { label: '待批准', value: cardRows.filter((row) => row.status === 'pending_approve').length },
      { label: '已批准', value: cardRows.filter((row) => row.status === 'approved').length },
      { label: '已作废', value: cardRows.filter((row) => row.status === 'voided').length },
    ];

    const relatedCardIds = this.collectRelatedCardIds(cardRows, viewer);
    const notificationReadMap = this.getNotificationReadMap(viewer.id);
    const notifications = this.buildNotificationItems(cardRows, viewer, notificationReadMap);

    const recentActivities: DashboardActivityItem[] =
      relatedCardIds.size === 0
        ? []
        : this.sqlite
            .query<AuditLogRow>(
        `
          SELECT *
          FROM audit_logs
          WHERE category IN ('process_card', 'approval')
            AND entity_type = 'process_card'
            AND entity_id IN (${Array.from({ length: relatedCardIds.size }, () => '?').join(', ')})
          ORDER BY created_at DESC
          LIMIT 8
        `,
        [...relatedCardIds],
      )
      .map((row) => ({
        id: row.id,
        category: row.category,
        entityId: row.entity_id,
        title: row.summary,
        actorDisplayName: row.actor_display_name || '系统',
        createdAt: row.created_at,
        statusLabel:
          row.category === 'approval'
            ? '审批流转'
            : row.action === 'create'
              ? '新建'
              : row.action === 'update'
                ? '编辑'
                : row.action === 'delete'
                  ? '删除'
                  : row.action === 'void'
                    ? '作废'
                    : row.action === 'force_delete'
                      ? '强制删除'
                      : '动态',
      }));

    return {
      tasks,
      stats,
      trend,
      trends,
      statusDistribution: statusDistribution.filter((item) => item.value > 0),
      recentActivities,
      notifications,
      notificationCount: notifications.filter((item) => item.type === 'todo' && !item.isRead).length,
    };
  }

  async getOperationDefinitions(): Promise<OperationDefinition[]> {
    const definitionRows = this.sqlite.query<DefinitionRow>(
      `
        SELECT code, name, default_order, detail_mode, allows_multiple_details, detail_label, field_config_json
        FROM operation_definitions
        ORDER BY default_order ASC
      `,
    );

    const optionRows = this.sqlite.query<OptionRow>(
      `
        SELECT operation_code, option_code, label, sort_order
        FROM operation_option_definitions
        ORDER BY operation_code ASC, sort_order ASC
      `,
    );

    return definitionRows.map((row) => toDefinition(row, optionRows));
  }

  async getDepartmentOptions(): Promise<DepartmentOption[]> {
    const rows = this.sqlite.query<DepartmentOptionRow>(
      `
        SELECT id, label, sort_order
        FROM department_options
        ORDER BY sort_order ASC, created_at ASC
      `,
    );
    return rows.map(toDepartmentOption);
  }

  async saveDepartmentOptions(input: DepartmentOption[], actor?: AuthUser, ipAddress = '') {
    const items = departmentOptionListSchema.parse(input);
    const now = new Date().toISOString();
    const before = await this.getDepartmentOptions();

    this.sqlite.transaction(() => {
      this.sqlite.run('DELETE FROM department_options');

      items
        .map((item, index) => ({
          id: item.id || randomUUID(),
          label: item.label.trim(),
          sortOrder: index + 1,
        }))
        .forEach((item) => {
          this.sqlite.run(
            `
              INSERT INTO department_options (id, label, sort_order, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?)
            `,
            [item.id, item.label, item.sortOrder, now, now],
          );
        });

      if (actor) {
        const changes: AuditLogChange[] = [];
        compareAuditField(
          changes,
          '生产部门字典',
          before.map((item) => item.label).join(' / '),
          items.map((item) => item.label.trim()).filter(Boolean).join(' / '),
        );
        this.writeAuditLog({
          category: 'dictionary',
          entityType: 'department_options',
          action: 'update',
          actor,
          summary: '更新生产部门字典',
          detailText: '保存了生产部门下拉配置。',
          changes,
          ipAddress,
        });
      }
    });

    await this.sqlite.persist();
    return this.getDepartmentOptions();
  }

  listHeatTreatmentRecipes(filters: {
    keyword?: string;
    material?: string;
    standardNo?: string;
    includeInactive?: boolean;
  } = {}): HeatTreatmentRecipe[] {
    const conditions: string[] = [];
    const parameters: Array<string | number> = [];
    const addLike = (columns: string[], value?: string) => {
      const keywords = value?.trim().toLowerCase().split(/\s+/).filter(Boolean) ?? [];
      if (keywords.length === 0) {
        return;
      }
      keywords.forEach((keyword) => {
        conditions.push(`(${columns.map((column) => `LOWER(${column}) LIKE ?`).join(' OR ')})`);
        columns.forEach(() => parameters.push(`%${keyword}%`));
      });
    };

    if (!filters.includeInactive) {
      conditions.push('is_active = 1');
    }
    addLike(
      ['standard_no', 'standard_name', 'material_code', 'material_grade', 'material_alias', 'group_name', 'category', 'library_json'],
      filters.keyword,
    );
    addLike(['material_code', 'material_grade', 'material_alias'], filters.material);
    addLike(['standard_no'], filters.standardNo);

    const rows = this.sqlite.query<HeatTreatmentRecipeRow>(
      `
        SELECT *
        FROM heat_treatment_recipes
        ${conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''}
        ORDER BY standard_no ASC, standard_version DESC, material_grade ASC, material_code ASC, group_name ASC, source_row ASC
      `,
      parameters,
    );
    return rows.map(toHeatTreatmentRecipe);
  }

  async replaceHeatTreatmentRecipes(
    imported: ImportedHeatTreatmentRecipe[],
    actor: AuthUser,
    ipAddress = '',
  ): Promise<HeatTreatmentImportSummary> {
    const now = new Date().toISOString();
    const beforeCount = this.sqlite.query<{ count: number }>(
      'SELECT COUNT(*) AS count FROM heat_treatment_recipes',
    )[0]?.count ?? 0;

    const fingerprint = (item: ImportedHeatTreatmentRecipe) => JSON.stringify([
      item.standardNo, item.standardVersion, item.standardName, item.category,
      item.materialCode, item.materialGrade, item.materialAlias, item.groupName,
      item.applicability, item.note, item.performanceSummary, item.steps,
    ]);
    const known = new Set(this.listHeatTreatmentRecipes({ includeInactive: true })
      .filter((item) => item.library.sourceType === 'reference').map(fingerprint));
    let added = 0;
    this.sqlite.transaction(() => {
      imported.forEach((item) => {
        const key = fingerprint(item);
        if (known.has(key)) return;
        known.add(key);
        added += 1;
        this.sqlite.run(
          `
            INSERT INTO heat_treatment_recipes
            (id, standard_no, standard_version, standard_name, category, material_code, material_grade, material_alias,
             group_name, applicability, note, performance_summary, steps_json, is_active, source_row, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `,
          [
            randomUUID(),
            item.standardNo,
            item.standardVersion,
            item.standardName,
            item.category,
            item.materialCode,
            item.materialGrade,
            item.materialAlias,
            item.groupName,
            item.applicability,
            item.note,
            item.performanceSummary,
            JSON.stringify(item.steps),
            1,
            item.sourceRow,
            now,
            now,
          ],
        );
      });

      this.writeAuditLog({
        category: 'dictionary',
        entityType: 'heat_treatment_recipes',
        action: 'import',
        actor,
        summary: '导入热处理标准工艺字典',
        detailText: `原有 ${beforeCount} 条，追加 ${added} 条，跳过重复 ${imported.length - added} 条。`,
        changes: [{ field: '热处理标准工艺数量', before: String(beforeCount), after: String(Number(beforeCount) + added) }],
        ipAddress,
      });
    });

    await this.sqlite.persist();
    const materials = new Set(
      imported.map((item) => item.materialGrade || item.materialCode || item.materialAlias).filter(Boolean),
    );
    return {
      importedCount: added,
      standardCount: new Set(imported.map((item) => `${item.standardNo}|${item.standardVersion}`)).size,
      materialCount: materials.size,
      skippedCount: imported.length - added,
    };
  }

  async updateHeatTreatmentRecipe(
    id: string,
    input: HeatTreatmentRecipeUpdateRequest,
    actor: AuthUser,
    ipAddress = '',
  ) {
    const item = heatTreatmentRecipeUpdateSchema.parse(input);
    if (!(item.materialCode || item.materialGrade || item.materialAlias)) {
      throw new Error('至少填写一个材料标识。');
    }
    if (item.library.sourceType === 'reference' && !item.standardNo && !item.library.sourceReference) {
      throw new Error('参考资料需要填写标准号或书名/来源。');
    }
    const before = this.listHeatTreatmentRecipes({ includeInactive: true }).find((recipe) => recipe.id === id);
    if (id && !before) {
      throw new Error('热处理标准工艺不存在。');
    }
    if (before?.library.sourceType === 'reference') {
      throw new Error('标准/书本资料不可修改，请复制为企业工艺后编辑。');
    }
    if (before && item.library.sourceType !== before.library.sourceType) {
      throw new Error('已有工艺的来源类型不可更改。');
    }
    if (before && before.library.revision !== item.library.revision) {
      throw new Error('此工艺已被其他人修改，请刷新后再保存。');
    }
    const source = item.library.sourceRecipeId
      ? this.listHeatTreatmentRecipes({ includeInactive: true }).find((recipe) => recipe.id === item.library.sourceRecipeId)
      : null;
    if (!before && item.library.sourceRecipeId && (!source || source.library.revision !== item.library.sourceRevision)) {
      throw new Error('来源工艺已变化，请重新复制最新版本。');
    }
    id = id || randomUUID();
    const library = { ...item.library, revision: before ? before.library.revision + 1 : 1,
      sourceRecipeId: before?.library.sourceRecipeId ?? item.library.sourceRecipeId,
      sourceRevision: before?.library.sourceRevision ?? item.library.sourceRevision };
    const now = new Date().toISOString();
    this.sqlite.transaction(() => {
      if (before) {
        this.sqlite.run(`INSERT INTO heat_treatment_recipe_versions
          (recipe_id, revision, snapshot_json, changed_by, created_at) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT (recipe_id, revision) DO NOTHING`,
          [id, before.library.revision, JSON.stringify(before), '历史版本', before.updatedAt]);
      } else {
        this.sqlite.run('INSERT INTO heat_treatment_recipes (id, created_at, updated_at) VALUES (?, ?, ?)', [id, now, now]);
      }
      this.sqlite.run(
        `
          UPDATE heat_treatment_recipes
          SET standard_no = ?, standard_version = ?, standard_name = ?, category = ?, material_code = ?, material_grade = ?,
              material_alias = ?, group_name = ?, applicability = ?, note = ?, performance_summary = ?, steps_json = ?,
              is_active = ?, updated_at = ?, library_json = ?
          WHERE id = ?
        `,
        [
          item.standardNo,
          item.standardVersion,
          item.standardName,
          item.category,
          item.materialCode,
          item.materialGrade,
          item.materialAlias,
          item.groupName,
          item.applicability,
          item.note,
          item.performanceSummary,
          JSON.stringify(item.steps),
          item.isActive ? 1 : 0,
          now,
          JSON.stringify(library),
          id,
        ],
      );
      this.writeAuditLog({
        category: 'dictionary',
        entityType: 'heat_treatment_recipes',
        entityId: id,
        action: 'update',
        actor,
        summary: `更新热处理标准工艺：${item.materialGrade || item.materialCode || item.materialAlias}`,
        detailText: `${item.standardNo} ${item.standardVersion}；${item.groupName || '无组别'}`,
        changes: [
          { field: '版本及原因', before: String(before?.library.revision ?? 0), after: `V${library.revision} ${library.changeReason}` },
          { field: '启用状态', before: before?.isActive ? '启用' : '停用', after: item.isActive ? '启用' : '停用' },
          { field: '工艺步骤', before: before?.steps.map((step) => `${step.stepType}:${step.processText}`).join('；') ?? '', after: item.steps.map((step) => `${step.stepType}:${step.processText}`).join('；') },
        ],
        ipAddress,
      });
      const snapshot = this.listHeatTreatmentRecipes({ includeInactive: true }).find((recipe) => recipe.id === id);
      this.sqlite.run(`INSERT INTO heat_treatment_recipe_versions
        (recipe_id, revision, snapshot_json, changed_by, created_at) VALUES (?, ?, ?, ?, ?)`,
        [id, library.revision, JSON.stringify(snapshot), actor.displayName, now]);
    });
    await this.sqlite.persist();
    return this.listHeatTreatmentRecipes({ includeInactive: true }).find((recipe) => recipe.id === id) ?? null;
  }

  getHeatTreatmentRecipeVersions(id: string) {
    const versions = this.sqlite.query<{ snapshot_json: string; changed_by: string; created_at: string }>(
      'SELECT snapshot_json, changed_by, created_at FROM heat_treatment_recipe_versions WHERE recipe_id = ? ORDER BY revision DESC', [id],
    ).map((row) => ({ item: JSON.parse(row.snapshot_json) as HeatTreatmentRecipe, changedBy: row.changed_by, createdAt: row.created_at }));
    if (versions.length) return versions;
    const current = this.listHeatTreatmentRecipes({ includeInactive: true }).find((item) => item.id === id);
    return current ? [{ item: current, changedBy: '初始资料', createdAt: current.createdAt }] : [];
  }

  async setHeatTreatmentRecipeActive(id: string, active: boolean, actor: AuthUser, ipAddress = '') {
    const before = this.listHeatTreatmentRecipes({ includeInactive: true }).find((item) => item.id === id);
    if (!before) throw new Error('工艺不存在。');
    this.sqlite.transaction(() => {
      this.sqlite.run('UPDATE heat_treatment_recipes SET is_active = ?, updated_at = ? WHERE id = ?',
        [active ? 1 : 0, new Date().toISOString(), id]);
      this.writeAuditLog({ category: 'dictionary', entityType: 'heat_treatment_recipes', entityId: id,
        action: 'set_active', actor, summary: `${active ? '启用' : '停用'}热处理工艺：${before.library.name}`,
        changes: [{ field: '使用状态', before: before.isActive ? '启用' : '停用', after: active ? '启用' : '停用' }], ipAddress });
    });
    await this.sqlite.persist();
    return { success: true };
  }

  async getUsers(): Promise<UserSummary[]> {
    const rows = this.sqlite.query<UserRow>(
      `
        SELECT
          u.id,
          u.username,
          u.display_name,
          u.role,
          u.is_active,
          GROUP_CONCAT(ur.role_code) AS workflow_roles
        FROM users u
        LEFT JOIN user_roles ur ON ur.user_id = u.id
        WHERE u.is_active = 1
        GROUP BY u.id
        ORDER BY CASE WHEN u.role = 'admin' THEN 0 ELSE 1 END, u.username ASC
      `,
    );

    return rows.map(toUserSummary);
  }

  async getUserAccounts(): Promise<UserAccount[]> {
    const rows = this.sqlite.query<UserRow>(
      `
        SELECT
          u.id,
          u.username,
          u.display_name,
          u.role,
          u.is_active,
          u.created_at,
          u.updated_at,
          GROUP_CONCAT(ur.role_code) AS workflow_roles
        FROM users u
        LEFT JOIN user_roles ur ON ur.user_id = u.id
        GROUP BY u.id
        ORDER BY CASE WHEN u.role = 'admin' THEN 0 ELSE 1 END, u.username ASC
      `,
    );

    return rows.map(toUserAccount);
  }

  private replaceUserWorkflowRoles(userId: string, workflowRoles: WorkflowRole[]) {
    this.sqlite.run('DELETE FROM user_roles WHERE user_id = ?', [userId]);
    workflowRoles.forEach((roleCode) => {
      this.sqlite.run(
        'INSERT INTO user_roles (id, user_id, role_code, created_at) VALUES (?, ?, ?, ?)',
        [randomUUID(), userId, roleCode, new Date().toISOString()],
      );
    });
  }

  async createUserAccount(input: UserAccountCreateRequest, actor: AuthUser, ipAddress = '') {
    const payload = userAccountCreateSchema.parse(input);
    const now = new Date().toISOString();
    const userId = randomUUID();
    const username = payload.username.trim().toLowerCase();

    const [existing] = this.sqlite.query<{ id: string }>('SELECT id FROM users WHERE username = ?', [username]);
    if (existing) {
      throw new Error('登录账号已存在，请更换用户名。');
    }

    this.sqlite.transaction(() => {
      this.sqlite.run(
        `
          INSERT INTO users (id, username, display_name, password_hash, role, is_active, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
          userId,
          username,
          payload.displayName.trim(),
          this.hashPassword(payload.password),
          payload.role,
          payload.isActive ? 1 : 0,
          now,
          now,
        ],
      );
      this.replaceUserWorkflowRoles(userId, payload.workflowRoles);
      this.writeAuditLog({
        category: 'user',
        entityType: 'user',
        entityId: userId,
        action: 'create',
        actor,
        targetUserId: userId,
        targetDisplayName: payload.displayName.trim(),
        summary: `新增账号：${payload.displayName.trim()}（${username}）`,
        detailText: `角色：${payload.role}；流程角色：${payload.workflowRoles.join(' / ') || '无'}；状态：${payload.isActive ? '启用' : '停用'}`,
        ipAddress,
      });
    });

    await this.sqlite.persist();
    return this.getUserAccounts();
  }

  async updateUserAccount(id: string, input: UserAccountUpdateRequest, actor: AuthUser, ipAddress = '') {
    const payload = userAccountUpdateSchema.parse(input);
    const [existing] = this.sqlite.query<UserRow>(
      `
        SELECT
          u.id,
          u.username,
          u.display_name,
          u.role,
          u.is_active,
          u.created_at,
          u.updated_at,
          GROUP_CONCAT(ur.role_code) AS workflow_roles
        FROM users u
        LEFT JOIN user_roles ur ON ur.user_id = u.id
        WHERE u.id = ?
        GROUP BY u.id
      `,
      [id],
    );

    if (!existing) {
      throw new Error('账号不存在。');
    }

    const changes: AuditLogChange[] = [];
    compareAuditField(changes, '显示名称', existing.display_name, payload.displayName);
    compareAuditField(changes, '系统角色', existing.role, payload.role);
    compareAuditField(
      changes,
      '流程角色',
      parseWorkflowRoles(existing.workflow_roles).join(' / '),
      payload.workflowRoles.join(' / '),
    );

    this.sqlite.transaction(() => {
      this.sqlite.run(
        'UPDATE users SET display_name = ?, role = ?, updated_at = ? WHERE id = ?',
        [payload.displayName.trim(), payload.role, new Date().toISOString(), id],
      );
      this.replaceUserWorkflowRoles(id, payload.workflowRoles);
      this.writeAuditLog({
        category: 'user',
        entityType: 'user',
        entityId: id,
        action: 'update',
        actor,
        targetUserId: id,
        targetDisplayName: payload.displayName.trim(),
        summary: `更新账号：${payload.displayName.trim()}（${existing.username}）`,
        detailText: changes.length > 0 ? '更新了账号信息与角色分配。' : '保存账号信息，无字段变化。',
        changes,
        ipAddress,
      });
    });

    await this.sqlite.persist();
    return this.getUserAccounts();
  }

  async resetUserPassword(id: string, input: UserPasswordResetRequest, actor: AuthUser, ipAddress = '') {
    const payload = userPasswordResetSchema.parse(input);
    const [existing] = this.sqlite.query<UserRow>('SELECT id, username, display_name, role, is_active FROM users WHERE id = ?', [id]);
    if (!existing) {
      throw new Error('账号不存在。');
    }

    this.sqlite.transaction(() => {
      this.sqlite.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', [
        this.hashPassword(payload.password),
        new Date().toISOString(),
        id,
      ]);
      this.sqlite.run('DELETE FROM sessions WHERE user_id = ?', [id]);
      this.writeAuditLog({
        category: 'user',
        entityType: 'user',
        entityId: id,
        action: 'reset_password',
        actor,
        targetUserId: id,
        targetDisplayName: existing.display_name,
        summary: `重置密码：${existing.display_name}（${existing.username}）`,
        detailText: '管理员重置了登录密码。',
        ipAddress,
      });
    });

    await this.sqlite.persist();
    return { success: true };
  }

  async changeOwnPassword(input: UserOwnPasswordChangeRequest, actor: AuthUser, ipAddress = '') {
    const payload = userOwnPasswordChangeSchema.parse(input);

    if (payload.currentPassword === payload.newPassword) {
      throw new Error('新密码不能和当前密码相同。');
    }

    const [existing] = this.sqlite.query<UserRow>(
      'SELECT id, username, display_name, password_hash, role, is_active FROM users WHERE id = ?',
      [actor.id],
    );

    if (!existing?.password_hash) {
      throw new Error('账号不存在。');
    }

    if (!existing.is_active) {
      throw new Error('账号已停用，不能修改密码。');
    }

    if (!this.verifyPassword(payload.currentPassword, existing.password_hash)) {
      throw new Error('当前密码不正确，请重新输入。');
    }

    this.sqlite.transaction(() => {
      this.sqlite.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', [
        this.hashPassword(payload.newPassword),
        new Date().toISOString(),
        actor.id,
      ]);
      this.sqlite.run('DELETE FROM sessions WHERE user_id = ?', [actor.id]);
      this.writeAuditLog({
        category: 'user',
        entityType: 'user',
        entityId: actor.id,
        action: 'change_own_password',
        actor,
        targetUserId: actor.id,
        targetDisplayName: existing.display_name,
        summary: `用户修改密码：${existing.display_name}（${existing.username}）`,
        detailText: '用户修改了自己的登录密码。',
        ipAddress,
      });
    });

    await this.sqlite.persist();
    return { success: true };
  }

  async setUserActive(id: string, isActive: boolean, actor: AuthUser, ipAddress = '') {
    const payload = userActiveToggleSchema.parse({ isActive });
    const [existing] = this.sqlite.query<UserRow>('SELECT id, username, display_name, role, is_active FROM users WHERE id = ?', [id]);
    if (!existing) {
      throw new Error('账号不存在。');
    }

    if (existing.username === 'admin' && !payload.isActive) {
      throw new Error('默认管理员账号不能被停用。');
    }

    this.sqlite.transaction(() => {
      this.sqlite.run('UPDATE users SET is_active = ?, updated_at = ? WHERE id = ?', [
        payload.isActive ? 1 : 0,
        new Date().toISOString(),
        id,
      ]);

      if (!payload.isActive) {
        this.sqlite.run('DELETE FROM sessions WHERE user_id = ?', [id]);
      }

      this.writeAuditLog({
        category: 'user',
        entityType: 'user',
        entityId: id,
        action: payload.isActive ? 'enable' : 'disable',
        actor,
        targetUserId: id,
        targetDisplayName: existing.display_name,
        summary: `${payload.isActive ? '启用' : '停用'}账号：${existing.display_name}（${existing.username}）`,
        detailText: '',
        changes: [
          {
            field: '账号状态',
            before: existing.is_active ? '启用' : '停用',
            after: payload.isActive ? '启用' : '停用',
          },
        ],
        ipAddress,
      });
    });

    await this.sqlite.persist();
    return this.getUserAccounts();
  }

  async deleteUserAccount(id: string, actor: AuthUser, ipAddress = '') {
    const [existing] = this.sqlite.query<UserRow>(
      'SELECT id, username, display_name, role, is_active FROM users WHERE id = ?',
      [id],
    );

    if (!existing) {
      throw new Error('账号不存在。');
    }

    if (existing.id === actor.id) {
      throw new Error('不能删除当前登录账号。');
    }

    if (existing.username === 'admin') {
      throw new Error('默认管理员账号不能删除。');
    }

    const [{ count: processCardCount }] = this.sqlite.query<{ count: number }>(
      `
        SELECT COUNT(*) AS count
        FROM process_cards
        WHERE created_by_user_id = ?
           OR confirmed_user_id = ?
           OR reviewed_user_id = ?
           OR approved_user_id = ?
           OR current_handler_user_id = ?
      `,
      [id, id, id, id, id],
    );

    if (processCardCount > 0) {
      throw new Error('该账号已参与工艺卡流程，不能删除，请改为停用。');
    }

    this.sqlite.transaction(() => {
      this.sqlite.run('DELETE FROM sessions WHERE user_id = ?', [id]);
      this.sqlite.run('DELETE FROM user_roles WHERE user_id = ?', [id]);
      this.sqlite.run('DELETE FROM users WHERE id = ?', [id]);
      this.writeAuditLog({
        category: 'user',
        entityType: 'user',
        entityId: id,
        action: 'delete',
        actor,
        targetUserId: id,
        targetDisplayName: existing.display_name,
        summary: `删除账号：${existing.display_name}（${existing.username}）`,
        detailText: '管理员删除了未参与工艺卡流程的账号，历史日志保留。',
        ipAddress,
      });
    });

    await this.sqlite.persist();
    return this.getUserAccounts();
  }

  async login(username: string, password: string, ipAddress = ''): Promise<LoginResponse | null> {
    const normalizedUsername = username.trim().toLowerCase();
    const [user] = this.sqlite.query<UserRow>(
      `
        SELECT
          u.id,
          u.username,
          u.display_name,
          u.password_hash,
          u.role,
          u.is_active,
          GROUP_CONCAT(ur.role_code) AS workflow_roles
        FROM users u
        LEFT JOIN user_roles ur ON ur.user_id = u.id
        WHERE u.username = ?
        GROUP BY u.id
      `,
      [normalizedUsername],
    );

    if (!user?.password_hash || !this.verifyPassword(password, user.password_hash)) {
      this.sqlite.run(
        `
          INSERT INTO audit_logs
          (id, category, entity_type, entity_id, action, actor_user_id, actor_display_name, target_user_id, target_display_name, summary, detail_text, changes_json, ip_address, created_at)
          VALUES (?, 'auth', 'session', '', 'login_failed', '', ?, '', '', ?, ?, '[]', ?, ?)
        `,
        [
          randomUUID(),
          normalizedUsername,
          `登录失败：${normalizedUsername}`,
          '用户名或密码错误。',
          ipAddress,
          new Date().toISOString(),
        ],
      );
      await this.sqlite.persist();
      return null;
    }

    if (!user.is_active) {
      this.writeAuditLog({
        category: 'auth',
        entityType: 'session',
        action: 'login_blocked',
        actorDisplayName: user.display_name,
        summary: `登录被拒绝：${user.display_name}`,
        detailText: '账号已停用。',
        ipAddress,
      });
      await this.sqlite.persist();
      throw new Error('账号已停用，请联系管理员。');
    }

    const token = randomBytes(32).toString('hex');
    const now = new Date();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();

    this.sqlite.run('DELETE FROM sessions WHERE expires_at <= ?', [nowIso]);
    this.sqlite.run(
      `
        INSERT INTO sessions (token, user_id, expires_at, created_at)
        VALUES (?, ?, ?, ?)
      `,
      [token, user.id, expiresAt, nowIso],
    );

    this.writeAuditLog({
      category: 'auth',
      entityType: 'session',
      entityId: user.id,
      action: 'login',
      actor: toUserSummary(user),
      summary: `登录成功：${user.display_name}`,
      detailText: `账号：${user.username}`,
      ipAddress,
    });

    await this.sqlite.persist();

    return {
      token,
      user: toUserSummary(user),
    };
  }

  private checkDesktopTarget(user: AuthUser, target: string) {
    if (target === '/') return;
    const match = /^\/cards\/([A-Za-z0-9_-]+)\/print$/.exec(target);
    if (match) {
      const rows = this.sqlite.query<CardRow>('SELECT * FROM process_cards WHERE id = ?', [match[1]]);
      if (this.buildNotificationItems(rows,user,new Set()).some(item=>item.type==='todo')) return;
    }
    throw Object.assign(new Error('待办已变更，请在消息助手重新检查。'),{statusCode:409});
  }

  async issueDesktopTicket(user:AuthUser, parent:string, target:string) {
    this.checkDesktopTarget(user,target);
    const ticket=randomBytes(32).toString('hex');
    const now=new Date().toISOString();
    this.sqlite.transaction(()=>{
      this.sqlite.run('DELETE FROM desktop_tickets WHERE expires_at <= ?', [now]);
      const [valid]=this.sqlite.query("SELECT 1 FROM sessions WHERE token=? AND user_id=? AND expires_at>? AND desktop_parent=''",[parent,user.id,now]);
      if(!valid) throw Object.assign(new Error('请重新登录消息助手。'),{statusCode:401});
      this.sqlite.run('INSERT INTO desktop_tickets(digest,parent,target,expires_at) VALUES(?,?,?,?)',
        [createHash('sha256').update(ticket).digest('hex'),parent,target,new Date(Date.now()+30000).toISOString()]);
    });
    await this.sqlite.persist();
    return {ticket};
  }

  async exchangeDesktopTicket(ticket:string,ipAddress:string) {
    const now=new Date().toISOString();
    const result=this.sqlite.transaction(()=>{
      const [grant]=this.sqlite.query<{parent:string;target:string}>(
        'DELETE FROM desktop_tickets WHERE digest=? AND expires_at>? RETURNING parent,target',
        [createHash('sha256').update(ticket).digest('hex'),now]);
      if(!grant) return null;
      const user=this.sessionUser(grant.parent);
      if(!user)return null;
      try {this.checkDesktopTarget(user,grant.target);}
      catch(error){if((error as {statusCode?:number}).statusCode===409)return null; throw error;}
      const token=randomBytes(32).toString('hex');
      this.sqlite.run('INSERT INTO sessions(token,user_id,expires_at,created_at,desktop_parent) VALUES(?,?,?,?,?)',
        [token,user.id,new Date(Date.now()+2*3600000).toISOString(),now,grant.parent]);
      this.writeAuditLog({category:'auth',entityType:'session',entityId:user.id,action:'desktop_login',
        actor:user,summary:'桌面助手独立登录：'+user.displayName,detailText:grant.target,ipAddress});
      return {token,user,target:grant.target};
    });
    await this.sqlite.persist();
    return result;
  }

  async getAuthUserByToken(token: string): Promise<AuthUser | null> {
    return this.sessionUser(token);
  }

  private sessionUser(token:string) {
    const now = new Date().toISOString();
    const [row] = this.sqlite.query<UserRow>(
      `
        SELECT
          u.id,
          u.username,
          u.display_name,
          u.role,
          u.is_active,
          GROUP_CONCAT(ur.role_code) AS workflow_roles
        FROM sessions s
        JOIN users u ON u.id = s.user_id
        LEFT JOIN user_roles ur ON ur.user_id = u.id
        WHERE s.token = ?
          AND s.expires_at > ?
          AND (s.desktop_parent = '' OR EXISTS (
            SELECT 1 FROM sessions p WHERE p.token=s.desktop_parent AND p.user_id=s.user_id AND p.expires_at>?
          ))
          AND u.is_active = 1
        GROUP BY u.id
      `,
      [token, now, now],
    );

    return row ? toUserSummary(row) : null;
  }

  async logout(token: string, actor?: AuthUser | null, ipAddress = '') {
    this.sqlite.run('DELETE FROM sessions WHERE token = ?', [token]);
    if (actor) {
      this.writeAuditLog({
        category: 'auth',
        entityType: 'session',
        entityId: actor.id,
        action: 'logout',
        actor,
        summary: `退出登录：${actor.displayName}`,
        ipAddress,
      });
    }
    await this.sqlite.persist();
  }

  private async getOperationRecords(cardId: string) {
    const operationRows = this.sqlite.query<OperationRow>(
      'SELECT * FROM card_operations WHERE card_id = ? ORDER BY sort_order ASC',
      [cardId],
    );
    const selectedOptionRows = this.sqlite.query<SelectedOptionRow>(
      `
        SELECT card_operation_id, option_code
        FROM card_operation_selected_options
        WHERE card_operation_id IN (SELECT id FROM card_operations WHERE card_id = ?)
      `,
      [cardId],
    );
    const detailRows = this.sqlite.query<DetailRow>(
      `
        SELECT *
        FROM operation_details
        WHERE card_operation_id IN (SELECT id FROM card_operations WHERE card_id = ?)
        ORDER BY detail_seq ASC
      `,
      [cardId],
    );

    return { operationRows, selectedOptionRows, detailRows };
  }

  private getApprovalLogs(cardId: string): ApprovalLog[] {
    const rows = this.sqlite.query<ApprovalLogRow>(
      `
        SELECT
          l.id,
          l.action,
          l.from_status,
          l.to_status,
          l.actor_user_id,
          COALESCE(actor.username, '') AS actor_username,
          COALESCE(actor.display_name, '') AS actor_display_name,
          l.target_user_id,
          COALESCE(target.display_name, '') AS target_display_name,
          l.comment,
          l.created_at
        FROM process_card_approval_logs l
        LEFT JOIN users actor ON actor.id = l.actor_user_id
        LEFT JOIN users target ON target.id = l.target_user_id
        WHERE l.card_id = ?
        ORDER BY l.created_at ASC
      `,
      [cardId],
    );

    return rows.map(toApprovalLog);
  }

  private getUserDisplayName(userId: string) {
    if (!userId.trim()) {
      return '';
    }

    const [row] = this.sqlite.query<{ display_name: string }>(
      'SELECT display_name FROM users WHERE id = ?',
      [userId],
    );
    return row?.display_name ?? '';
  }

  private toPayload(
    card: CardRow,
    definitions: OperationDefinition[],
    operationRows: OperationRow[],
    optionRows: SelectedOptionRow[],
    detailRows: DetailRow[],
    approvalLogs: ApprovalLog[],
    viewer: AuthUser | null,
  ): ProcessCardPayload {
    return {
      id: card.id,
      cardNo: card.card_no,
      planNumber: card.plan_number,
      customerCode: card.customer_code,
      orderDate: card.order_date,
      productName: card.product_name,
      material: card.material,
      specification: card.specification,
      lengthTolerance: card.length_tolerance ?? '',
      quantity: card.quantity,
      deliveryDate: card.delivery_date,
      deliveryStatus: card.delivery_status,
      standard: card.standard,
      technicalRequirements: card.technical_requirements,
      remark: card.remark,
      preparedBy: card.prepared_by,
      preparedDate: card.prepared_date,
      confirmedBy: card.confirmed_by,
      confirmedDate: card.confirmed_date,
      reviewedBy: card.reviewed_by,
      reviewedDate: card.reviewed_date,
      approvedBy: card.approved_by,
      approvedDate: card.approved_date,
      status: card.status,
      currentStep: card.current_step,
      currentHandlerUserId: card.current_handler_user_id,
      currentHandlerName: this.getUserDisplayName(card.current_handler_user_id),
      createdByUserId: card.created_by_user_id,
      createdByName: this.getUserDisplayName(card.created_by_user_id),
      confirmedUserId: card.confirmed_user_id,
      reviewedUserId: card.reviewed_user_id,
      approvedUserId: card.approved_user_id,
      versionNo: card.version_no,
      sourceCardId: card.source_card_id,
      revisionReason: card.revision_reason ?? '',
      revisionEffectiveScope: card.revision_effective_scope ?? '',
      supersededByCardId: card.superseded_by_card_id ?? '',
      submittedAt: card.submitted_at,
      lockedAt: card.locked_at,
      lastReturnComment: card.last_return_comment,
      approvalLogs,
      permissions: getPermissions(card, viewer),
      createdAt: card.created_at,
      updatedAt: card.updated_at,
      operations: definitions.map((definition) => {
        const saved = operationRows.find((item) => item.operation_code === definition.code);
        if (!saved) {
          return { ...createEmptyOperation(definition), taxInclusivePrice: operationRows.some((row) => row.tax_inclusive_price != null) ? '' : undefined };
        }

        const selectedOptionCodes = optionRows
          .filter((item) => item.card_operation_id === saved.id)
          .map((item) => item.option_code);

        const details = detailRows
          .filter((item) => item.card_operation_id === saved.id)
          .sort((left, right) => left.detail_seq - right.detail_seq)
          .map<OperationDetail>((item) => ({
            id: item.id,
            detailSeq: item.detail_seq,
            detailType: item.detail_type,
            displayText: item.display_text,
            params: JSON.parse(item.params_json),
          }));

        return {
          id: saved.id,
          operationCode: saved.operation_code,
          sortOrder: saved.sort_order,
          enabled: Boolean(saved.enabled),
          customName: saved.custom_name || '',
          department: saved.department,
          specialCharacteristic: saved.special_characteristic || '',
          taxInclusivePrice: saved.tax_inclusive_price ?? undefined,
          priceUnit: saved.price_unit || 'kg',
          deliveryTime: saved.delivery_time,
          otherRequirements: saved.other_requirements,
          remark: saved.remark,
          selectedOptionCodes,
          details: details.length > 0 ? details : createEmptyOperation(definition).details,
        } satisfies CardOperation;
      }),
    };
  }

  async listProcessCards(filters: ProcessCardListFilters, viewer: AuthUser): Promise<ProcessCardListResponse> {
    const whereClauses = ['1 = 1'];
    const params: string[] = [];

    const appendLike = (column: string, value?: string) => {
      if (!value?.trim()) {
        return;
      }
      whereClauses.push(`${column} LIKE ?`);
      params.push(`%${value.trim()}%`);
    };

    appendLike(
      '(c.plan_number || c.customer_code || c.product_name || c.material || c.specification)',
      filters.keyword,
    );
    appendLike('c.plan_number', filters.planNumber);
    appendLike('c.customer_code', filters.customerCode);
    appendLike('c.product_name', filters.productName);
    appendLike('c.material', filters.material);
    appendLike('c.specification', filters.specification);
    appendLike('c.delivery_date', filters.deliveryDate);

    if (filters.status?.trim()) {
      whereClauses.push('c.status = ?');
      params.push(filters.status.trim());
    } else if (filters.history !== 'all') {
      whereClauses.push("c.status NOT IN ('voided','superseded')");
    }

    if (filters.operationCode?.trim()) {
      whereClauses.push(`
        EXISTS (
          SELECT 1
          FROM card_operations co2
          WHERE co2.card_id = c.id
            AND co2.operation_code = ?
            AND co2.enabled = 1
        )
      `);
      params.push(filters.operationCode.trim());
    }

    if (filters.heatTreatmentType?.trim()) {
      whereClauses.push(`
        EXISTS (
          SELECT 1
          FROM card_operations co3
          JOIN operation_details od3 ON od3.card_operation_id = co3.id
          WHERE co3.card_id = c.id
            AND co3.operation_code = 'heat-treatment'
            AND od3.detail_type = ?
        )
      `);
      params.push(filters.heatTreatmentType.trim());
    }

    const sortColumns: Record<NonNullable<ProcessCardListFilters['sortBy']>, string> = {
      planNumber: 'c.plan_number',
      productName: 'c.product_name',
      deliveryDate: 'c.delivery_date',
      status: 'c.status',
      createdAt: 'c.created_at',
      updatedAt: 'c.updated_at',
    };
    const sortColumn = sortColumns[filters.sortBy ?? 'createdAt'];
    const sortDirection = filters.sortDirection === 'asc' ? 'ASC' : 'DESC';
    const requestedPage = Number(filters.page);
    const requestedPageSize = Number(filters.pageSize);
    const pageSize = [20, 50, 100].includes(requestedPageSize) ? requestedPageSize : 20;
    const page = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
    const [{ total = 0 } = { total: 0 }] = this.sqlite.query<{ total: number }>(
      `SELECT COUNT(*) AS total FROM process_cards c WHERE ${whereClauses.join(' AND ')}`,
      params,
    );
    const totalPages = Math.max(1, Math.ceil(Number(total) / pageSize));
    const currentPage = Math.min(page, totalPages);
    const offset = (currentPage - 1) * pageSize;

    const rows = this.sqlite.query<
      CardRow & {
        current_handler_name: string;
        enabled_operation_codes?: string;
        heat_treatment_types?: string;
      }
    >(
      `
        SELECT
          c.*,
          COALESCE(handler.display_name, '') AS current_handler_name,
          GROUP_CONCAT(DISTINCT co.operation_code) AS enabled_operation_codes,
          GROUP_CONCAT(DISTINCT CASE WHEN co.operation_code = 'heat-treatment' THEN od.detail_type END) AS heat_treatment_types
        FROM process_cards c
        LEFT JOIN users handler ON handler.id = c.current_handler_user_id
        LEFT JOIN card_operations co ON co.card_id = c.id AND co.enabled = 1
        LEFT JOIN operation_details od ON od.card_operation_id = co.id AND co.operation_code = 'heat-treatment'
        WHERE c.id IN (
          SELECT c.id FROM process_cards c WHERE ${whereClauses.join(' AND ')}
          ORDER BY ${sortColumn} ${sortDirection}, c.updated_at DESC, c.id
          LIMIT ${pageSize} OFFSET ${offset}
        )
        GROUP BY c.id
        ORDER BY ${sortColumn} ${sortDirection}, c.updated_at DESC, c.id
      `,
      params,
    );

    const items = rows.map((row) => {
      const availableActions = getAvailableActions(row, viewer);

      return {
        id: row.id,
        cardNo: row.card_no,
        planNumber: row.plan_number,
        customerCode: row.customer_code,
        productName: row.product_name,
        material: row.material,
        specification: row.specification,
        deliveryDate: row.delivery_date,
        updatedAt: row.updated_at,
        status: row.status,
        currentStep: row.current_step,
        currentHandlerName: row.current_handler_name,
        versionNo: row.version_no,
        lastReturnComment: row.last_return_comment,
        enabledOperationCodes: csvToArray(row.enabled_operation_codes),
        heatTreatmentTypes: csvToArray(row.heat_treatment_types),
        permissions: {
          canEdit: getPermissions(row, viewer).canEdit,
          canDelete: getPermissions(row, viewer).canDelete,
          canWithdrawReview: availableActions.includes('withdraw_review'),
          canHandleCurrentStep: availableActions.some((action) => action !== 'withdraw_review'),
        },
      };
    });

    return {
      items,
      page: currentPage,
      pageSize,
      total: Number(total),
      totalPages,
    };
  }

  async getProcessCard(id: string, viewer: AuthUser | null = null) {
    const [card] = this.sqlite.query<CardRow>('SELECT * FROM process_cards WHERE id = ?', [id]);
    if (!card) {
      return null;
    }

    const definitions = await this.getOperationDefinitions();
    const { operationRows, selectedOptionRows, detailRows } = await this.getOperationRecords(id);
    const approvalLogs = this.getApprovalLogs(id);
    return this.toPayload(
      card,
      definitions,
      operationRows,
      selectedOptionRows,
      detailRows,
      approvalLogs,
      viewer,
    );
  }

  scheduleHistory(keyword: string) {
    const term = '%' + keyword.trim() + '%';
    const rows = this.sqlite.query<{
      id:string; plan_number:string; product_name:string; material:string; specification:string;
      version_no:number; operation:string; snapshot:string; status:string; updated_at:string;
    }>(`SELECT c.id,c.plan_number,c.product_name,c.material,c.specification,c.version_no,
          COALESCE(NULLIF(o.custom_name,''),d.name,h.operation_code) AS operation,
          h.snapshot,c.status,c.updated_at
        FROM schedule_revision_history h
        JOIN process_cards c ON (c.superseded_by_card_id = h.revision_id OR 'void:' || c.id = h.revision_id)
        LEFT JOIN card_operations o ON o.card_id = c.id AND o.operation_code = h.operation_code
        LEFT JOIN operation_definitions d ON d.code = h.operation_code
        WHERE c.plan_number LIKE ? OR c.product_name LIKE ? OR c.material LIKE ?
        ORDER BY c.updated_at DESC, c.id, o.sort_order LIMIT 201`, [term,term,term]);
    return {more: rows.length > 200, items:rows.slice(0,200).map(({snapshot,...card}) => {
      const record = JSON.parse(snapshot) as ProductionProgressRow;
      return {...card, scheduled:[record.scheduled_start_date,record.scheduled_end_date].filter(Boolean).join(' 至 '),
        actual:[record.actual_start_date,record.actual_end_date].filter(Boolean).join(' 至 '),
        weight:record.scheduled_quantity, output:record.completed_quantity, note:record.note, operator:record.updated_by_name};
    })};
  }

  getProductionSchedule(filters: ProductionScheduleFilters = {}, viewer?: AuthUser): ProductionScheduleOverview {
    const rows = this.sqlite.query<ProductionScheduleRow>(
      `
        SELECT
          c.id AS card_id,
          COALESCE(NULLIF(origin.created_by_user_id, ''), c.created_by_user_id) AS prepared_user_id,
          c.source_card_id,
          c.business_card_id,
          c.plan_number,
          c.customer_code,
          c.product_name,
          c.material,
          c.specification,
          c.quantity,
          c.order_date,
          c.delivery_date,
          c.version_no,
          co.operation_code,
          od.name AS operation_name,
          co.custom_name,
          co.department,
          co.sort_order,
          co.delivery_time
        FROM process_cards c
        LEFT JOIN process_cards origin ON origin.id = c.business_card_id
        JOIN card_operations co ON co.card_id = c.id AND co.enabled = 1
        JOIN operation_definitions od ON od.code = co.operation_code
        WHERE ${effectiveScheduleCard}
        ORDER BY c.delivery_date ASC, c.plan_number ASC, co.sort_order ASC
      `,
    );
    const progressRows = this.sqlite.query<ProductionProgressRow>(
      `
SELECT business_card_id, operation_code, review_required, status, scheduled_quantity, scheduled_start_date, scheduled_end_date,
               actual_start_date, actual_end_date,
               completed_quantity, note, updated_by_name, updated_at
        FROM production_operation_progress
      `,
    );
    const progressMap = new Map(
      progressRows.map((row) => [`${row.business_card_id}\u0000${row.operation_code}`, row]),
    );
    const keyword = filters.keyword?.trim().toLowerCase() ?? '';
    const operationCode = filters.operationCode?.trim() ?? '';
    const rangeStart = normalizeScheduleDate(filters.startDate);
    const rangeEnd = normalizeScheduleDate(filters.endDate);
    const operationOptions = Array.from(new Map(
      rows.map((row) => [
        row.operation_code,
        { code: row.operation_code, name: row.operation_name, sortOrder: Number(row.sort_order) },
      ]),
    ).values())
      .sort((left, right) => left.sortOrder - right.sortOrder)
      .map(({ code, name }) => ({ code, name }));
    const grouped = new Map<string, ProductionScheduleCard>();
    const scheduleCursor = new Map<string, string>();
    const operationIndexes = new Map<string, number>();

    rows.forEach((row) => {
      if (keyword && ![row.plan_number,row.customer_code,row.product_name,row.material,row.specification]
        .join(' ').toLowerCase().includes(keyword)) return;
      const operationIndex = operationIndexes.get(row.card_id) ?? 0;
      const plannedEndDate = normalizeScheduleDate(row.delivery_time);
      const previousEnd = scheduleCursor.get(row.card_id) || normalizeScheduleDate(row.order_date);
      let plannedStartDate = '';
      let hasDateIssue = false;
      if (plannedEndDate) {
        plannedStartDate = previousEnd
          ? dayjs(previousEnd).add(operationIndex > 0 ? 1 : 0, 'day').format('YYYY-MM-DD')
          : plannedEndDate;
        if (dayjs(plannedStartDate).isAfter(plannedEndDate, 'day')) {
          plannedStartDate = plannedEndDate;
          hasDateIssue = true;
        }
        scheduleCursor.set(row.card_id, plannedEndDate);
      }
      operationIndexes.set(row.card_id, operationIndex + 1);

      if (operationCode && row.operation_code !== operationCode) {
        return;
      }
      if (!plannedEndDate) {
        return;
      }

      const businessCardId = row.business_card_id;
      const savedProgress = progressMap.get(`${businessCardId}\u0000${row.operation_code}`);
      let card = grouped.get(row.card_id);
      if (!card) {
        card = {
          canMaintain: hasWorkflowRole(viewer, 'prepare'),
          id: row.card_id,
          businessCardId,
          planNumber: row.plan_number,
          customerCode: row.customer_code,
          productName: row.product_name,
          material: row.material,
          specification: row.specification,
          quantity: row.quantity,
          quantityKg: parseQuantityNumber(row.quantity),
          orderDate: normalizeScheduleDate(row.order_date),
          deliveryDate: normalizeScheduleDate(row.delivery_date),
          versionNo: Number(row.version_no),
          operations: [],
        };
        grouped.set(row.card_id, card);
      }

      const ranges = [
        [plannedStartDate, plannedEndDate],
        [savedProgress?.scheduled_start_date ?? '', savedProgress?.scheduled_end_date ?? ''],
        [
          savedProgress?.actual_start_date ?? '',
          savedProgress?.actual_end_date || (savedProgress?.actual_start_date ? dayjs().format('YYYY-MM-DD') : ''),
        ],
      ].filter(([start, end]) => start && end);
      const overlapsRange = ranges.some(([start, end]) =>
        (!rangeStart || end >= rangeStart) && (!rangeEnd || start <= rangeEnd),
      );
      if (!overlapsRange) {
        return;
      }

      card.operations.push({
        cardId: row.card_id,
        businessCardId,
        operationCode: row.operation_code,
        operationName: row.custom_name || row.operation_name,
        department: row.department,
        sortOrder: Number(row.sort_order),
        plannedStartDate,
        plannedEndDate,
        hasDateIssue,
        progress: {
          status: savedProgress?.status ?? 'not_started',
          reviewRequired: Boolean(savedProgress?.review_required),
          scheduledQuantity: savedProgress?.scheduled_quantity ?? '',
          scheduledStartDate: savedProgress?.scheduled_start_date ?? '',
          scheduledEndDate: savedProgress?.scheduled_end_date ?? '',
          actualStartDate: savedProgress?.actual_start_date ?? '',
          actualEndDate: savedProgress?.actual_end_date ?? '',
          completedQuantity: savedProgress?.completed_quantity ?? '',
          note: savedProgress?.note ?? '',
          updatedByName: savedProgress?.updated_by_name ?? '',
          updatedAt: savedProgress?.updated_at ?? '',
        },
      });
    });

    const cards = Array.from(grouped.values()).filter((card) => card.operations.length > 0);
    const operations = cards.flatMap((card) => card.operations);
    return {
      cards,
      operationOptions,
      totalCardCount: cards.length,
      totalOperationCount: operations.length,
    };
  }

  async updateProductionProgress(
    request: ProductionProgressUpdateRequest,
    actor: AuthUser,
    ipAddress = '',
  ) {
    const payload = productionProgressUpdateSchema.parse(request);
    payload.status = payload.actualEndDate ? 'completed' : payload.actualStartDate ? 'in_progress' : 'not_started';
    if (Boolean(payload.scheduledStartDate) !== Boolean(payload.scheduledEndDate)) {
      throw new Error('实际排产开始和结束日期需要同时填写。');
    }
    if (
      payload.scheduledStartDate &&
      dayjs(payload.scheduledEndDate).isBefore(payload.scheduledStartDate, 'day')
    ) {
      throw new Error('实际排产结束日期不能早于开始日期。');
    }
    if (
      payload.actualStartDate &&
      payload.actualEndDate &&
      dayjs(payload.actualEndDate).isBefore(payload.actualStartDate, 'day')
    ) {
      throw new Error('实际完成日期不能早于实际开始日期。');
    }
    const [operation] = this.sqlite.query<ProductionScheduleRow>(
      `
        SELECT
          c.id AS card_id, c.source_card_id, c.business_card_id, c.plan_number, c.customer_code, c.product_name,
          COALESCE(NULLIF(origin.created_by_user_id, ''), c.created_by_user_id) AS prepared_user_id,
          c.material, c.specification, c.quantity, c.order_date, c.delivery_date, c.version_no,
          co.operation_code, od.name AS operation_name, co.custom_name, co.department,
          co.sort_order, co.delivery_time
        FROM process_cards c
        LEFT JOIN process_cards origin ON origin.id = c.business_card_id
        JOIN card_operations co ON co.card_id = c.id AND co.enabled = 1
        JOIN operation_definitions od ON od.code = co.operation_code
        WHERE c.id = ? AND ${effectiveScheduleCard} AND co.operation_code = ?
      `,
      [payload.cardId, payload.operationCode],
    );
    if (!operation) {
      throw new Error('只能登记当前已批准工艺卡中已启用工序的执行进度。');
    }
    if (!hasWorkflowRole(actor, 'prepare')) {
      throw Object.assign(new Error('仅管理员或具有编制角色的账号可维护排产和实际生产记录。'), { statusCode: 403 });
    }

    const businessCardId = operation.business_card_id;
    this.sqlite.transaction(() => {
    const active = this.sqlite.query(`SELECT c.id FROM process_cards c WHERE c.id = ? AND ${effectiveScheduleCard}
      ${appConfig.dbClient === 'postgres' ? 'FOR UPDATE OF c' : ''}`, [payload.cardId]);
    const [before] = this.sqlite.query<ProductionProgressRow>(
      `SELECT business_card_id, operation_code, review_required, status, scheduled_quantity, scheduled_start_date, scheduled_end_date,
              actual_start_date, actual_end_date,
              completed_quantity, note, updated_by_name, updated_at
       FROM production_operation_progress
       WHERE business_card_id = ? AND operation_code = ?`,
      [businessCardId, payload.operationCode],
    );
    if (!active.length || (before?.updated_at ?? '') !== payload.expectedUpdatedAt) {
      throw Object.assign(new Error('工艺卡或进度已更新，请重新查询后再登记。'), { statusCode: 409 });
    }
    const now = new Date().toISOString();
      this.sqlite.run(
        `
          INSERT INTO production_operation_progress
          (id, business_card_id, operation_code, status, scheduled_start_date, scheduled_end_date,
           actual_start_date, actual_end_date,
           completed_quantity, note, updated_by_user_id, updated_by_name, created_at, updated_at, scheduled_quantity)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (business_card_id, operation_code) DO UPDATE SET
            review_required = 0,
            status = excluded.status,
            scheduled_quantity = excluded.scheduled_quantity,
            scheduled_start_date = excluded.scheduled_start_date,
            scheduled_end_date = excluded.scheduled_end_date,
            actual_start_date = excluded.actual_start_date,
            actual_end_date = excluded.actual_end_date,
            completed_quantity = excluded.completed_quantity,
            note = excluded.note,
            updated_by_user_id = excluded.updated_by_user_id,
            updated_by_name = excluded.updated_by_name,
            updated_at = excluded.updated_at
        `,
        [
          randomUUID(), businessCardId, payload.operationCode, payload.status,
          payload.scheduledStartDate, payload.scheduledEndDate,
          payload.actualStartDate, payload.actualEndDate, payload.completedQuantity, payload.note,
          actor.id, actor.displayName, now, now, payload.scheduledQuantity,
        ],
      );
      this.writeAuditLog({
        category: 'process_card',
        entityType: 'production_operation_progress',
        entityId: `${businessCardId}:${payload.operationCode}`,
        action: before?.review_required ? 'review_production_progress' : 'update_production_progress',
        actor,
        summary: `${before?.review_required ? '复核继承进度' : '更新生产进度'}：${operation.plan_number} · ${operation.custom_name || operation.operation_name}`,
        detailText: before?.review_required ? (before.scheduled_quantity === payload.scheduledQuantity &&
          before.scheduled_start_date === payload.scheduledStartDate && before.scheduled_end_date === payload.scheduledEndDate &&
          before.actual_start_date === payload.actualStartDate && before.actual_end_date === payload.actualEndDate &&
          before.completed_quantity === payload.completedQuantity && before.note === payload.note ? '确认沿用' : '重新登记') : '',
        changes: [
          { field: '排产重量（kg）', before: before?.scheduled_quantity ?? '', after: payload.scheduledQuantity },
          { field: '实际排产开始日期', before: before?.scheduled_start_date ?? '', after: payload.scheduledStartDate },
          { field: '实际排产结束日期', before: before?.scheduled_end_date ?? '', after: payload.scheduledEndDate },
          { field: '实际开始日期', before: before?.actual_start_date ?? '', after: payload.actualStartDate },
          { field: '实际完成日期', before: before?.actual_end_date ?? '', after: payload.actualEndDate },
          { field: '完成数量', before: before?.completed_quantity ?? '', after: payload.completedQuantity },
          { field: '进度说明', before: before?.note ?? '', after: payload.note },
        ],
        ipAddress,
      });
    });
    await this.sqlite.persist();
    return { success: true };
  }

  async findProcessCardPrefills(filters: {
    customerCode?: string;
    productName?: string;
  }): Promise<ProductPrefillCandidate[]> {
    const customerCode = filters.customerCode?.trim() ?? '';
    const productName = filters.productName?.trim() ?? '';
    if (!customerCode && !productName) {
      return [];
    }

    const conditions: string[] = [];
    const parameters: string[] = [];
    if (customerCode) {
      conditions.push('TRIM(customer_code) = ?');
      parameters.push(customerCode);
    }
    if (productName) {
      conditions.push('TRIM(product_name) = ?');
      parameters.push(productName);
    }

    const cards = this.sqlite.query<CardRow>(
      `
        SELECT *
        FROM process_cards
        WHERE ${conditions.join(' AND ')}
        ORDER BY updated_at DESC
      `,
      parameters,
    );

    const definitions = await this.getOperationDefinitions();

    return Promise.all(
      cards.map(async (card) => {
        const { operationRows, selectedOptionRows, detailRows } = await this.getOperationRecords(card.id);
        const payload = this.toPayload(
          card,
          definitions,
          operationRows,
          selectedOptionRows,
          detailRows,
          [],
          null,
        );

        return {
          sourceCardId: card.id,
          productName: payload.productName,
          planNumber: payload.planNumber,
          customerCode: payload.customerCode,
          material: payload.material,
          updatedAt: payload.updatedAt ?? card.updated_at,
          operations: payload.operations.map((operation) => ({
            ...operation,
            id: undefined,
            details: operation.details.map((detail) => ({
              ...detail,
              id: undefined,
            })),
          })),
        };
      }),
    );
  }

  private assertCanEditCard(card: CardRow, actor: AuthUser) {
    if (!getPermissions(card, actor).canEdit) {
      throw new Error('当前状态下你没有编辑这张工艺卡的权限。');
    }
  }

  private writeOperations(cardId: string, operations: CardOperation[]) {
    this.sqlite.run('DELETE FROM card_operations WHERE card_id = ?', [cardId]);

    for (const operation of operations
      .filter(hasMeaningfulOperationContent)
      .sort((a, b) => a.sortOrder - b.sortOrder)) {
      const operationId = randomUUID();
      this.sqlite.run(
        `
          INSERT INTO card_operations
          (id, card_id, operation_code, sort_order, enabled, custom_name, department, special_characteristic, delivery_time, other_requirements, remark)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
          operationId,
          cardId,
          operation.operationCode,
          operation.sortOrder,
          operation.enabled ? 1 : 0,
          operation.customName,
          operation.department,
          operation.specialCharacteristic,
          operation.deliveryTime,
          operation.otherRequirements,
          '',
        ],
      );

      this.sqlite.run('UPDATE card_operations SET tax_inclusive_price = ?, price_unit = ? WHERE id = ?',
        [operation.taxInclusivePrice ?? '', operation.priceUnit || 'kg', operationId]);

      for (const optionCode of operation.selectedOptionCodes) {
        this.sqlite.run(
          'INSERT INTO card_operation_selected_options (id, card_operation_id, option_code) VALUES (?, ?, ?)',
          [randomUUID(), operationId, optionCode],
        );
      }

      for (const detail of operation.details) {
        const hasValues =
          detail.detailType.trim() || Object.values(detail.params).some((value) => value.trim());
        if (!hasValues && !operation.enabled) {
          continue;
        }

        this.sqlite.run(
          `
            INSERT INTO operation_details
            (id, card_operation_id, detail_seq, detail_type, display_text, params_json)
            VALUES (?, ?, ?, ?, ?, ?)
          `,
          [
            randomUUID(),
            operationId,
            detail.detailSeq,
            detail.detailType,
            detail.displayText ?? '',
            JSON.stringify(detail.params),
          ],
        );
      }
    }
  }

  async createRevision(
    sourceCardId: string,
    input: ProcessCardRevisionRequest,
    actor: AuthUser,
    ipAddress = '',
  ) {
    const request = processCardRevisionSchema.parse(input);
    const source = await this.getProcessCard(sourceCardId, actor);
    if (!source?.id) {
      throw new Error('原工艺卡不存在。');
    }
    if (source.status !== 'approved') {
      throw new Error('只有当前已批准的工艺卡才能发起修订。');
    }
    if (!source.permissions.canRevise) {
      throw new Error('只有该工艺卡的确认人、批准人或管理员可以发起修订。');
    }
    this.assertWorkflowAssigneeExists(source.confirmedUserId, '原确认人');
    this.assertWorkflowAssigneeExists(source.reviewedUserId, '原审核人');
    this.assertWorkflowAssigneeExists(source.approvedUserId, '原批准人');

    const [existingRevision] = this.sqlite.query<{ id: string }>(
      `SELECT id FROM process_cards WHERE source_card_id = ? AND status NOT IN ('voided', 'superseded') LIMIT 1`,
      [sourceCardId],
    );
    if (existingRevision) {
      throw new Error('该版本已经存在进行中的修订，请先处理现有修订稿。');
    }

    const now = new Date().toISOString();
    const revisionId = randomUUID();
    const versionNo = Math.max(1, source.versionNo) + 1;

    this.sqlite.transaction(() => {
      this.lockCurrentCard(sourceCardId, source.updatedAt);
      this.assertNoRevision(sourceCardId);
      this.sqlite.run(
        `
          INSERT INTO process_cards
          (id, card_no, plan_number, customer_code, order_date, product_name, material, specification, length_tolerance, quantity,
           delivery_date, delivery_status, standard, technical_requirements, remark, prepared_by, prepared_date,
           confirmed_by, confirmed_date, reviewed_by, reviewed_date, approved_by, approved_date, status, current_step,
           current_handler_user_id, created_by_user_id, confirmed_user_id, reviewed_user_id, approved_user_id, submitted_at,
           locked_at, version_no, source_card_id, revision_reason, revision_effective_scope, superseded_by_card_id,
           last_return_comment, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
          revisionId,
          '',
          source.planNumber,
          source.customerCode,
          source.orderDate,
          source.productName,
          source.material,
          source.specification,
          source.lengthTolerance,
          source.quantity,
          source.deliveryDate,
          source.deliveryStatus,
          source.standard,
          source.technicalRequirements,
          FIXED_REMARK,
          source.preparedBy,
          source.preparedDate,
          '', '', '', '', '', '',
          'pending_confirm',
          'confirm',
          source.confirmedUserId,
          source.createdByUserId,
          source.confirmedUserId,
          source.reviewedUserId,
          source.approvedUserId,
          '',
          '',
          versionNo,
          sourceCardId,
          request.reason,
          request.effectiveScope,
          '',
          '',
          now,
          now,
        ],
      );
      this.sqlite.run('UPDATE process_cards SET business_card_id = (SELECT business_card_id FROM process_cards WHERE id = ?) WHERE id = ?', [sourceCardId, revisionId]);
      this.writeOperations(revisionId, source.operations);
      this.sqlite.run(
        `
          INSERT INTO process_card_plan_links (card_id, production_plan_id, created_at, file_key)
          SELECT ?, production_plan_id, ?, file_key
          FROM process_card_plan_links
          WHERE card_id = ?
        `,
        [revisionId, now, sourceCardId],
      );
      this.writeAuditLog({
        category: 'process_card',
        entityType: 'process_card',
        entityId: revisionId,
        action: 'create_revision',
        actor,
        summary: `发起工艺卡修订：${source.planNumber} V${versionNo}`,
        detailText: `修订原因：${request.reason}；生效范围：${request.effectiveScope}；已提交原确认人修改。`,
        changes: [
          { field: '版本', before: `V${source.versionNo}`, after: `V${versionNo}` },
          { field: '修订原因', before: '-', after: request.reason },
          { field: '生效范围', before: '-', after: request.effectiveScope },
        ],
        ipAddress,
      });
    });

    await this.sqlite.persist();
    return this.getProcessCard(revisionId, actor);
  }

  async getRevisionDiff(cardId: string): Promise<ProcessCardRevisionDiff | null> {
    const current = await this.getProcessCard(cardId, null);
    if (!current?.sourceCardId) {
      return null;
    }
    const source = await this.getProcessCard(current.sourceCardId, null);
    if (!source) {
      return null;
    }
    return {
      sourceCardId: source.id ?? current.sourceCardId,
      sourceVersionNo: source.versionNo,
      currentVersionNo: current.versionNo,
      changes: [...buildProcessCardChanges(source, current), ...this.attachmentChanges(current.sourceCardId,cardId)],
    };
  }

  private attachmentChanges(previous:string,current:string): AuditLogChange[] {
    const before = this.getProductionPlanForCard(previous);
    const after = this.getProductionPlanForCard(current);
    if (before?.fileKey === after?.fileKey) return [];
    const label = (file:ProductionPlanAttachment|null) => file
      ? file.planNumber + ' · ' + (this.getPlanFile(file.fileKey)?.updated_at ?? file.createdAt) : '未关联';
    return [{field:'计划单附件',before:label(before),after:label(after)}];
  }

  recordConflict(id:string, actor:AuthUser, ipAddress:string) {
    this.writeAuditLog({category:'process_card',entityType:'process_card',entityId:id,actor,ipAddress,
      action:'edit_conflict',summary:'检测到并发修改，已阻止过期提交'});
  }

  private lockCurrentCard(id: string, expected?: string) {
    const [row] = this.sqlite.query<CardRow>(`SELECT * FROM process_cards WHERE id = ? ${appConfig.dbClient === 'postgres' ? 'FOR UPDATE' : ''}`, [id]);
    if (!row || !expected || row.updated_at !== expected) {
      throw Object.assign(new Error('工艺卡已变更或页面已过期，本次操作未执行。请刷新后重新核对。'), {statusCode: 409});
    }
    return row;
  }

  private assertNoRevision(id: string) {
    if (this.sqlite.query("SELECT id FROM process_cards WHERE source_card_id = ? AND status NOT IN ('voided','superseded')", [id]).length) {
      throw new Error('存在未结束的修订稿，请先处理修订稿。');
    }
  }

  async saveProcessCard(input: ProcessCardPayload, actor: AuthUser, ipAddress = '') {
    const parsed = processCardSchema.parse(input);
    const payload = {
      ...parsed,
      cardNo: '',
      remark: FIXED_REMARK,
      operations: parsed.operations.map((operation) => ({
        ...operation,
        remark: '',
      })),
    };
    this.validateProcessCardRequiredFields(payload);
    this.assertWorkflowAssigneeExists(payload.confirmedUserId, '确认人');
    this.assertWorkflowAssigneeExists(payload.reviewedUserId, '审核人');
    this.assertWorkflowAssigneeExists(payload.approvedUserId, '批准人');
    const now = new Date().toISOString();
    const cardId = payload.id ?? randomUUID();
    const beforePayload = payload.id ? await this.getProcessCard(payload.id, null) : null;
    const isNewCard = !payload.id;

    this.sqlite.transaction(() => {
      const existing = payload.id ? this.lockCurrentCard(cardId, payload.updatedAt) : null;

      if (existing) {
        this.assertCanEditCard(existing, actor);
        this.sqlite.run(
          `
            UPDATE process_cards SET
              card_no = ?, plan_number = ?, customer_code = ?, order_date = ?, product_name = ?, material = ?,
              specification = ?, length_tolerance = ?, quantity = ?, delivery_date = ?, delivery_status = ?, standard = ?,
              technical_requirements = ?, remark = ?, confirmed_user_id = ?, reviewed_user_id = ?, approved_user_id = ?,
              updated_at = ?
            WHERE id = ?
          `,
          [
            '',
            payload.planNumber,
            payload.customerCode,
            payload.orderDate,
            payload.productName,
            payload.material,
            payload.specification,
            payload.lengthTolerance,
            payload.quantity,
            payload.deliveryDate,
            payload.deliveryStatus,
            payload.standard,
            payload.technicalRequirements,
            FIXED_REMARK,
            payload.confirmedUserId,
            payload.reviewedUserId,
            payload.approvedUserId,
            now,
            cardId,
          ],
        );
      } else {
        if (!hasWorkflowRole(actor, 'prepare')) {
          throw new Error('只有具备编制权限的账号才能新建工艺卡。');
        }

        this.sqlite.run(
          `
            INSERT INTO process_cards
            (id, card_no, plan_number, customer_code, order_date, product_name, material, specification, length_tolerance, quantity,
             delivery_date, delivery_status, standard, technical_requirements, remark, prepared_by, prepared_date,
             confirmed_by, confirmed_date, reviewed_by, reviewed_date, approved_by, approved_date, status, current_step,
             current_handler_user_id, created_by_user_id, confirmed_user_id, reviewed_user_id, approved_user_id, submitted_at,
             locked_at, version_no, source_card_id, last_return_comment, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `,
          [
            cardId,
            '',
            payload.planNumber,
            payload.customerCode,
            payload.orderDate,
            payload.productName,
            payload.material,
            payload.specification,
            payload.lengthTolerance,
            payload.quantity,
            payload.deliveryDate,
            payload.deliveryStatus,
            payload.standard,
            payload.technicalRequirements,
            FIXED_REMARK,
            '',
            '',
            '',
            '',
            '',
            '',
            '',
            '',
            'draft',
            'prepare',
            actor.id,
            actor.id,
            payload.confirmedUserId,
            payload.reviewedUserId,
            payload.approvedUserId,
            '',
            '',
            1,
            payload.sourceCardId ?? '',
            '',
            now,
            now,
          ],
        );
      }

      this.sqlite.run("UPDATE process_cards SET business_card_id = id WHERE id = ? AND business_card_id = ''", [cardId]);
      if (payload.planFileKey !== undefined) {
        const file = payload.planFileKey ? this.getPlanFile(payload.planFileKey) : null;
        if (payload.planFileKey && (!file || file.plan_number !== payload.planNumber.trim() || !this.getProductionPlanRecord(file.id))) {
          throw new Error('附件与计划单号不匹配，请重新选择。');
        }
        this.sqlite.run('DELETE FROM process_card_plan_links WHERE card_id = ?', [cardId]);
        if (file) this.sqlite.run('INSERT INTO process_card_plan_links(card_id,production_plan_id,created_at,file_key) VALUES(?,?,?,?)',
          [cardId, file.id, now, file.stored_name]);
      }
      this.writeOperations(cardId, payload.operations);
    });

    await this.sqlite.persist();
    const saved = await this.getProcessCard(cardId, actor);
    if (!saved) {
      throw new Error('保存后的工艺卡读取失败。');
    }

    const changes = buildProcessCardChanges(beforePayload, saved);
    this.writeAuditLog({
      category: 'process_card',
      entityType: 'process_card',
      entityId: cardId,
      action: isNewCard ? 'create' : 'update',
      actor,
      summary: `${isNewCard ? '新建' : '编辑'}工艺卡：${saved.planNumber || saved.productName || cardId}`,
      detailText: isNewCard ? '创建了一张新的工艺卡。' : '保存了工艺卡修改。',
      changes,
      ipAddress,
    });
    await this.sqlite.persist();
    return saved;
  }

  async performApprovalAction(cardId: string, request: ApprovalActionRequest, actor: AuthUser, ipAddress = '') {
    const payload = approvalActionSchema.parse(request);
    const comment = payload.comment?.trim() ?? '';
    requireCommentForAction(payload.action, comment);

    const [card] = this.sqlite.query<CardRow>('SELECT * FROM process_cards WHERE id = ?', [cardId]);
    if (!card) {
      throw new Error('工艺卡不存在。');
    }

    if (!getAvailableActions(card, actor).includes(payload.action)) {
      throw new Error('当前状态下你没有执行此流程动作的权限。');
    }

    if (payload.action === 'submit_confirm' && !card.confirmed_user_id.trim()) {
      throw new Error('请先指定确认人后再提交确认。');
    }
    if (payload.action === 'submit_review' && !card.reviewed_user_id.trim()) {
      throw new Error('请先指定审核人后再提交审核。');
    }
    if (payload.action === 'submit_approve' && !card.approved_user_id.trim()) {
      throw new Error('请先指定批准人后再提交批准。');
    }

    const next = getActionResult(card, payload.action, comment, actor);

    this.sqlite.transaction(() => {
      this.lockCurrentCard(cardId, payload.expectedUpdatedAt);
      if (card.updated_at !== payload.expectedUpdatedAt) throw new Error('流程已变化，请刷新。');
      this.sqlite.run(
        `
          UPDATE process_cards
          SET status = ?, current_step = ?, current_handler_user_id = ?, submitted_at = ?, locked_at = ?,
              prepared_by = ?, prepared_date = ?, confirmed_by = ?, confirmed_date = ?,
              reviewed_by = ?, reviewed_date = ?, approved_by = ?, approved_date = ?,
              last_return_comment = ?, updated_at = ?
          WHERE id = ?
        `,
        [
          next.status,
          next.current_step,
          next.current_handler_user_id,
          next.submitted_at,
          next.locked_at,
          next.prepared_by,
          next.prepared_date,
          next.confirmed_by,
          next.confirmed_date,
          next.reviewed_by,
          next.reviewed_date,
          next.approved_by,
          next.approved_date,
          next.last_return_comment,
          next.updated_at,
          cardId,
        ],
      );

      if (payload.action === 'approve' && card.source_card_id) {
        const counts = transitionSchedule(this.sqlite, card.source_card_id, cardId, appConfig.dbClient === 'postgres');
        this.writeAuditLog({category:'process_card',entityType:'process_card',entityId:cardId,actor,ipAddress,
          action:'transition_schedule',summary:`排程换版：${card.plan_number} · V${card.version_no}`,
          detailText:`沿用 ${counts.inherited} 项，变更待复核 ${counts.review} 项，移出归档 ${counts.archived} 项`});
        this.sqlite.run(
          `
            UPDATE process_cards
            SET status = 'superseded', current_handler_user_id = '', superseded_by_card_id = ?, updated_at = ?
            WHERE id = ? AND status = 'approved'
          `,
          [cardId, next.updated_at, card.source_card_id],
        );
      }

      this.sqlite.run(
        `
          INSERT INTO process_card_approval_logs
          (id, card_id, action, from_status, to_status, actor_user_id, target_user_id, comment, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
          randomUUID(),
          cardId,
          payload.action,
          card.status,
          next.status,
          actor.id,
          getTargetUserIdForAction(card, payload.action),
          comment,
          new Date().toISOString(),
        ],
      );

      this.writeAuditLog({
        category: 'approval',
        entityType: 'process_card',
        entityId: cardId,
        action: payload.action,
        actor,
        targetUserId: getTargetUserIdForAction(card, payload.action),
        targetDisplayName: this.getUserDisplayName(getTargetUserIdForAction(card, payload.action)),
        summary: `${APPROVAL_ACTION_LABELS[payload.action]}：${card.plan_number || card.product_name || cardId}`,
        detailText: comment,
        changes: [
          {
            field: '流程状态',
            before: card.status,
            after: next.status,
          },
        ],
        ipAddress,
      });
    });

    await this.sqlite.persist();
    return this.getProcessCard(cardId, actor);
  }

  async voidProcessCard(id: string, actor: AuthUser, ipAddress = '', input?: unknown) {
    if (!isAdmin(actor)) {
      throw new Error('仅管理员可以作废工艺卡。');
    }

    const [card] = this.sqlite.query<CardRow>('SELECT * FROM process_cards WHERE id = ?', [id]);
    if (!card) {
      throw new Error('工艺卡不存在。');
    }

    if (card.status === 'voided') {
      return this.getProcessCard(id, actor);
    }
    if (card.status === 'superseded') throw new Error('历史版本不能作废。');
    const {reason, expectedUpdatedAt} = z.object({reason:z.string().trim().min(1).max(500), expectedUpdatedAt:z.string()}).parse(input);

    const now = new Date().toISOString();
    this.sqlite.transaction(() => {
      this.lockCurrentCard(id, expectedUpdatedAt);
      if (card.updated_at !== expectedUpdatedAt) throw new Error('状态已变化，请刷新。');
      this.assertNoRevision(id);
      if (card.status === 'approved') {
        for (const row of this.sqlite.query<ProductionProgressRow>(
          'SELECT * FROM production_operation_progress WHERE business_card_id = (SELECT business_card_id FROM process_cards WHERE id = ?)', [id])) {
          this.sqlite.run('INSERT INTO schedule_revision_history(revision_id,operation_code,snapshot) VALUES(?,?,?)',
            ['void:' + id, row.operation_code, JSON.stringify(row)]);
        }
      }
      this.sqlite.run(
        `
          UPDATE process_cards
          SET status = ?, current_handler_user_id = ?, locked_at = ?, updated_at = ?, last_return_comment = ?
          WHERE id = ?
        `,
        ['voided', '', now, now, '作废原因：' + reason, id],
      );
      this.writeAuditLog({
        category: 'process_card',
        entityType: 'process_card',
        entityId: id,
        action: 'void',
        actor,
        summary: `作废工艺卡：${card.plan_number || card.product_name || id}`,
        detailText: '作废原因：' + reason,
        changes: [
          { field: '流程状态', before: card.status, after: 'voided' },
        ],
        ipAddress,
      });
    });

    await this.sqlite.persist();
    return this.getProcessCard(id, actor);
  }

  async forceDeleteProcessCard(id: string, actor: AuthUser, ipAddress = '') {
    if (!isAdmin(actor)) {
      throw new Error('仅管理员可以强制删除工艺卡。');
    }

    const [card] = this.sqlite.query<CardRow>('SELECT * FROM process_cards WHERE id = ?', [id]);
    if (!card) {
      return { success: true };
    }
    this.sqlite.transaction(() => {
      this.lockCurrentCard(id, card.updated_at);
      if (card.status !== 'draft') throw new Error('仅草稿可以强制删除，请改用作废。');
      this.sqlite.run('DELETE FROM process_cards WHERE id = ?', [id]);
      this.writeAuditLog({
        category: 'process_card',
        entityType: 'process_card',
        entityId: id,
        action: 'force_delete',
        actor,
        summary: `强制删除工艺卡：${card.plan_number || card.product_name || id}`,
        detailText: '管理员强制删除了该工艺卡。',
        changes: [
          { field: '计划单号', before: card.plan_number || '-', after: '-' },
          { field: '产品名称', before: card.product_name || '-', after: '-' },
          { field: '流程状态', before: card.status, after: '-' },
        ],
        ipAddress,
      });
    });

    await this.sqlite.persist();
    return { success: true };
  }

  async deleteProcessCard(id: string, actor: AuthUser, ipAddress = '') {
    const [card] = this.sqlite.query<CardRow>('SELECT * FROM process_cards WHERE id = ?', [id]);
    if (!card) {
      return;
    }

    if (!getPermissions(card, actor).canDelete) {
      throw new Error('当前状态下你没有删除这张工艺卡的权限。');
    }
    this.sqlite.transaction(() => {
      this.lockCurrentCard(id, card.updated_at);
      this.sqlite.run('DELETE FROM process_cards WHERE id = ?', [id]);
      this.writeAuditLog({
        category: 'process_card',
        entityType: 'process_card',
        entityId: id,
        action: 'delete',
        actor,
        summary: `删除工艺卡：${card.plan_number || card.product_name || id}`,
        detailText: '',
        changes: [
          { field: '计划单号', before: card.plan_number || '-', after: '-' },
          { field: '产品名称', before: card.product_name || '-', after: '-' },
        ],
        ipAddress,
      });
    });
    await this.sqlite.persist();
  }

  effectiveVersion(id: string) {
    const [row] = this.sqlite.query<{id:string;version_no:number}>(`SELECT c.id,c.version_no FROM process_cards c
      WHERE c.business_card_id = (SELECT business_card_id FROM process_cards WHERE id = ?) AND ${effectiveScheduleCard}`, [id]);
    return row ? {id:row.id,versionNo:row.version_no} : null;
  }

  async buildBatchExport(request: BatchExportRequest) {
    const payload = z.object({ ids: z.array(z.string()).min(1) }).parse(request);
    const ids = [...new Set(payload.ids)];
    const cards = this.sqlite.query<{id:string;plan_number:string}>(`SELECT c.id,c.plan_number FROM process_cards c
      WHERE c.id IN (${ids.map(()=>'?').join(',')}) AND ${effectiveScheduleCard}`, ids);
    if (cards.length !== ids.length) throw new Error('仅当前有效的已批准工艺卡可正式打印或导出，请刷新后重新选择。');
    return cards
      .map((card) => ({
        id: card.id ?? '',
        planNumber: card.plan_number,
        printUrl: `/cards/${card.id}/print`,
        exportHint: '请在打印预览页中使用浏览器“另存为 PDF”导出。',
      }));
  }
}

export const repository = new ProcessCardRepository();
