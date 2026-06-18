# A2UI Product Requirements Document

## 1. 背景

企业系统里经常已经存在完整数据和标准页面，但客户会要求二开：同一类页面保持原有视觉风格和组件规范，只改变展示字段、字段顺序、分组、列配置或少量文案。传统让 AI 直接生成页面代码或组件 schema 的方式不可控，容易出现样式漂移、字段幻觉、布局变化和多轮修改后结构不稳定。

A2UI 的产品方向是把 AI 从“页面生成器”降级为“受控配置修改器”：AI 只能帮助选择固定模板或生成 `ViewPatch`，最终 UI 始终由字段字典、固定模板、Compiler 和 Ant Design Renderer 决定。

## 2. 产品目标

1. 支持用户用自然语言生成企业二开页面。
2. 页面样式、组件库、布局规范保持稳定，不由 AI 控制。
3. 支持多轮会话修改展示字段、字段顺序和详情分组。
4. 输出结果可校验、可回放、可测试，并能逐步替换 mock 数据源为真实业务系统。

## 3. 非目标

1. 不支持 AI 直接生成 HTML、CSS、React、Ant Design props、`className` 或 `style`。
2. 不支持客户自由设计页面布局。
3. 不在当前 MVP 实现权限系统、真实数据库持久化、正式 MCP 数据源和发布审批流。
4. 不把 prompt 或 few-shot 作为稳定性的唯一边界。

## 4. 核心原则

### 4.1 AI 只能决定展示什么

AI 可以选择模板、显示字段、隐藏字段、移动字段、重命名分组。AI 不能决定页面怎么展示。

### 4.2 模板固定

当前 MVP 固定 3 个模板：

- `form-fill`: 表单填写
- `list`: 列表
- `detail`: 表单详情

模板定义位于 `config/view-templates.json`。

### 4.3 字段白名单

所有字段必须来自 `config/data-manifest.json`。字段定义包括：

- `id`
- `label`
- `type`
- `sample`
- `options`
- `formInputType`

AI 输出不存在的字段时，后端必须拒绝或转为 `noop`。

### 4.4 ViewConfig 是稳定配置源

页面的业务结构由 `ViewConfig` 表达：

```json
{
  "templateId": "list",
  "sections": [
    {
      "id": "order-columns",
      "title": "客户订单列表",
      "fields": ["customer.name", "customer.level", "order.amount"]
    }
  ]
}
```

当前 mock 配置位于 `config/template-field-order.json`。

### 4.5 Compiler 是稳定性边界

`Compiler` 将 `ViewConfig` 编译成前端可渲染的 `A2UIResponse`。同一份字段字典、模板、样例数据和 `ViewConfig` 应得到稳定输出。

Compiler 当前位于 `serverCore.mjs`。

## 5. 当前 MVP 功能范围

### 5.1 首轮生成

用户输入页面需求后，系统根据关键词选择固定模板：

- 包含“详情”“表单详情”“明细页”时选择 `detail`
- 包含“列表”“表格”“看板”“订单”“数据”时选择 `list`
- 包含“填写”“采集”“录入”“表单”时选择 `form-fill`
- 无明确意图时默认 `form-fill`

首轮生成不接受 AI 自由 schema，固定走：

```text
User request
  -> fixed template selection
  -> mocked ViewConfig
  -> Compiler
  -> A2UIResponse
  -> Ant Design Renderer
```

### 5.2 多轮修改

后续编辑请求必须基于当前 `ViewConfig`。AI 只允许输出 `ViewPatch`：

- `showField`
- `hideField`
- `moveField`
- `renameSection`
- `batch`
- `noop`

系统流程：

```text
User edit request
  -> current ViewConfig from conversation state
  -> AI ViewPatch
  -> ViewPatch validation
  -> updated ViewConfig
  -> Compiler
  -> A2UIResponse
  -> Ant Design Renderer
```

### 5.3 Ant Design Renderer

前端只渲染白名单组件：

