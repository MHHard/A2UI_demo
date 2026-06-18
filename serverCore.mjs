import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const ALLOWED_COMPONENT_TYPES = new Set([
  'card',
  'detail',
  'form',
  'steps',
  'table',
  'progress',
  'actions',
])
const ALLOWED_FIELD_TYPES = new Set(['text', 'number', 'select', 'textarea'])
const ALLOWED_ACTIONS = new Set([
  'start_form_builder',
  'create_enterprise_form',
  'generate_field_blueprint',
  'approve_field_blueprint',
  'generate_workflow',
  'publish_form',
  'finish_publish',
  'reset_demo',
])
const ALLOWED_TONES = new Set(['neutral', 'success', 'warning'])
const ALLOWED_VARIANTS = new Set(['primary', 'secondary'])

export function createAgentResponder({
  apiKey,
  baseurl,
  model,
  fetchImpl = fetch,
}) {
  return async function respondToAgent(body) {
    const userMessage = String(body?.message || '').trim()
    const context = body?.context || {}
    const runtime = loadViewRuntime()
    const currentViewConfig = normalizeViewConfig(context.currentViewConfig, runtime)
    const currentComponents = Array.isArray(context.currentComponents)
      ? normalizeComponents(context.currentComponents)
      : []
    const shouldPatch = Boolean(currentViewConfig) || currentComponents.length > 0

    if (!userMessage) {
      return jsonResponse(400, { error: 'Missing message' })
    }

    if (!shouldPatch) {
      return jsonResponse(200, buildDeterministicResponse(userMessage))
    }

    if (currentViewConfig && (!apiKey || !baseurl)) {
      const compiled = compileViewConfig(currentViewConfig, runtime)

      return jsonResponse(200, {
        ...compiled,
        agentMessage: '缺少 AI 配置，当前固定模板配置已保持不变。',
      })
    }

    if (!apiKey || !baseurl) {
      return jsonResponse(200, buildDeterministicResponse(userMessage))
    }

    try {
      const response = await fetchImpl(toChatCompletionsUrl(baseurl), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          messages: currentViewConfig
            ? buildViewPatchMessages(userMessage, currentViewConfig, runtime, context.recentEvents)
            : buildPatchMessages(userMessage, currentComponents, context.recentEvents),
          temperature: 0.2,
        }),
      })
      const data = await response.json()

      if (!response.ok) {
        return shouldPatch
          ? jsonResponse(response.status, {
              error:
                data?.error?.message || data?.message || 'Volcengine request failed',
            })
          : jsonResponse(200, buildDeterministicResponse(userMessage))
      }

      const parsed = parseJsonContent(data?.choices?.[0]?.message?.content)

      if (shouldPatch) {
        if (currentViewConfig) {
          const patch = normalizeViewPatch(parsed, runtime)

          if (!patch) {
            return jsonResponse(502, {
              error: 'Model did not return a valid ViewConfig patch',
            })
          }

          const patchedViewConfig = applyViewPatch(currentViewConfig, patch, runtime)
          const compiled = compileViewConfig(patchedViewConfig, runtime)

          return jsonResponse(200, {
            ...compiled,
            agentMessage: patch.message || summarizeViewPatch(patch),
          })
        }

        const patch = normalizePatch(parsed)

        if (!patch) {
          return jsonResponse(502, {
            error: 'Model did not return a valid A2UI patch',
          })
        }

        return jsonResponse(200, {
          agentMessage: patch.message || summarizePatch(patch),
          components: applyPatch(currentComponents, patch),
        })
      }

      if (!isA2UIResponse(parsed)) {
        return jsonResponse(200, buildDeterministicResponse(userMessage))
      }

      const normalized = normalizeA2UIResponse(parsed)

      if (
        !hasMeaningfulComponents(normalized.components) ||
        hasIncompletePrimaryComponent(normalized.components)
      ) {
        return jsonResponse(200, buildDeterministicResponse(userMessage))
      }

      return jsonResponse(200, normalized)
    } catch (error) {
      if (!shouldPatch) {
        return jsonResponse(200, buildDeterministicResponse(userMessage))
      }

      return jsonResponse(500, {
        error: error instanceof Error ? error.message : 'Unknown server error',
      })
    }
  }
}

function jsonResponse(status, body) {
  return { status, body }
}

export function loadViewRuntime(configDir = resolve('config')) {
  return {
    dataManifest: readJsonFile(resolve(configDir, 'data-manifest.json')),
    templateRegistry: readJsonFile(resolve(configDir, 'view-templates.json')),
    templateFieldOrder: readJsonFile(resolve(configDir, 'template-field-order.json')),
  }
}

