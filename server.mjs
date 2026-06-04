import { createServer } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createServer as createViteServer } from 'vite'

const env = loadEnvFile(resolve('.env'))
const apiKey = env.apiKey || env.API_KEY || env.VOLCENGINE_API_KEY
const baseurl = env.baseurl || env.BASE_URL || env.VOLCENGINE_BASE_URL
const model = env.model || env.MODEL || env.VOLCENGINE_MODEL || 'ark-code-latest'
const port = Number(env.PORT || 5173)
const host = env.HOST || '127.0.0.1'
const ALLOWED_COMPONENT_TYPES = new Set([
  'card',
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
const deterministicConfig = loadDeterministicConfig(
  resolve('config/a2ui-deterministic.json'),
)

const vite = await createViteServer({
  server: { middlewareMode: true },
  appType: 'spa',
})

const server = createServer(async (req, res) => {
  if (req.url === '/api/a2ui-agent' && req.method === 'POST') {
    await handleA2UIAgent(req, res)
    return
  }

  vite.middlewares(req, res)
})

server.listen(port, host, () => {
  console.log(`A2UI dev server: http://${host}:${port}/`)
})

async function handleA2UIAgent(req, res) {
  try {
    const body = await readJson(req)
    const userMessage = String(body.message || '').trim()
    const context = body.context || {}
    const currentComponents = Array.isArray(context.currentComponents)
      ? normalizeComponents(context.currentComponents)
      : []
    const shouldPatch = hasEditableForm(currentComponents)

    if (!userMessage) {
      sendJson(res, 400, { error: 'Missing message' })
      return
    }

    if (shouldPatch) {
      const patch = buildDeterministicPatch(userMessage, currentComponents)
      const patchedComponents = applyPatch(currentComponents, patch)

      sendJson(res, 200, {
        agentMessage: patch.message || summarizePatch(patch),
        components: patchedComponents,
      })
      return
    }

    sendJson(res, 200, buildDeterministicResponse(userMessage))
    return

    const response = await fetch(toChatCompletionsUrl(baseurl), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages: shouldPatch
          ? buildPatchMessages(userMessage, currentComponents, context.recentEvents)
          : buildFullSchemaMessages(userMessage, currentComponents, context.recentEvents),
        temperature: 0.2,
      }),
    })

    const data = await response.json()

    if (!response.ok) {
      sendJson(res, response.status, {
        error: data?.error?.message || data?.message || 'Volcengine request failed',
      })
      return
    }

    const content = data?.choices?.[0]?.message?.content
    const parsed = parseJsonContent(content)

    if (shouldPatch) {
      const patch = normalizePatch(parsed)

      if (!patch) {
        sendJson(res, 502, {
          error: 'Model did not return a valid A2UI patch',
          raw: content,
        })
        return
      }

      const patchedComponents = applyPatch(currentComponents, patch)

      sendJson(res, 200, {
        agentMessage: patch.message || summarizePatch(patch),
        components: patchedComponents,
      })
      return
    }

    if (!isA2UIResponse(parsed)) {
      sendJson(res, 502, {
        error: 'Model did not return a valid A2UI response',
        raw: content,
      })
      return
    }

    sendJson(res, 200, normalizeA2UIResponse(parsed))
  } catch (error) {
    sendJson(res, 500, {
      error: error instanceof Error ? error.message : 'Unknown server error',
    })
  }
}

