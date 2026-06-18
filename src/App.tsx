import { useMemo, useState } from 'react'
import {
  Button,
  Card,
  ConfigProvider,
  Descriptions,
  Empty,
  Form,
  Input,
  Progress,
  Select,
  Space,
  Steps,
  Table,
  Tag,
  theme,
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import './App.css'
import {
  type A2UIAction,
  type A2UIComponent,
  type A2UIEvent,
  type A2UIResponse,
  createWelcomeResponse,
  handleA2UIAction,
} from './a2ui'

function App() {
  const initialResponse = useMemo(() => createWelcomeResponse(), [])
  const [input, setInput] = useState('')
  const [events, setEvents] = useState<A2UIEvent[]>([
    {
      id: 1,
      actor: 'agent',
      text: initialResponse.agentMessage,
    },
  ])
  const [components, setComponents] = useState<A2UIComponent[]>(
    initialResponse.components,
  )
  const [viewConfig, setViewConfig] = useState<A2UIResponse['viewConfig']>(
    initialResponse.viewConfig,
  )
  const [isThinking, setIsThinking] = useState(false)
  const [showPayload, setShowPayload] = useState(false)

  function commitAgentResponse(response: A2UIResponse, systemText?: string) {
    setEvents((current) => [
      ...current,
      ...(systemText
        ? [
            {
              id: Date.now() - 1,
              actor: 'system' as const,
              text: systemText,
            },
          ]
        : []),
      {
        id: Date.now(),
        actor: 'agent',
        text: response.agentMessage,
      },
    ])
    setComponents(response.components)
    setViewConfig(response.viewConfig)
  }

  async function requestAgent(
    message: string,
    currentEvents: A2UIEvent[],
  ): Promise<A2UIResponse> {
    const response = await fetch('/api/a2ui-agent', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message,
        context: {
          currentComponents: components,
          currentViewConfig: viewConfig,
          recentEvents: currentEvents.slice(-8),
        },
      }),
    })

    if (!response.ok) {
      const error = await response.json().catch(() => ({}))
      throw new Error(error.error || 'Agent request failed')
    }

    return response.json()
  }

  async function submitMessage(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const message = input.trim()

    if (!message) {
      return
    }

    const nextEvents: A2UIEvent[] = [
      ...events,
      {
        id: Date.now(),
        actor: 'user',
        text: message,
      },
    ]

    setEvents(nextEvents)
    setInput('')
    setIsThinking(true)

    try {
      const response = await requestAgent(message, nextEvents)
      commitAgentResponse(response, 'AI payload engine')
    } catch (error) {
      commitAgentResponse(
        {
          agentMessage: `这次修改没有成功应用，当前 UI 已保留。原因：${
            error instanceof Error ? error.message : 'unknown error'
          }`,
          components,
        },
        'Schema engine failed',
      )
    } finally {
      setIsThinking(false)
    }
  }

  function runAction(
    action: A2UIAction,
    payload?: Record<string, FormDataEntryValue>,
  ) {
    const response = handleA2UIAction(action, payload)

    setEvents((current) => [
      ...current,
      {
        id: Date.now(),
        actor: 'system',
        text: `Action: ${action} ${payload ? JSON.stringify(payload) : ''}`,
      },
      {
        id: Date.now() + 1,
        actor: 'agent',
        text: response.agentMessage,
      },
    ])
    setComponents(response.components)
    setViewConfig(response.viewConfig)
  }

  const payload = {
    uiKit: 'Ant Design',
    mode: 'current-schema',
    viewConfig,
    components,
  }

  return (
    <ConfigProvider
      theme={{
        algorithm: theme.defaultAlgorithm,
        token: {
          borderRadius: 8,
          colorPrimary: '#2563eb',
          colorSuccess: '#16a34a',
          colorWarning: '#d97706',
          fontFamily:
            'Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        },
        components: {
          Button: {
            controlHeight: 44,
            borderRadius: 8,
          },
          Card: {
            borderRadiusLG: 8,
          },
          Input: {
            controlHeight: 44,
            borderRadius: 8,
          },
          Select: {
            controlHeight: 44,
            borderRadius: 8,
          },
        },
      }}
    >
      <main className="shell">
        <section
          className={`workspace ${showPayload ? 'with-payload' : ''}`}
          aria-label="A2UI MVP workspace"
        >
          <section className="input-stage">
            <header className="panel-header">
              <p className="eyebrow">A2UI MVP</p>
              <h1>企业 UI Payload 生成</h1>
              <p>
                左侧输入自然语言需求，AI 决定 Payload，右侧用固定 Ant Design
                Renderer 渲染白名单 UI。
              </p>
            </header>

            <form className="composer" onSubmit={submitMessage}>
              <label htmlFor="agent-message">自然语言需求</label>
              <div>
                <input
                  id="agent-message"
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  placeholder="例如：帮我做一个客户订单数据看板"
                />
                <button type="submit" disabled={isThinking}>
                  {isThinking ? '生成中' : '发送'}
                </button>
              </div>
            </form>

            <section className="conversation" aria-label="Conversation">
              {events.map((event) => (
                <article className={`message ${event.actor}`} key={event.id}>
                  <span>{event.actor}</span>
                  <p>{event.text}</p>
                </article>
              ))}
              {isThinking && (
                <article className="message agent thinking">
                  <span>agent</span>
                  <p>正在生成稳定 UI Schema...</p>
                </article>
              )}
            </section>
          </section>

          <section className="ui-stage" aria-label="Generated interface">
            <div className="stage-toolbar">
              <div>
                <p className="eyebrow">Ant Design Renderer</p>
                <h2>UI 渲染</h2>
              </div>
              <Button onClick={() => setShowPayload((value) => !value)}>
                {showPayload ? '收起 Payload' : '展示 Payload'}
              </Button>
            </div>

            {components.length ? (
              <A2UIRenderer components={components} onAction={runAction} />
            ) : (
              <Card className="empty-render-card">
                <Empty
                  description="输入一个企业 UI 或数据展示需求后，这里会直接渲染 Ant Design UI"
                />
              </Card>
            )}
          </section>

          {showPayload && (
            <aside className="payload-stage" aria-label="Payload">
              <div className="stage-toolbar">
                <div>
                  <p className="eyebrow">Payload</p>
                  <h2>Schema</h2>
                </div>
                <Button onClick={() => setShowPayload(false)}>收起</Button>
              </div>
              <pre>{JSON.stringify(payload, null, 2)}</pre>
            </aside>
          )}
        </section>
      </main>
    </ConfigProvider>
  )
}