export function createPresetViewConfig(templateId, runtime = loadViewRuntime()) {
  const viewConfig = runtime.templateFieldOrder?.views?.[templateId]

  if (!viewConfig) {
    throw new Error(`Unknown view template: ${templateId}`)
  }

  return structuredClone(viewConfig)
}

export function applyViewPatch(viewConfig, patch, runtime = loadViewRuntime()) {
  const normalized = normalizeViewPatch(patch, runtime)

  if (!normalized || normalized.op === 'noop') {
    return structuredClone(viewConfig)
  }

  if (normalized.op === 'batch') {
    return normalized.patches.reduce((nextConfig, nextPatch) => {
      return applyViewPatch(nextConfig, nextPatch, runtime)
    }, structuredClone(viewConfig))
  }

  const next = normalizeViewConfig(viewConfig, runtime)
  const section = findViewSection(next, normalized.sectionId)

  if (!section) {
    return next
  }

  if (normalized.op === 'hideField') {
    section.fields = section.fields.filter((fieldId) => fieldId !== normalized.fieldId)
    return next
  }

  if (normalized.op === 'showField') {
    if (!section.fields.includes(normalized.fieldId)) {
      section.fields.splice(findViewInsertIndex(section.fields, normalized.position), 0, normalized.fieldId)
    }

    return next
  }

  if (normalized.op === 'moveField') {
    const sourceSection = findSectionContainingField(next, normalized.fieldId)
    const targetSection = section

    if (!sourceSection || !targetSection) {
      return next
    }

    sourceSection.fields = sourceSection.fields.filter(
      (fieldId) => fieldId !== normalized.fieldId,
    )
    targetSection.fields.splice(
      findViewInsertIndex(targetSection.fields, normalized.position),
      0,
      normalized.fieldId,
    )
    return next
  }

  if (normalized.op === 'renameSection') {
    section.title = normalized.title
    return next
  }

  return next
}

export function compileViewConfig(viewConfig, runtime = loadViewRuntime()) {
  const template = findTemplate(runtime, viewConfig.templateId)
  const fieldsById = new Map(
    (runtime.dataManifest.fields || []).map((field) => [field.id, field]),
  )
  const records = Array.isArray(runtime.dataManifest.records)
    ? runtime.dataManifest.records
    : []

  if (template.id === 'form-fill') {
    return compileFormFill(template, viewConfig, fieldsById)
  }

  if (template.id === 'list') {
    return compileList(template, viewConfig, fieldsById, records)
  }

  if (template.id === 'detail') {
    return compileDetail(template, viewConfig, fieldsById, records[0] || {})
  }

  throw new Error(`Unsupported template: ${template.id}`)
}

function normalizeViewConfig(value, runtime) {
  if (!value || typeof value !== 'object') {
    return null
  }

  const template = runtime.templateRegistry.templates.find(
    (candidate) => candidate.id === value.templateId,
  )

  if (!template) {
    return null
  }

  const allowedFieldIds = new Set(
    (runtime.dataManifest.fields || []).map((field) => field.id),
  )
  const sections = Array.isArray(value.sections)
    ? value.sections
        .map((section, index) => ({
          id: safeId(section.id, `section-${index + 1}`),
          title: text(section.title, `分组 ${index + 1}`),
          fields: Array.isArray(section.fields)
            ? section.fields.filter((fieldId) => allowedFieldIds.has(fieldId))
            : [],
        }))
        .filter((section) => section.fields.length > 0)
    : []

  if (!sections.length) {
    return null
  }

  return {
    templateId: template.id,
    sections,
  }
}

function buildDeterministicResponse(message) {
  const normalized = String(message).toLowerCase()
  const runtime = loadViewRuntime()
  const templateId = pickTemplateId(normalized)

  if (templateId) {
    const response = compileViewConfig(createPresetViewConfig(templateId, runtime), runtime)
    return {
      ...response,
      agentMessage: `已使用固定模板「${response.templateName}」生成稳定页面。`,
    }
  }

  const response = compileViewConfig(createPresetViewConfig('form-fill', runtime), runtime)
  return {
    ...response,
    agentMessage: '已使用固定模板「表单填写」生成稳定页面。',
  }
}

function readJsonFile(path) {
  if (!existsSync(path)) {
    throw new Error(`Missing config file: ${path}`)
  }

  return JSON.parse(readFileSync(path, 'utf8'))
}

