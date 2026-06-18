import assert from 'node:assert/strict'
import test from 'node:test'
import { handleA2UIAction } from '../src/a2ui.ts'

test('create_enterprise_form action advances to the field blueprint step', () => {
  const response = handleA2UIAction('create_enterprise_form', {
    formName: '员工费用报销申请',
    department: '财务部',
    formType: '审批表单',
    approvalMode: '直属上级 + 财务',
    requirements: '金额超过 5000 元需要 CFO 加签',
  })

  assert.match(response.agentMessage, /已创建/)
  assert.ok(
    response.components.some(
      (component) => component.type === 'actions' && component.title === '下一步',
    ),
  )
  assert.ok(
    response.components.some(
      (component) =>
        component.type === 'steps' &&
        component.steps.some((step) => step.label === '字段'),
    ),
  )
})

test('generate_field_blueprint action returns a field table', () => {
  const response = handleA2UIAction('generate_field_blueprint')
  const table = response.components.find((component) => component.type === 'table')

  assert.ok(table)
  assert.equal(table.title, '字段蓝图')
  assert.ok(table.rows.length > 0)
})