function A2UIRenderer({
  components,
  onAction,
}: {
  components: A2UIComponent[]
  onAction: (
    action: A2UIAction,
    payload?: Record<string, FormDataEntryValue>,
  ) => void
}) {
  return (
    <div className="component-stack">
      {components.map((component) => {
        if (component.type === 'card') {
          return (
            <Card className="generated-card" key={component.id} title={component.title}>
              <p>{component.description}</p>
              {component.facts && (
                <Space className="fact-list" size={[8, 8]} wrap>
                  {component.facts.map((fact, factIndex) => (
                    <Tag key={`${component.id}-fact-${factIndex}`}>{fact}</Tag>
                  ))}
                </Space>
              )}
            </Card>
          )
        }

        if (component.type === 'form') {
          return (
            <Card className="generated-card generated-form" key={component.id} title={component.title}>
              <div className="component-heading">
                {component.description && <p>{component.description}</p>}
              </div>
              <Form
                layout="vertical"
                className="antd-form"
                onFinish={(values) => onAction(component.submitAction, values)}
              >
                <div className="field-grid">
                  {component.fields.map((field, fieldIndex) => (
                    <Form.Item
                      className={field.inputType === 'textarea' ? 'wide' : ''}
                      key={`${component.id}-${field.name}-${fieldIndex}`}
                      name={field.name}
                      label={field.label}
                      initialValue={field.defaultValue || field.options?.[0]}
                      rules={
                        field.required
                          ? [{ required: true, message: `请填写${field.label}` }]
                          : undefined
                      }
                    >
                      {field.inputType === 'select' ? (
                        <Select
                          options={field.options?.map((option, optionIndex) => ({
                            label: option,
                            value: option,
                            key: `${field.name}-${option}-${optionIndex}`,
                          }))}
                          placeholder={field.placeholder}
                        />
                      ) : field.inputType === 'textarea' ? (
                        <Input.TextArea
                          autoSize={{ minRows: 3, maxRows: 6 }}
                          placeholder={field.placeholder}
                        />
                      ) : field.inputType === 'number' ? (
                        <Input type="number" placeholder={field.placeholder} />
                      ) : (
                        <Input placeholder={field.placeholder} />
                      )}
                    </Form.Item>
                  ))}
                </div>
                <Button type="primary" htmlType="submit">
                  {component.submitLabel}
                </Button>
              </Form>
            </Card>
          )
        }

        if (component.type === 'detail') {
          return (
            <Card className="generated-card" key={component.id} title={component.title}>
              <Descriptions
                bordered
                column={{ xs: 1, sm: 2, lg: 2 }}
                items={component.items.map((item, index) => ({
                  key: `${component.id}-${item.label}-${index}`,
                  label: item.label,
                  children: item.value || '-',
                }))}
                size="middle"
              />
            </Card>
          )
        }

        if (component.type === 'steps') {
          return (
            <Card className="generated-card" key={component.id} title={component.title}>
              <Steps
                orientation="vertical"
                current={component.activeStep}
                items={component.steps.map((step) => ({
                  title: step.label,
                  description: step.detail,
                }))}
              />
            </Card>
          )
        }

        if (component.type === 'table') {
          const columns: ColumnsType<Record<string, string>> = component.columns.map(
            (column, columnIndex) => ({
              title: column,
              dataIndex: `column_${columnIndex}`,
              key: `column_${columnIndex}`,
            }),
          )
          const data = component.rows.map((row, rowIndex) => ({
            key: `${component.id}-row-${rowIndex}`,
            ...Object.fromEntries(
              row.map((cell, cellIndex) => [`column_${cellIndex}`, cell]),
            ),
          }))

          return (
            <Card className="generated-card" key={component.id} title={component.title}>
              <Table
                columns={columns}
                dataSource={data}
                pagination={false}
                size="middle"
                scroll={{ x: true }}
              />
            </Card>
          )
        }

        if (component.type === 'progress') {
          const nextAction = component.action

          return (
            <Card className="generated-card" key={component.id} title={component.title}>
              <div className="progress-heading">
                <strong>{component.value}%</strong>
              </div>
              <Progress percent={component.value} status="active" />
              <p>{component.detail}</p>
              {nextAction && (
                <Button type="primary" onClick={() => onAction(nextAction)}>
                  {component.actionLabel || '继续'}
                </Button>
              )}
            </Card>
          )
        }

        if (component.type === 'actions') {
          return (
            <Card className="generated-card action-card" key={component.id} title={component.title}>
              <Space className="action-row" size={[10, 10]} wrap>
                {component.actions.map((item, index) => (
                  <Button
                    type={item.variant === 'primary' ? 'primary' : 'default'}
                    key={`${component.id}-${item.action}-${index}`}
                    onClick={() => onAction(item.action)}
                  >
                    {item.label}
                  </Button>
                ))}
              </Space>
            </Card>
          )
        }

        return null
      })}
    </div>
  )
}

export default App