function pickTemplateId(normalized) {
  if (
    normalized.includes('详情') ||
    normalized.includes('明细页') ||
    normalized.includes('表单详情')
  ) {
    return 'detail'
  }

  if (
    normalized.includes('列表') ||
    normalized.includes('表格') ||
    normalized.includes('看板') ||
    normalized.includes('订单') ||
    normalized.includes('数据')
  ) {
    return 'list'
  }

  if (
    normalized.includes('填写') ||
    normalized.includes('采集') ||
    normalized.includes('录入') ||
    normalized.includes('表单')
  ) {
    return 'form-fill'
  }

  return undefined
}

function findTemplate(runtime, templateId) {
  const template = runtime.templateRegistry.templates.find(
    (candidate) => candidate.id === templateId,
  )

  if (!template) {
    throw new Error(`Unknown template: ${templateId}`)
  }

  return template
}

function compileFormFill(template, viewConfig, fieldsById) {
  const fields = resolveSectionFields(viewConfig.sections[0], fieldsById)

  return {
    agentMessage: `已编译固定模板「${template.name}」。`,
    templateId: template.id,
    templateName: template.name,
    viewConfig,
    components: [
      {
        id: 'template-summary',
        type: 'card',
        title: template.name,
        description: template.description,
        tone: 'neutral',
        facts: [
          `模板: ${template.id}`,
          `字段数: ${fields.length}`,
          '样式: Ant Design 固定渲染',
        ],
      },
      {
        id: 'form-fill-main',
        type: 'form',
        title: template.title,
        description: template.description,
        submitLabel: template.submitLabel || '提交',
        submitAction: 'create_enterprise_form',
        fields: fields.map((field) => ({
          name: field.id,
          label: field.label,
          inputType: toFormInputType(field),
          placeholder: `请输入${field.label}`,
          options: field.options,
          required: true,
          defaultValue: field.sample,
        })),
      },
    ],
  }
}

function compileList(template, viewConfig, fieldsById, records) {
  const fields = resolveSectionFields(viewConfig.sections[0], fieldsById)

  return {
    agentMessage: `已编译固定模板「${template.name}」。`,
    templateId: template.id,
    templateName: template.name,
    viewConfig,
    components: [
      {
        id: 'template-summary',
        type: 'card',
        title: template.name,
        description: template.description,
        tone: 'neutral',
        facts: [
          `模板: ${template.id}`,
          `列数: ${fields.length}`,
          `数据行: ${records.length}`,
        ],
      },
      {
        id: 'list-main',
        type: 'table',
        title: template.title,
        columns: fields.map((field) => field.label),
        rows: records.map((record) =>
          fields.map((field) => formatFieldValue(record[field.id], field)),
        ),
      },
    ],
  }
}

function compileDetail(template, viewConfig, fieldsById, record) {
  return {
    agentMessage: `已编译固定模板「${template.name}」。`,
    templateId: template.id,
    templateName: template.name,
    viewConfig,
    components: [
      {
        id: 'template-summary',
        type: 'card',
        title: template.title,
        description: template.description,
        tone: 'neutral',
        facts: ['样式固定', '字段可替换', '分组可排序'],
      },
      ...viewConfig.sections.map((section) => {
        const fields = resolveSectionFields(section, fieldsById)

        return {
          id: section.id,
          type: 'detail',
          title: section.title,
          items: fields.map((field) => ({
            label: field.label,
            value: formatFieldValue(record[field.id] ?? field.sample, field),
          })),
        }
      }),
    ],
  }
}

function resolveSectionFields(section, fieldsById) {
  return (section?.fields || [])
    .map((fieldId) => fieldsById.get(fieldId))
    .filter(Boolean)
}

function toFormInputType(field) {
  if (ALLOWED_FIELD_TYPES.has(field.formInputType)) {
    return field.formInputType
  }

  if (field.type === 'textarea') {
    return 'textarea'
  }

  if (field.type === 'select') {
    return 'select'
  }

  if (field.type === 'currency' || field.type === 'number') {
    return 'number'
  }

  return 'text'
}

function formatFieldValue(value, field) {
  if (value === undefined || value === null || value === '') {
    return '-'
  }

  if (field.type === 'currency') {
    const amount = Number(value)

    if (Number.isFinite(amount)) {
      return `¥${amount.toLocaleString('zh-CN')}`
    }
  }

  return String(value)
}

function hasMeaningfulComponents(components) {
  return components.some((component) => {
    if (component.type === 'form') {
      return component.fields.length > 0
    }

    if (component.type === 'table') {
      return component.columns.length > 0 && component.rows.length > 0
    }

    if (component.type === 'card') {
      return Boolean(component.description || component.facts.length)
    }

    if (component.type === 'actions') {
      return component.actions.length > 0
    }

    if (component.type === 'steps') {
      return component.steps.length > 0
    }

    return component.type === 'progress'
  })
}

