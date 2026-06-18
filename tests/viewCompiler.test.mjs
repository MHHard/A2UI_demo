import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyViewPatch,
  compileViewConfig,
  createPresetViewConfig,
  loadViewRuntime,
} from '../serverCore.mjs'

test('compiles form-fill template with configured field order', () => {
  const runtime = loadViewRuntime()
  const viewConfig = createPresetViewConfig('form-fill', runtime)
  const response = compileViewConfig(viewConfig, runtime)
  const form = response.components.find((component) => component.type === 'form')

  assert.ok(form)
  assert.equal(form.title, '客户信息采集表')
  assert.deepEqual(
    form.fields.map((field) => field.name),
    ['customer.name', 'customer.level', 'customer.owner', 'customer.phone', 'order.remark'],
  )
})

test('compiles list template into a stable Ant Design table schema', () => {
  const runtime = loadViewRuntime()
  const viewConfig = createPresetViewConfig('list', runtime)
  const response = compileViewConfig(viewConfig, runtime)
  const table = response.components.find((component) => component.type === 'table')

  assert.ok(table)
  assert.equal(table.title, '客户订单列表')
  assert.deepEqual(table.columns, ['客户名称', '客户等级', '最近订单日期', '订单金额', '订单状态'])
  assert.equal(table.rows.length, 4)
})

test('compiles detail template into fixed detail sections', () => {
  const runtime = loadViewRuntime()
  const viewConfig = createPresetViewConfig('detail', runtime)
  const response = compileViewConfig(viewConfig, runtime)
  const details = response.components.filter((component) => component.type === 'detail')

  assert.equal(details.length, 2)
  assert.equal(details[0].title, '基础信息')
  assert.deepEqual(
    details[0].items.map((item) => item.label),
    ['客户名称', '客户等级', '负责销售', '联系电话'],
  )
  assert.equal(details[1].title, '交易信息')
})

test('applies ViewConfig patch before compiling stable list schema', () => {
  const runtime = loadViewRuntime()
  const viewConfig = createPresetViewConfig('list', runtime)
  const patched = applyViewPatch(viewConfig, {
    op: 'moveField',
    sectionId: 'order-columns',
    fieldId: 'order.amount',
    position: { beforeFieldId: 'customer.name' },
  })
  const response = compileViewConfig(patched, runtime)
  const table = response.components.find((component) => component.type === 'table')

  assert.deepEqual(patched.sections[0].fields, [
    'order.amount',
    'customer.name',
    'customer.level',
    'order.lastDate',
    'order.status',
  ])
  assert.deepEqual(table.columns, ['订单金额', '客户名称', '客户等级', '最近订单日期', '订单状态'])
})