function loadEnvFile(path) {
  if (!existsSync(path)) {
    return {}
  }

  return readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .reduce((acc, line) => {
      const trimmed = line.trim()

      if (!trimmed || trimmed.startsWith('#')) {
        return acc
      }

      const index = trimmed.indexOf('=')

      if (index === -1) {
        return acc
      }

      const key = trimmed.slice(0, index).trim()
      const value = trimmed
        .slice(index + 1)
        .trim()
        .replace(/^['"]|['"]$/g, '')

      acc[key] = value
      return acc
    }, {})
}

function loadDeterministicConfig(path) {
  if (!existsSync(path)) {
    throw new Error(`Missing deterministic config: ${path}`)
  }

  const parsed = JSON.parse(readFileSync(path, 'utf8'))
  const templates = Array.isArray(parsed.templates)
    ? parsed.templates.map(normalizeConfiguredTemplate).filter(Boolean)
    : []
  const patchRules = Array.isArray(parsed.patchRules)
    ? parsed.patchRules.map(normalizeConfiguredPatchRule).filter(Boolean)
    : []

  if (!templates.length) {
    throw new Error('Deterministic config must include at least one template.')
  }

  return {
    templates,
    patchRules,
  }
}

function normalizeConfiguredTemplate(template, index) {
  if (!template || typeof template !== 'object') {
    return null
  }

  const [component] = normalizeComponents([
    {
      id: template.id || `configured-template-${index + 1}`,
      type: 'form',
      title: template.title,
      description: template.description,
      fields: template.fields,
      submitLabel: '提交表单',
      submitAction: 'create_enterprise_form',
    },
  ])

  if (!component) {
    return null
  }

  return {
    id: component.id,
    default: Boolean(template.default),
    intentKeywords: normalizeKeywords(template.intentKeywords),
    title: component.title,
    description: component.description,
    fields: component.fields,
  }
}

function normalizeConfiguredPatchRule(rule, index) {
  if (!rule || typeof rule !== 'object') {
    return null
  }

  return {
    id: safeId(rule.id, `patch-rule-${index + 1}`),
    op: text(rule.op, 'noop'),
    intentKeywords: normalizeKeywords(rule.intentKeywords),
    duplicateFieldName: rule.duplicateFieldName
      ? safeId(rule.duplicateFieldName)
      : undefined,
    duplicateMessage: text(rule.duplicateMessage, ''),
    targetFieldNames: normalizeFieldNames(rule.targetFieldNames),
    position: normalizeConfiguredPatchPosition(rule.position),
    field: rule.field ? normalizeFields([rule.field])[0] : undefined,
    changes: rule.changes && typeof rule.changes === 'object' ? rule.changes : {},
    message: text(rule.message, ''),
  }
}

function normalizeKeywords(keywords) {
  return Array.isArray(keywords)
    ? keywords.map((keyword) => text(keyword, '').trim()).filter(Boolean)
    : []
}

function normalizeFieldNames(names) {
  return Array.isArray(names)
    ? names.map((name) => safeId(name, '')).filter(Boolean)
    : []
}

function normalizeConfiguredPatchPosition(position) {
  if (!position || typeof position !== 'object') {
    return {}
  }

  return {
    beforeFieldName: position.beforeFieldName
      ? safeId(position.beforeFieldName)
      : undefined,
    afterFieldName: position.afterFieldName
      ? safeId(position.afterFieldName)
      : undefined,
    beforeAnyFieldName: normalizeFieldNames(position.beforeAnyFieldName),
    afterAnyFieldName: normalizeFieldNames(position.afterAnyFieldName),
  }
}

function toChatCompletionsUrl(value) {
  const trimmed = value.replace(/\/$/, '')

  if (trimmed.endsWith('/chat/completions')) {
    return trimmed
  }

  return `${trimmed}/chat/completions`
}

function readJson(req) {
  return new Promise((resolveRequest, reject) => {
    let body = ''

    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      try {
        resolveRequest(body ? JSON.parse(body) : {})
      } catch (error) {
        reject(error)
      }
    })
  })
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
    agentMessage: String(schema.agentMessage || '已生成企业表单 UI。'),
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
    return {
      ...base,
      title: text(component.title, '表格'),
      columns: Array.isArray(component.columns)
        ? component.columns.map((column) => text(column, '列'))
        : [],
      rows: Array.isArray(component.rows)
        ? component.rows.map((row) =>
            Array.isArray(row) ? row.map((cell) => text(cell, '')) : [],
          )
        : [],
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
      ? component.facts.map((fact) => text(fact, '')).filter(Boolean)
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

function buildFullSchemaMessages(userMessage, currentComponents, recentEvents) {
  return [
    {
      role: 'system',
      content: [
        '你是 A2UI 企业表单生成器，只能返回 JSON，不要返回 Markdown。',
        '返回完整 A2UIResponse：{"agentMessage":"...","components":[...]}。',
        '这是首次生成模式，可以生成完整 UI。',
        uiContractText(),
        '优先生成 form 组件，submitAction 使用 create_enterprise_form。',
        '不要输出 HTML、CSS、React、Tailwind className、style、颜色、间距、字体、阴影。',
      ].join('\n'),
    },
    {
      role: 'user',
      content: JSON.stringify({
        task: '首次生成企业表单 UI',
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
        '你是 A2UI 企业表单 Schema 修改器，只能返回 JSON，不要返回 Markdown。',
        '这是后续编辑模式。你不能返回完整 UI Schema，只能返回 Patch。',
        'Patch 格式：{"op":"...","message":"..."}，或 {"op":"batch","message":"...","patches":[...]}。',
        '允许 op：addField, updateField, removeField, moveField, updateForm, updateTableRow, noop, batch。',
        '必须使用 currentComponents 中已有的 component id 和 field name 定位目标。',
        '除非用户明确要求重做、清空或换表单，否则只修改用户点名的位置。',
        '如果目标不明确，返回 {"op":"noop","message":"请用户确认具体字段或位置"}。',
        uiContractText(),
        '不要输出 HTML、CSS、React、Tailwind className、style、颜色、间距、字体、阴影。',
        'addField 示例：{"op":"addField","componentId":"expense-form","position":{"beforeFieldName":"invoice_file"},"field":{"name":"invoice_type","label":"发票类型","inputType":"select","required":true,"options":["专票","普票","电子发票"]},"message":"已新增发票类型字段。"}',
        'updateField 示例：{"op":"updateField","fieldName":"amount","changes":{"required":true},"message":"已将报销金额设为必填。"}',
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

function uiContractText() {
  return [
    'UI 库约束：前端使用 Ant Design 企业组件库，只渲染组件白名单 card, form, steps, table, progress, actions。',
    '字段白名单：text, number, select, textarea。',
    '动作白名单：start_form_builder, create_enterprise_form, generate_field_blueprint, approve_field_blueprint, generate_workflow, publish_form, finish_publish, reset_demo。',
    '视觉约束：所有样式来自固定企业 UI Kit 和 design tokens；Schema 只描述业务结构，不描述视觉样式。',
    '表单字段应体现企业能力：必填、选项、字段顺序、审批、权限、数据归档。',
  ].join('\n')
}

function hasEditableForm(components) {
  return components.some((component) => component.type === 'form')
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
      targetSectionId: value.targetSectionId ? safeId(value.targetSectionId) : undefined,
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

function buildDeterministicResponse(message) {
  const normalized = normalizeIntent(message)
  const template = pickTemplateFromConfig(normalized)

  return normalizeA2UIResponse({
    agentMessage: `已生成「${template.title}」。相同输入会稳定返回同一套 Ant Design 表单 Schema。`,
    components: [
      {
        id: template.id,
        type: 'form',
        title: template.title,
        description: template.description,
        submitLabel: '提交表单',
        submitAction: 'create_enterprise_form',
        fields: template.fields,
      },
    ],
  })
}

function buildDeterministicPatch(message, components) {
  const normalized = normalizeIntent(message)
  const form = findForm(components)

  if (!form) {
    return {
      op: 'noop',
      message: '当前没有可编辑表单，请先输入一个企业表单需求。',
    }
  }

  const rule = deterministicConfig.patchRules.find((candidate) =>
    includesAny(normalized, candidate.intentKeywords),
  )

  if (rule) {
    return buildPatchFromRule(rule, form)
  }

  return {
    op: 'noop',
    message: '没有识别到可应用的确定性修改，请明确要新增、删除或修改的字段。',
  }
}

function pickTemplateFromConfig(normalized) {
  return (
    deterministicConfig.templates.find((template) =>
      includesAny(normalized, template.intentKeywords),
    ) ||
    deterministicConfig.templates.find((template) => template.default) ||
    deterministicConfig.templates[0]
  )
}

function buildPatchFromRule(rule, form) {
  if (rule.duplicateFieldName && form.fields.some((field) => field.name === rule.duplicateFieldName)) {
    return {
      op: 'noop',
      message: rule.duplicateMessage || '当前表单已经包含该字段，UI 保持不变。',
    }
  }

  if (rule.op === 'addField') {
    return normalizePatch({
      op: 'addField',
      componentId: form.id,
      position: resolveConfiguredPosition(rule.position, form),
      field: rule.field,
      message: rule.message,
    })
  }

  if (rule.op === 'updateField') {
    return normalizePatch({
      op: 'updateField',
      componentId: form.id,
      fieldName: findExistingField(form, rule.targetFieldNames || []),
      changes: rule.changes || {},
      message: rule.message,
    })
  }

  if (rule.op === 'removeField') {
    return normalizePatch({
      op: 'removeField',
      componentId: form.id,
      fieldName: findExistingField(form, rule.targetFieldNames || []),
      message: rule.message,
    })
  }

  return {
    op: 'noop',
    message: rule.message || '该规则暂不支持应用。',
  }
}

function resolveConfiguredPosition(position, form) {
  if (!position || typeof position !== 'object') {
    return {}
  }

  return {
    beforeFieldName: Array.isArray(position.beforeAnyFieldName)
      ? findExistingField(form, position.beforeAnyFieldName)
      : position.beforeFieldName,
    afterFieldName: Array.isArray(position.afterAnyFieldName)
      ? findExistingField(form, position.afterAnyFieldName)
      : position.afterFieldName,
  }
}

function normalizeIntent(message) {
  return String(message).trim().toLowerCase()
}

function includesAny(value, keywords) {
  return keywords.some((keyword) => value.includes(keyword.toLowerCase()))
}

function findExistingField(form, names) {
  return names.find((name) => form.fields.some((field) => field.name === name)) || names[0]
}

function sendJson(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
  })
  res.end(JSON.stringify(body))
}