function hasIncompletePrimaryComponent(components) {
  return components.some((component) => {
    if (component.type === 'form') {
      return component.fields.length === 0
    }

    if (component.type === 'table') {
      return component.columns.length === 0 || component.rows.length === 0
    }

    return false
  })
}

function toChatCompletionsUrl(value) {
  const trimmed = value.replace(/\/$/, '')

  if (trimmed.endsWith('/chat/completions')) {
    return trimmed
  }

  return `${trimmed}/chat/completions`
}

function parseJsonContent(content) {
  if (typeof content !== 'string') {
    return null
  }

  try {
    return JSON.parse(content)
  } catch {
    const match = content.match(/\{[\s\S]*\}/)
    if (!match) {
      return null
    }

    try {
      return JSON.parse(match[0])
    } catch {
      return null
    }
  }
}

function isA2UIResponse(value) {
  return (
    value &&
    typeof value.agentMessage === 'string' &&
    Array.isArray(value.components)
  )
}

function normalizeA2UIResponse(schema) {
  return {
    agentMessage: String(schema.agentMessage || '已生成企业 UI。'),
    components: normalizeComponents(schema.components),
  }
}

function normalizeComponents(components) {
  return (Array.isArray(components) ? components : [])
    .filter(
      (component) =>
        component &&
        typeof component.type === 'string' &&
        ALLOWED_COMPONENT_TYPES.has(component.type),
    )
    .map((component, index) => normalizeComponent(component, index))
}

function normalizeComponent(component, index) {
  const base = pick(component, ['id', 'type', 'title', 'description'])
  base.id = safeId(component.id, `${component.type}-${index}`)
  base.type = component.type

  if (component.type === 'form') {
    return {
      ...base,
      title: text(component.title, '表单'),
      description: text(component.description, ''),
      fields: normalizeFields(component.fields),
      submitLabel: text(component.submitLabel, '提交'),
      submitAction: allowedAction(component.submitAction, 'create_enterprise_form'),
    }
  }

  if (component.type === 'detail') {
    return {
      ...base,
      title: text(component.title, '详情'),
      items: Array.isArray(component.items)
        ? component.items.map((item) => ({
            label: text(item.label, '字段'),
            value: text(item.value, ''),
          }))
        : [],
    }
  }

  if (component.type === 'actions') {
    return {
      ...base,
      title: text(component.title, '操作'),
      actions: Array.isArray(component.actions)
        ? component.actions.map((action, actionIndex) => ({
            label: text(action.label, `操作 ${actionIndex + 1}`),
            action: allowedAction(action.action, 'start_form_builder'),
            variant: ALLOWED_VARIANTS.has(action.variant)
              ? action.variant
              : 'secondary',
          }))
        : [],
    }
  }

  if (component.type === 'steps') {
    return {
      ...base,
      title: text(component.title, '流程'),
      activeStep: Number.isFinite(component.activeStep) ? component.activeStep : 0,
      steps: Array.isArray(component.steps)
        ? component.steps.map((step) => ({
            label: text(step.label, '步骤'),
            detail: text(step.detail, ''),
          }))
        : [],
    }
  }

  if (component.type === 'table') {
    const columns = normalizeTableColumns(component.columns)

    return {
      ...base,
      title: text(component.title, '表格'),
      columns,
      rows: normalizeTableRows(component.rows, columns),
    }
  }

  if (component.type === 'progress') {
    return {
      ...base,
      title: text(component.title, '进度'),
      value: Number.isFinite(component.value) ? component.value : 0,
      detail: text(component.detail, ''),
      actionLabel: text(component.actionLabel, ''),
      action: component.action ? allowedAction(component.action, undefined) : undefined,
    }
  }

  return {
    ...base,
    title: text(component.title, '信息'),
    description: text(component.description, ''),
    tone: ALLOWED_TONES.has(component.tone) ? component.tone : 'neutral',
    facts: Array.isArray(component.facts)
      ? component.facts.map(formatFact).filter(Boolean)
      : [],
  }
}

function normalizeFields(fields) {
  return (Array.isArray(fields) ? fields : [])
    .filter((field) => field && typeof field === 'object')
    .map((field, index) => ({
      name: safeId(field.name, `field_${index + 1}`),
      label: text(field.label, `字段 ${index + 1}`),
      inputType: ALLOWED_FIELD_TYPES.has(field.inputType)
        ? field.inputType
        : ALLOWED_FIELD_TYPES.has(field.type)
          ? field.type
          : 'text',
      placeholder: text(field.placeholder, ''),
      options: Array.isArray(field.options)
        ? field.options.map((option) => text(option, '')).filter(Boolean)
        : undefined,
      required: Boolean(field.required),
      defaultValue: text(field.defaultValue, ''),
    }))
}

