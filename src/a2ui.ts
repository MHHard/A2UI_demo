export type A2UIField = {
  name: string
  label: string
  inputType: 'text' | 'number' | 'select' | 'textarea'
  placeholder?: string
  options?: string[]
  required?: boolean
  defaultValue?: string
}

export type A2UIComponent =
  | {
      id: string
      type: 'card'
      title: string
      description: string
      tone?: 'neutral' | 'success' | 'warning'
      facts?: string[]
    }
  | {
      id: string
      type: 'detail'
      title: string
      items: Array<{
        label: string
        value: string
      }>
    }
  | {
      id: string
      type: 'form'
      title: string
      description?: string
      fields: A2UIField[]
      submitLabel: string
      submitAction: A2UIAction
    }
  | {
      id: string
      type: 'steps'
      title: string
      activeStep: number
      steps: Array<{
        label: string
        detail: string
      }>
    }
  | {
      id: string
      type: 'table'
      title: string
      columns: string[]
      rows: string[][]
      rowAction?: A2UIAction
    }
  | {
      id: string
      type: 'progress'
      title: string
      value: number
      detail: string
      actionLabel?: string
      action?: A2UIAction
    }
  | {
      id: string
      type: 'actions'
      title: string
      actions: Array<{
        label: string
        action: A2UIAction
        variant?: 'primary' | 'secondary'
      }>
    }

export type A2UIAction =
  | 'start_form_builder'
  | 'create_enterprise_form'
  | 'generate_field_blueprint'
  | 'approve_field_blueprint'
  | 'generate_workflow'
  | 'publish_form'
  | 'finish_publish'
  | 'reset_demo'

export type A2UIResponse = {
  agentMessage: string
  components: A2UIComponent[]
  templateId?: string
  templateName?: string
  viewConfig?: {
    templateId: string
    sections: Array<{
      id: string
      title: string
      fields: string[]
    }>
  }
}

export type A2UIEvent = {
  id: number
  actor: 'user' | 'agent' | 'system'
  text: string
}

export type FormDraft = {
  formName?: string
  department?: string
  formType?: string
  approvalMode?: string
  requirements?: string
}

export function createWelcomeResponse(): A2UIResponse {
  return {
    agentMessage:
      '输入一个企业 UI 或数据展示需求，AI 会生成受控 Payload，右侧用固定 Ant Design Renderer 渲染。',
    components: [],
  }
}

export function runMockAgent(message: string): A2UIResponse {
  const normalized = message.toLowerCase()

  if (
    normalized.includes('表单') ||
    normalized.includes('form') ||
    normalized.includes('审批') ||
    normalized.includes('报销') ||
    normalized.includes('请假') ||
    normalized.includes('采购')
  ) {
    return startFormBuilderResponse()
  }

  if (normalized.includes('a2ui') || normalized.includes('schema')) {
    return {
      agentMessage: 'A2UI 的关键不是让模型生成页面代码，而是让模型生成稳定的企业 UI 指令。',
      components: [
        {
          id: 'schema-card',
          type: 'card',
          title: 'A2UI 表单协议层',
          description:
            'Agent 输出 message、components 和 actions。前端只渲染白名单组件，并把用户操作回传给 Action handler 或后端工作流。',
          facts: ['message', 'components[]', 'submitAction', 'payload'],
        },
        {
          id: 'schema-actions',
          type: 'actions',
          title: '继续演示',
          actions: [
            {
              label: '进入表单搭建',
              action: 'start_form_builder',
              variant: 'primary',
            },
          ],
        },
      ],
    }
  }

  return {
    agentMessage: '我没有识别到明确的企业表单目标，先给你一个通用表单搭建配置。',
    components: [enterpriseFormConfig()],
  }
}

export function handleA2UIAction(
  action: A2UIAction,
  payload: Record<string, FormDataEntryValue> = {},
): A2UIResponse {
  switch (action) {
    case 'start_form_builder':
      return startFormBuilderResponse()
    case 'create_enterprise_form':
      return formCreatedResponse(payloadToFormDraft(payload))
    case 'generate_field_blueprint':
      return fieldBlueprintResponse()
    case 'approve_field_blueprint':
      return approvedBlueprintResponse()
    case 'generate_workflow':
      return workflowResponse()
    case 'publish_form':
      return publishProgressResponse()
    case 'finish_publish':
      return finalPublishResponse()
    case 'reset_demo':
      return createWelcomeResponse()
    default:
      return createWelcomeResponse()
  }
}

