---
tags: ["AI浪费识别", "LLM", "JSON Schema", "输出校验"]
status: current
date: 2026-12-05
---

# 浪费识别结构化输出与兼容回退

## 目标
减少 LLM 浪费识别结果的格式错误，同时不破坏使用 OpenAI-compatible 接口但不支持 JSON Schema 的既有模型。

## 可选方案
| 方案 | 说明 | 结论 |
|---|---|---|
| 仅在提示词中要求 JSON | 不改变供应商兼容性，但模型可返回不完整或多余字段 | 否决 |
| 所有接口强制 `response_format: json_schema` | 输出契约强，但不支持该能力的接口会直接失败 | 否决 |
| 优先 strict JSON Schema；端点明确拒绝时回退普通 JSON，并对响应执行相同严格结构校验 | 兼顾结构约束和旧接口可用性，失败仍不会放宽业务校验 | 采用 |

## 最终选择
浪费识别优先发送 strict JSON Schema。仅当 OpenAI-compatible 端点以明确的参数不支持错误拒绝该格式时，才用相同 messages 重试一次、移除 `response_format`；不支持状态按 endpoint 与 model 缓存。解析先要求完整 JSON 文本并验证所有必需字段、类型、枚举和无额外字段；兼容回退解析可提取围栏/前后缀 JSON，但仍必须通过同一结构契约和后续业务校验。

## 理由
提示词不能保证格式；JSON Schema 可由支持它的模型端约束输出。项目允许配置不同 OpenAI-compatible 网关，因此不能把 Structured Outputs 假定为普遍能力；显式拒绝时回退保证兼容，而解析端不因回退降低数据边界。

## 风险
能力未知的首次请求可能因端点不支持 schema 多产生一次失败调用；不规范的供应商错误信息可能无法触发回退。支持 schema 的模型若返回违约内容会进入原有修复/失败流程，不会转为成功空结果。

## 否选项
- 不对所有模型无条件依赖 Structured Outputs。
- 不在提取 JSON 后跳过字段结构或业务校验。
- 不因 JSON Schema 合法就放宽 seq 引用、要素覆盖、证据锚点、VA/ECRS 等业务规则。

## 后续
部署后分别对支持和不支持 JSON Schema 的目标端点受控验证；检查格式修复率、schema 回退率、模型错误响应分类与结构校验结果。