function normalizeTableColumns(columns) {
  return Array.isArray(columns)
    ? columns
        .map((column) => {
          if (column && typeof column === 'object') {
            return text(column.label || column.title || column.name || column.key, '')
          }

          return text(column, '')
        })
        .filter(Boolean)
    : []
}

function normalizeTableRows(rows, columns) {
  if (!Array.isArray(rows)) {
    return []
  }

  return rows.map((row) => {
    if (Array.isArray(row)) {
      return row.map((cell) => text(cell, ''))
    }

    if (row && typeof row === 'object') {
      return columns.map((column) => text(row[column] ?? row[safeId(column, '')], ''))
    }

    return []
  })
}

function formatFact(fact) {
  if (fact && typeof fact === 'object') {
    const label = text(fact.label || fact.title || fact.name, '').trim()
    const value = text(fact.value ?? fact.count ?? fact.amount ?? '', '').trim()

    if (label && value) {
      return `${label}: ${value}`
    }

    return label || value
  }

  return text(fact, '').trim()
}

function buildFullSchemaMessages(userMessage, currentComponents, recentEvents) {
  return [
    {
      role: 'system',
      content: [
        '你是 A2UI 企业 UI Payload 生成器，只能返回 JSON，不要返回 Markdown。',
        '返回完整 A2UIResponse：{"agentMessage":"...","components":[...]}。',
        '这是首次生成模式。你需要根据用户需求自己决定 Payload，可生成表单、数据表格、指标卡片、进度或操作按钮。',
        uiContractText(),
        '如果用户要录入、审批、提交信息，优先生成 form 组件，submitAction 使用 create_enterprise_form。',
        '如果用户要查看数据、列表、统计或看板，优先生成 card/table/progress 组合，不要强行回退成表单模板。',
        '不要输出 HTML、CSS、React、Tailwind className、style、颜色、间距、字体、阴影。',
      ].join('\n'),
    },
    {
      role: 'user',
      content: JSON.stringify({
        task: '首次生成企业 UI Payload',
        message: userMessage,
        currentComponents,
        recentEvents: Array.isArray(recentEvents) ? recentEvents.slice(-8) : [],
      }),
    },
  ]
}

function buildPatchMessages(userMessage, currentComponents, recentEvents) {
  return [
    {
      role: 'system',
      content: [
        '你是 A2UI 企业 UI Payload 修改器，只能返回 JSON，不要返回 Markdown。',
        '这是后续编辑模式。你不能返回完整 UI Schema，只能返回 Patch。',
        'Patch 格式：{"op":"...","message":"..."}，或 {"op":"batch","message":"...","patches":[...]}。',
        '允许 op：addField, updateField, removeField, moveField, updateForm, updateTableRow, noop, batch。',
        '必须使用 currentComponents 中已有的 component id 和 field name 定位目标。',
        '除非用户明确要求重做、清空或换表单，否则只修改用户点名的位置。',
        '如果目标不明确，返回 {"op":"noop","message":"请用户确认具体字段或位置"}。',
        uiContractText(),
        '不要输出 HTML、CSS、React、Tailwind className、style、颜色、间距、字体、阴影。',
      ].join('\n'),
    },
    {
      role: 'user',
      content: JSON.stringify({
        task: '基于当前 UI 生成精确 Patch',
        userInstruction: userMessage,
        currentComponents,
        recentEvents: Array.isArray(recentEvents) ? recentEvents.slice(-8) : [],
      }),
    },
  ]
}