- `card` -> `Card`
- `form` -> `Form`, `Input`, `Select`, `Input.TextArea`, `Button`
- `detail` -> `Descriptions`
- `steps` -> `Steps`
- `table` -> `Table`
- `progress` -> `Progress`
- `actions` -> `Button`

## 6. 用户流程

### 6.1 生成列表页

1. 用户输入：“做一个客户订单列表页面”。
2. 系统选择 `list` 模板。
3. 系统读取 mock ViewConfig。
4. Compiler 输出 Ant Design 表格 schema。
5. 前端展示固定样式列表。

### 6.2 多轮隐藏字段

1. 当前页面为 `list` 模板。
2. 用户输入：“隐藏客户等级”。
3. AI 输出 `hideField` ViewPatch。
4. 后端校验 `customer.level` 存在于字段字典。
5. 后端从 `ViewConfig.sections[0].fields` 移除字段。
6. Compiler 重新生成列表 schema。
7. 前端表格列减少，但样式保持不变。

### 6.3 多轮调整字段顺序

1. 用户输入：“把订单金额放到最前面”。
2. AI 输出 `moveField` ViewPatch。
3. 后端应用到 `ViewConfig`。
4. Compiler 重新生成表格列顺序。

## 7. 数据与配置

### 7.1 字段字典

文件：`config/data-manifest.json`

当前 mock 字段包括客户名称、客户等级、负责销售、联系电话、所属区域、最近订单日期、订单金额、订单状态、备注。

### 7.2 模板注册表

文件：`config/view-templates.json`

当前模板包括表单填写、列表、表单详情。

### 7.3 模板字段排序

文件：`config/template-field-order.json`

当前按模板 mock 默认字段顺序和分组。

## 8. 稳定性要求

1. 首轮生成必须返回固定模板编译结果。
2. 多轮修改必须修改 `ViewConfig`，不得直接 patch 编译后的组件。
3. 所有字段必须来自字段字典。
4. 输出不得包含样式控制字段。
5. 空字段、空表格、空详情分组不得进入最终可展示 UI。
6. 同一 `ViewConfig` 编译结果应保持稳定。
7. 编译后的 UI 必须只包含 Renderer 白名单组件。

## 9. 验收标准

### 9.1 自动化测试

当前测试应覆盖：

- 首轮请求即使有 AI 配置，也使用固定模板 compiler。
- `form-fill` 按 mock 字段顺序生成表单。
- `list` 按 mock 字段顺序生成表格。
- `detail` 按 mock 分组生成详情块。
- `ViewPatch` 能在编译前修改 `ViewConfig`。
- AI `ViewPatch` 应用后重新编译，输出稳定表格列。

### 9.2 手动验证

本地运行：

```bash
npm run dev
```

访问：

```text
http://127.0.0.1:5173/
```

应能打开页面，看到输入区、Ant Design Renderer 和 Payload 展示按钮。

## 10. 后续路线

### 10.1 接入真实数据源

把 `config/data-manifest.json` 替换为 MCP 或后端接口：

```text
get_data_manifest(pageId, customerId)
get_template_registry()
get_current_view_config(viewId)
save_view_config(viewId, config)
```

### 10.2 完整 Validator

补齐：

- 字段权限校验
- 模板区域兼容性校验
- section 为空校验
- 重复字段策略
- 字段类型与模板组件兼容性

### 10.3 客户级配置持久化

把 `ViewConfig` 保存为客户级配置，支持草稿、预览、发布和回滚。

### 10.4 更细粒度二开能力

在不改变样式的前提下支持：

- 字段别名
- 默认筛选条件
- 列宽策略
- 分组重命名
- 表格排序字段
- 详情页关联列表

## 11. 当前状态

当前项目已完成 MVP 主干：

```text
fixed templates
  + data manifest
  + mocked ViewConfig
  + ViewConfig patch
  + Compiler
  + Ant Design Renderer
```

尚未完成真实 MCP 数据源、客户配置持久化、完整权限校验和发布流程。
