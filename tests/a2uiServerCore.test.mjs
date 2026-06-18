import assert from 'node:assert/strict'
import test from 'node:test'
import { createAgentResponder } from '../serverCore.mjs'

test('falls back to a deterministic schema when AI config is missing', async () => {
  const respondToAgent = createAgentResponder({
    apiKey: '',
    baseurl: '',
    model: 'ark-code-latest',
  })

  const response = await respondToAgent({
    message: '帮我搭建一个员工费用报销审批表',
    context: {},
  })

  const form = response.body.components.find((component) => component.type === 'form')

  assert.equal(response.status, 200)
  assert.match(response.body.agentMessage, /固定模板|稳定/)
  assert.ok(form)
  assert.ok(form.fields.length >= 4)
})

test('uses fixed template compiler for initial form requests even when AI config exists', async () => {
  const respondToAgent = createAgentResponder({
    apiKey: 'test-key',
    baseurl: 'https://example.test',
    model: 'ark-code-latest',
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  agentMessage: 'AI 自由生成表单',
                  components: [
                    {
                      id: 'ai-form',
                      type: 'form',
                      title: '自由表单',
                      submitLabel: '提交',
                      submitAction: 'create_enterprise_form',
                      fields: [{ name: 'free_field', label: '自由字段', inputType: 'text' }],
                    },
                  ],
                }),
              },
            },
          ],
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      ),
  })

  const response = await respondToAgent({
    message: '做一个客户信息表单填写页面',
    context: {},
  })
  const form = response.body.components.find((component) => component.type === 'form')

  assert.equal(response.status, 200)
  assert.equal(response.body.templateId, 'form-fill')
  assert.deepEqual(
    form.fields.map((field) => field.name),
    ['customer.name', 'customer.level', 'customer.owner', 'customer.phone', 'order.remark'],
  )
})

test('falls back to a deterministic schema when initial AI schema is empty after normalization', async () => {
  const respondToAgent = createAgentResponder({
    apiKey: 'test-key',
    baseurl: 'https://example.test',
    model: 'ark-code-latest',
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  agentMessage: '已生成客户订单数据看板',
                  components: [
                    { type: 'card' },
                    { type: 'table', columns: [], rows: [] },
                  ],
                }),
              },
            },
          ],
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      ),
  })

  const response = await respondToAgent({
    message: '帮我做一个客户订单数据看板',
    context: {},
  })

  assert.equal(response.status, 200)
  assert.match(response.body.agentMessage, /本地模板|稳定/)
  assert.ok(response.body.components.some((component) => component.type === 'table'))
  assert.ok(
    response.body.components.some(
      (component) => component.type === 'table' && component.columns.length > 0,
    ),
  )
})

test('falls back to a deterministic schema when an AI dashboard includes an empty table', async () => {
  const respondToAgent = createAgentResponder({
    apiKey: 'test-key',
    baseurl: 'https://example.test',
    model: 'ark-code-latest',
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  agentMessage: '已生成客户订单数据看板',
                  components: [
                    {
                      id: 'summary',
                      type: 'card',
                      title: '订单概览',
                      description: '今日订单概览',
                      facts: ['订单: 128'],
                    },
                    {
                      id: 'progress',
                      type: 'progress',
                      title: '目标完成',
                      value: 76,
                      detail: '目标完成 76%',
                    },
                    { id: 'orders', type: 'table', title: '订单明细', columns: [], rows: [] },
                  ],
                }),
              },
            },
          ],
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      ),
  })

  const response = await respondToAgent({
    message: '帮我做一个客户订单数据看板',
    context: {},
  })

  const table = response.body.components.find((component) => component.type === 'table')

  assert.equal(response.status, 200)
  assert.match(response.body.agentMessage, /本地模板|稳定/)
  assert.ok(table)
  assert.ok(table.columns.length > 0)
  assert.ok(table.rows.length > 0)
})

test('applies AI ViewConfig patch to an existing compiled view', async () => {
  const currentViewConfig = {
    templateId: 'list',
    sections: [
      {
        id: 'order-columns',
        title: '客户订单列表',
        fields: [
          'customer.name',
          'customer.level',
          'order.lastDate',
          'order.amount',
          'order.status',
        ],
      },
    ],
  }
  const respondToAgent = createAgentResponder({
    apiKey: 'test-key',
    baseurl: 'https://example.test',
    model: 'ark-code-latest',
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  op: 'hideField',
                  sectionId: 'order-columns',
                  fieldId: 'customer.level',
                  message: '已隐藏客户等级字段。',
                }),
              },
            },
          ],
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      ),
  })

  const response = await respondToAgent({
    message: '隐藏客户等级',
    context: { currentViewConfig },
  })
  const table = response.body.components.find((component) => component.type === 'table')

  assert.equal(response.status, 200)
  assert.equal(response.body.templateId, 'list')
  assert.deepEqual(response.body.viewConfig.sections[0].fields, [
    'customer.name',
    'order.lastDate',
    'order.amount',
    'order.status',
  ])
  assert.deepEqual(table.columns, ['客户名称', '最近订单日期', '订单金额', '订单状态'])
})