function buildViewPatchMessages(userMessage, currentViewConfig, runtime, recentEvents) {
  return [
    {
      role: 'system',
      content: [
        '你是 A2UI ViewConfig 修改器，只能返回 JSON，不要返回 Markdown。',
        '这是后续编辑模式。你不能返回完整 UI，也不能返回 A2UI components，只能返回 ViewPatch。',
        '允许 op：showField, hideField, moveField, renameSection, noop, batch。',
        '必须使用 currentViewConfig 中已有的 section id，字段必须来自 fieldManifest。',
        '禁止输出 HTML、CSS、React、Ant Design props、className、style、颜色、间距、字体、阴影。',
        'showField 示例：{"op":"showField","sectionId":"order-columns","fieldId":"customer.region","position":{"afterFieldId":"customer.level"},"message":"已显示所属区域。"}',
        'hideField 示例：{"op":"hideField","sectionId":"order-columns","fieldId":"customer.phone","message":"已隐藏联系电话。"}',
        'moveField 示例：{"op":"moveField","sectionId":"order-columns","fieldId":"order.amount","position":{"beforeFieldId":"customer.name"},"message":"已把订单金额移到最前。"}',
      ].join('\n'),
    },
    {
      role: 'user',
      content: JSON.stringify({
        task: '基于当前 ViewConfig 生成精确 ViewPatch',
        userInstruction: userMessage,
        currentViewConfig,
        templateRegistry: runtime.templateRegistry.templates,
        fieldManifest: runtime.dataManifest.fields,
        recentEvents: Array.isArray(recentEvents) ? recentEvents.slice(-8) : [],
      }),
    },
  ]
}

function uiContractText() {
  return [
    'UI 库约束：前端使用 Ant Design 企业组件库，只渲染组件白名单 card, form, steps, table, progress, actions。',
    '字段白名单：text, number, select, textarea。',
    '动作白名单：start_form_builder, create_enterprise_form, generate_field_blueprint, approve_field_blueprint, generate_workflow, publish_form, finish_publish, reset_demo。',
    '视觉约束：所有样式来自固定企业 UI Kit 和 design tokens；Schema 只描述业务结构，不描述视觉样式。',
    '业务约束：Payload 由 AI 根据用户意图决定，但必须能被白名单 Renderer 稳定渲染。',
    '表单字段应体现企业能力：必填、选项、字段顺序、审批、权限、数据归档。',
    '数据展示应优先使用 table 展示明细、card.facts 展示指标摘要、progress 展示进度状态。',
    'card.facts 优先输出字符串数组，例如 ["待准入: 12", "高风险: 3"]。',
    'table.columns 必须输出字符串数组；table.rows 必须输出二维字符串数组，顺序与 columns 对齐。',
  ].join('\n')
}

function normalizeViewPatch(value, runtime) {
  if (!value || typeof value !== 'object') {
    return null
  }

  if (value.op === 'batch') {
    return {
      op: 'batch',
      message: text(value.message, '已应用批量配置修改。'),
      patches: Array.isArray(value.patches)
        ? value.patches.map((patch) => normalizeViewPatch(patch, runtime)).filter(Boolean)
        : [],
    }
  }

  const allowedOps = new Set([
    'showField',
    'hideField',
    'moveField',
    'renameSection',
    'noop',
  ])

  if (!allowedOps.has(value.op)) {
    return {
      op: 'noop',
      message: text(value.message, '未识别配置修改意图，请补充说明。'),
    }
  }

  if (value.op === 'noop') {
    return {
      op: 'noop',
      message: text(value.message, '没有应用配置修改。'),
    }
  }

  const allowedFieldIds = new Set(
    (runtime.dataManifest.fields || []).map((field) => field.id),
  )
  const sectionId = safeId(value.sectionId || value.targetSectionId, '')

  if (value.op === 'renameSection') {
    return {
      op: 'renameSection',
      message: text(value.message, '已重命名分组。'),
      sectionId,
      title: text(value.title || value.sectionTitle, ''),
    }
  }

  const fieldId = text(value.fieldId || value.fieldName || value.name, '')

  if (!allowedFieldIds.has(fieldId)) {
    return {
      op: 'noop',
      message: `字段「${fieldId || 'unknown'}」不在系统字段表中，未应用修改。`,
    }
  }

  return {
    op: value.op,
    message: text(value.message, '已应用字段配置修改。'),
    sectionId,
    fieldId,
    position: normalizeViewPosition(value.position),
  }
}

function normalizeViewPosition(position) {
  if (!position || typeof position !== 'object') {
    return {}
  }

  return {
    beforeFieldId: text(position.beforeFieldId || position.beforeFieldName, '') || undefined,
    afterFieldId: text(position.afterFieldId || position.afterFieldName, '') || undefined,
  }
}

function summarizeViewPatch(patch) {
  if (patch.op === 'batch') {
    return patch.message || `已应用 ${patch.patches.length} 个配置修改。`
  }

  return patch.message || '已应用配置修改。'
}

function findViewSection(viewConfig, sectionId) {
  if (sectionId) {
    return viewConfig.sections.find((section) => section.id === sectionId)
  }

  return viewConfig.sections[0]
}

function findSectionContainingField(viewConfig, fieldId) {
  return viewConfig.sections.find((section) => section.fields.includes(fieldId))
}