function startFormBuilderResponse(): A2UIResponse {
  return {
    agentMessage: '好的，我先把企业表单需求变成一个可配置的搭建界面。',
    components: [
      {
        id: 'form-builder-steps',
        type: 'steps',
        title: '企业表单搭建流程',
        activeStep: 0,
        steps: [
          { label: '需求', detail: '确认表单类型、部门、审批方式' },
          { label: '字段', detail: '生成字段、校验和权限蓝图' },
          { label: '流程', detail: '配置审批节点和通知规则' },
          { label: '发布', detail: '生成预览并启用表单' },
          { label: '运营', detail: '跟踪填写、审批和异常数据' },
        ],
      },
      enterpriseFormConfig(),
    ],
  }
}

function enterpriseFormConfig(): A2UIComponent {
  return {
    id: 'enterprise-form-config',
    type: 'form',
    title: '企业表单配置',
    description: '先定义业务目标。后续可以接入真实字段库、组织架构、权限系统和流程引擎。',
    submitLabel: '生成表单蓝图',
    submitAction: 'create_enterprise_form',
    fields: [
      {
        name: 'formName',
        label: '表单名称',
        inputType: 'text',
        placeholder: '例如：员工费用报销申请',
        required: true,
      },
      {
        name: 'department',
        label: '使用部门',
        inputType: 'select',
        options: ['财务部', '人事部', '采购部', '销售部', '全公司'],
        defaultValue: '财务部',
      },
      {
        name: 'formType',
        label: '表单类型',
        inputType: 'select',
        options: ['审批表单', '信息采集', '任务派发表', '客户登记', '资产盘点'],
        defaultValue: '审批表单',
      },
      {
        name: 'approvalMode',
        label: '审批方式',
        inputType: 'select',
        options: ['直属上级 + 财务', '部门负责人', '多级审批', '无需审批'],
        defaultValue: '直属上级 + 财务',
      },
      {
        name: 'requirements',
        label: '业务规则',
        inputType: 'textarea',
        placeholder: '例如：金额超过 5000 元需要 CFO 加签，必须上传发票，手机端可填写',
      },
    ],
  }
}

function formCreatedResponse(form: FormDraft): A2UIResponse {
  const title = form.formName || '未命名企业表单'

  return {
    agentMessage: `表单「${title}」已创建。我会先生成字段蓝图，方便你确认表单结构。`,
    components: [
      {
        id: 'created-card',
        type: 'card',
        title,
        description: `部门：${form.department || '财务部'}。类型：${
          form.formType || '审批表单'
        }。审批：${form.approvalMode || '直属上级 + 财务'}。`,
        tone: 'success',
        facts: [
          `规则：${form.requirements || '移动端可填写，提交后进入审批流'}`,
          '下一步需要确认字段、校验规则和查看权限。',
        ],
      },
      {
        id: 'form-steps-created',
        type: 'steps',
        title: '企业表单搭建流程',
        activeStep: 1,
        steps: [
          { label: '需求', detail: '基础需求已收集' },
          { label: '字段', detail: '等待生成字段蓝图' },
          { label: '流程', detail: '未开始' },
          { label: '发布', detail: '未开始' },
          { label: '运营', detail: '未开始' },
        ],
      },
      {
        id: 'created-actions',
        type: 'actions',
        title: '下一步',
        actions: [
          {
            label: '生成字段蓝图',
            action: 'generate_field_blueprint',
            variant: 'primary',
          },
          {
            label: '重新配置',
            action: 'reset_demo',
            variant: 'secondary',
          },
        ],
      },
    ],
  }
}

function fieldBlueprintResponse(): A2UIResponse {
  return {
    agentMessage: '字段蓝图已生成。真实产品里，这里应该支持拖拽排序、字段权限和条件显隐。',
    components: [
      {
        id: 'field-blueprint',
        type: 'table',
        title: '字段蓝图',
        columns: ['字段', '类型', '校验', '权限'],
        rows: [
          ['申请人', '成员选择', '自动带出当前用户', '本人可见，审批人可见'],
          ['所属部门', '组织字段', '自动带出部门', '本人可见，审批人可见'],
          ['费用类型', '下拉选择', '必填', '本人填写'],
          ['报销金额', '金额', '必填，必须大于 0', '本人填写，财务可改'],
          ['发票附件', '文件上传', '金额大于 0 必传', '本人上传，财务审核'],
          ['事由说明', '多行文本', '不少于 10 字', '全流程可见'],
        ],
      },
      {
        id: 'field-actions',
        type: 'actions',
        title: '审核字段',
        actions: [
          {
            label: '确认字段蓝图',
            action: 'approve_field_blueprint',
            variant: 'primary',
          },
          {
            label: '重新配置',
            action: 'start_form_builder',
            variant: 'secondary',
          },
        ],
      },
    ],
  }
}