function findViewInsertIndex(fields, position) {
  if (position?.beforeFieldId) {
    const index = fields.findIndex((fieldId) => fieldId === position.beforeFieldId)

    if (index !== -1) {
      return index
    }
  }

  if (position?.afterFieldId) {
    const index = fields.findIndex((fieldId) => fieldId === position.afterFieldId)

    if (index !== -1) {
      return index + 1
    }
  }

  return fields.length
}

function normalizePatch(value) {
  if (!value || typeof value !== 'object') {
    return null
  }

  if (value.op === 'batch') {
    const patches = Array.isArray(value.patches)
      ? value.patches.map(normalizePatch).filter(Boolean)
      : []

    return {
      op: 'batch',
      message: text(value.message, '已应用批量修改。'),
      patches,
    }
  }

  const allowedOps = new Set([
    'addField',
    'updateField',
    'removeField',
    'moveField',
    'updateForm',
    'updateTableRow',
    'noop',
  ])

  if (!allowedOps.has(value.op)) {
    return {
      op: 'noop',
      message: text(value.message, '未识别修改意图，请补充说明。'),
    }
  }

  if (value.op === 'addField') {
    return {
      op: 'addField',
      message: text(value.message, '已新增字段。'),
      componentId: value.componentId ? safeId(value.componentId) : undefined,
      position: normalizePosition(value.position),
      field: normalizeFields([value.field])[0],
    }
  }

  if (value.op === 'updateField') {
    return {
      op: 'updateField',
      message: text(value.message, '已更新字段。'),
      componentId: value.componentId ? safeId(value.componentId) : undefined,
      fieldName: safeId(value.fieldName || value.name || value.fieldId, ''),
      changes: normalizeFieldChanges(value.changes || {}),
    }
  }

  if (value.op === 'removeField') {
    return {
      op: 'removeField',
      message: text(value.message, '已删除字段。'),
      componentId: value.componentId ? safeId(value.componentId) : undefined,
      fieldName: safeId(value.fieldName || value.name || value.fieldId, ''),
    }
  }

  if (value.op === 'moveField') {
    return {
      op: 'moveField',
      message: text(value.message, '已移动字段。'),
      componentId: value.componentId ? safeId(value.componentId) : undefined,
      fieldName: safeId(value.fieldName || value.name || value.fieldId, ''),
      targetComponentId: value.targetComponentId ? safeId(value.targetComponentId) : undefined,
      position: normalizePosition(value.position),
    }
  }

  if (value.op === 'updateForm') {
    return {
      op: 'updateForm',
      message: text(value.message, '已更新表单。'),
      componentId: value.componentId ? safeId(value.componentId) : undefined,
      changes: pick(value.changes || {}, ['title', 'description', 'submitLabel', 'submitAction']),
    }
  }

  if (value.op === 'updateTableRow') {
    return {
      op: 'updateTableRow',
      message: text(value.message, '已更新表格行。'),
      componentId: value.componentId ? safeId(value.componentId) : undefined,
      rowIndex: Number.isInteger(value.rowIndex) ? value.rowIndex : -1,
      row: Array.isArray(value.row) ? value.row.map((cell) => text(cell, '')) : [],
    }
  }

  return {
    op: 'noop',
    message: text(value.message, '没有应用修改。'),
  }
}

function normalizePosition(position) {
  if (!position || typeof position !== 'object') {
    return {}
  }

  return {
    beforeFieldName: position.beforeFieldName
      ? safeId(position.beforeFieldName)
      : position.beforeFieldId
        ? safeId(position.beforeFieldId)
        : undefined,
    afterFieldName: position.afterFieldName
      ? safeId(position.afterFieldName)
      : position.afterFieldId
        ? safeId(position.afterFieldId)
        : undefined,
  }
}

function normalizeFieldChanges(changes) {
  const normalized = {}

  for (const key of ['name', 'label', 'placeholder', 'defaultValue']) {
    if (key in changes) {
      normalized[key] = key === 'name' ? safeId(changes[key]) : text(changes[key], '')
    }
  }

  if ('inputType' in changes || 'type' in changes) {
    const inputType = changes.inputType || changes.type
    normalized.inputType = ALLOWED_FIELD_TYPES.has(inputType) ? inputType : 'text'
  }

  if ('required' in changes) {
    normalized.required = Boolean(changes.required)
  }

  if ('options' in changes) {
    normalized.options = Array.isArray(changes.options)
      ? changes.options.map((option) => text(option, '')).filter(Boolean)
      : []
  }

  return normalized
}

function applyPatch(components, patch) {
  if (patch.op === 'batch') {
    return patch.patches.reduce((nextComponents, nextPatch) => {
      return applyPatch(nextComponents, nextPatch)
    }, components)
  }

  if (patch.op === 'noop') {
    return components
  }

  const next = structuredClone(components)

  if (patch.op === 'addField') {
    const form = findForm(next, patch.componentId)

    if (!form || !patch.field) {
      return components
    }

    const insertIndex = findInsertIndex(form.fields, patch.position)
    form.fields.splice(insertIndex, 0, patch.field)
    return normalizeComponents(next)
  }

  if (patch.op === 'updateField') {
    const field = findField(next, patch.fieldName, patch.componentId)

    if (!field) {
      return components
    }

    Object.assign(field, patch.changes)
    return normalizeComponents(next)
  }

  if (patch.op === 'removeField') {
    const form = findFormContainingField(next, patch.fieldName, patch.componentId)

    if (!form) {
      return components
    }

    form.fields = form.fields.filter((field) => field.name !== patch.fieldName)
    return normalizeComponents(next)
  }

  if (patch.op === 'moveField') {
    const sourceForm = findFormContainingField(next, patch.fieldName, patch.componentId)
    const targetForm = findForm(next, patch.targetComponentId || patch.componentId)

    if (!sourceForm || !targetForm) {
      return components
    }

    const sourceIndex = sourceForm.fields.findIndex(
      (field) => field.name === patch.fieldName,
    )

    if (sourceIndex === -1) {
      return components
    }

    const [field] = sourceForm.fields.splice(sourceIndex, 1)
    const insertIndex = findInsertIndex(targetForm.fields, patch.position)
    targetForm.fields.splice(insertIndex, 0, field)
    return normalizeComponents(next)
  }

  if (patch.op === 'updateForm') {
    const form = findForm(next, patch.componentId)

    if (!form) {
      return components
    }

    if ('title' in patch.changes) {
      form.title = text(patch.changes.title, form.title)
    }
    if ('description' in patch.changes) {
      form.description = text(patch.changes.description, form.description)
    }
    if ('submitLabel' in patch.changes) {
      form.submitLabel = text(patch.changes.submitLabel, form.submitLabel)
    }
    if ('submitAction' in patch.changes) {
      form.submitAction = allowedAction(patch.changes.submitAction, form.submitAction)
    }

    return normalizeComponents(next)
  }

  if (patch.op === 'updateTableRow') {
    const table = next.find(
      (component) =>
        component.type === 'table' &&
        (!patch.componentId || component.id === patch.componentId),
    )

    if (!table || patch.rowIndex < 0 || patch.rowIndex >= table.rows.length) {
      return components
    }

    table.rows[patch.rowIndex] = patch.row
    return normalizeComponents(next)
  }

  return components
}

function summarizePatch(patch) {
  if (patch.op === 'batch') {
    return patch.message || `已应用 ${patch.patches.length} 个修改。`
  }

  return patch.message || '已应用修改。'
}

function findForm(components, componentId) {
  return components.find(
    (component) =>
      component.type === 'form' && (!componentId || component.id === componentId),
  )
}

function findField(components, fieldName, componentId) {
  const form = findFormContainingField(components, fieldName, componentId)
  return form?.fields.find((field) => field.name === fieldName)
}

function findFormContainingField(components, fieldName, componentId) {
  return components.find(
    (component) =>
      component.type === 'form' &&
      (!componentId || component.id === componentId) &&
      component.fields.some((field) => field.name === fieldName),
  )
}

function findInsertIndex(fields, position) {
  if (position?.beforeFieldName) {
    const index = fields.findIndex((field) => field.name === position.beforeFieldName)

    if (index !== -1) {
      return index
    }
  }

  if (position?.afterFieldName) {
    const index = fields.findIndex((field) => field.name === position.afterFieldName)

    if (index !== -1) {
      return index + 1
    }
  }

  return fields.length
}

function pick(value, keys) {
  if (!value || typeof value !== 'object') {
    return {}
  }

  return Object.fromEntries(
    keys.filter((key) => key in value).map((key) => [key, value[key]]),
  )
}

function text(value, fallback) {
  if (value === undefined || value === null) {
    return fallback
  }

  return String(value)
}

function safeId(value, fallback = 'item') {
  if (value === undefined || value === null || value === '') {
    return fallback
  }

  return String(value)
    .trim()
    .replace(/[^\w\u4e00-\u9fa5-]/g, '_')
}

function allowedAction(value, fallback) {
  if (ALLOWED_ACTIONS.has(value)) {
    return value
  }

  return fallback
}