function approvedBlueprintResponse(): A2UIResponse {
  return {
    agentMessage: '字段蓝图已确认。我会继续生成审批流程和通知规则。',
    components: [
      {
        id: 'approved-steps',
        type: 'steps',
        title: '企业表单搭建流程',
        activeStep: 2,
        steps: [
          { label: '需求', detail: '完成' },
          { label: '字段', detail: '字段蓝图已确认' },
          { label: '流程', detail: '准备生成' },
          { label: '发布', detail: '未开始' },
          { label: '运营', detail: '未开始' },
        ],
      },
      {
        id: 'approved-actions',
        type: 'actions',
        title: '生成流程',
        actions: [
          {
            label: '生成审批流程',
            action: 'generate_workflow',
            variant: 'primary',
          },
        ],
      },
    ],
  }
}

function workflowResponse(): A2UIResponse {
  return {
    agentMessage: '审批流程已生成。它表达的是企业表单真正需要的规则、责任人和异常处理。',
    components: [
      {
        id: 'workflow-table',
        type: 'table',
        title: '审批与通知流程',
        columns: ['节点', '处理人', '规则', '通知'],
        rows: [
          ['提交', '申请人', '校验必填字段和附件', '提交成功通知本人'],
          ['直属上级审批', '申请人直属上级', '金额小于 5000 元可直接通过', '待办通知审批人'],
          ['财务复核', '财务专员', '检查发票、金额、科目', '驳回时通知申请人'],
          ['CFO 加签', 'CFO', '金额大于等于 5000 元触发', '加签待办通知'],
          ['归档', '系统', '写入报销台账并生成编号', '完成通知申请人'],
        ],
      },
      {
        id: 'workflow-actions',
        type: 'actions',
        title: '进入发布',
        actions: [
          {
            label: '发布表单',
            action: 'publish_form',
            variant: 'primary',
          },
        ],
      },
    ],
  }
}

function publishProgressResponse(): A2UIResponse {
  return {
    agentMessage: '表单发布任务已启动。MVP 先展示状态，真实版本可接表单引擎、权限系统和数据表。',
    components: [
      {
        id: 'publish-progress',
        type: 'progress',
        title: '发布进度',
        value: 86,
        detail: '字段结构、审批流程、移动端布局已生成，等待权限策略确认。',
        actionLabel: '完成发布',
        action: 'finish_publish',
      },
      {
        id: 'publish-table',
        type: 'table',
        title: '发布检查清单',
        columns: ['检查项', '状态', '说明'],
        rows: [
          ['字段结构', '完成', '6 个核心字段已生成'],
          ['审批流程', '完成', '含条件加签和驳回通知'],
          ['移动端布局', '完成', '单列填写，附件组件置底'],
          ['权限策略', '待确认', '财务可编辑金额和科目'],
        ],
      },
    ],
  }
}

function finalPublishResponse(): A2UIResponse {
  return {
    agentMessage: '企业表单已发布。这个闭环证明了 A2UI 可以把自然语言需求推进成可上线的业务表单。',
    components: [
      {
        id: 'final-card',
        type: 'card',
        title: '表单发布完成',
        description:
          '用户从一句业务需求开始，Agent 依次生成表单配置、字段蓝图、审批流程、发布检查和最终启用状态。',
        tone: 'success',
        facts: ['可接组织架构', '可接流程引擎', '可扩展字段组件库'],
      },
      {
        id: 'final-actions',
        type: 'actions',
        title: '继续测试',
        actions: [
          {
            label: '重新开始',
            action: 'reset_demo',
            variant: 'primary',
          },
        ],
      },
    ],
  }
}

function payloadToFormDraft(payload: Record<string, FormDataEntryValue>): FormDraft {
  return Object.fromEntries(
    Object.entries(payload).map(([key, value]) => [key, String(value)]),
  )
}
