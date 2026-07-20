/**
 * API 调用层 — 恢复昨晚原始版本
 * 核心：type hint schema（string/string[]/object[cols]）+ json_object + 单次调用
 */
import { framework } from '../data/framework.js'

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions'
const REQUEST_TIMEOUT = 120000

function buildSystemPrompt() {
  const frameworkDesc = framework.map(dim => {
    const fieldsDesc = dim.fields.map(f => {
      let typeHint
      switch (f.type) {
        case 'text': typeHint = 'string'; break
        case 'tags': typeHint = 'string[]'; break
        case 'list': typeHint = 'string[]'; break
        case 'keyvalue': typeHint = 'object'; break
        case 'table': typeHint = `object[${f.columns?.join(',')}]`; break
        case 'formula': typeHint = 'string'; break
        case 'chart': typeHint = '{labels,series[{name,color,data}],unit}'; break
        default: typeHint = 'string';
      }
      return `"${f.key}":${typeHint}`
    }).join(',')
    return `"${dim.id}":{${fieldsDesc}}`
  }).join(',')

  return `你是25年经验的资深采购总监，精通供应链管理和成本工程。

分析原则：每个判断有数字支撑，每个成本项拆解到可验证的底层，建议具体到供应商名和金额。

输出纯JSON（无markdown标记），结构：{"category":"","generatedAt":"","dimensions":{${frameworkDesc}}}`
}

function buildUserPrompt(category) {
  return `请深度分析品类「${category}」，输出12维度采购专业洞察：

1. 品类定义：物理构成拆解（成分/材质/规格/重量占比）、SKU矩阵、技术参数
2. 市场规模：细分品类规模(2025-2026)、增速、进出口、价格带
3. 产业链：各环节企业+产能+毛利率、利润池、瓶颈节点
4. 竞争格局：头部企业+市占率+产能+财务、供应商能力矩阵评分
5. 成本拆解：BOM逐层拆解到原材料+第一性原理分析+价格联动公式+Should-Cost+优化矩阵+TCO
6. 技术工艺：工序详解+参数+设备投资+良率+技术路线图
7. 质量标准：国标+准入认证+检验方案+溯源+质量成本
8. 寻源策略：产业集群+供应商池+报价对比+谈判筹码+切换成本
9. 风险矩阵：量化影响+预警指标+对冲方案+黑天鹅预案
10. 采购策略：合同策略+降本量化+TCO优化+90天行动+KPI体系
11. 期货走势：品种快照+12月折线图数据(chart格式)+价差+季节性+预测+套保+采购时机
12. 企业财报：头部企业营收/净利/毛利率/ROE/负债率+财务健康度+投资建议

数据时间：2025-2026年，期货为2026年7月最新，图表数据覆盖2025.07-2026.06共12月。
每字段不少于2句。表格/列表带具体数字。chart字段格式：{labels:[12个],series:[{name,color,data:[12个]}],unit}`
}

export async function generateInsights(category, apiKey, onProgress) {
  const key = apiKey || import.meta.env.VITE_DEEPSEEK_API_KEY || ''

  if (!key) throw new Error('NO_API_KEY')

  const systemPrompt = buildSystemPrompt()
  const userPrompt = buildUserPrompt(category)

  if (onProgress) onProgress('正在向AI引擎提交分析请求...')

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT)

  try {
    if (onProgress) onProgress('AI正在深度分析中（预计40-70秒，请耐心等待）...')

    const response = await fetch(DEEPSEEK_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${key}`,
      },
      body: JSON.stringify({
        model: 'deepseek-chat',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.3,
        max_tokens: 12000,
        response_format: { type: 'json_object' },
      }),
      signal: controller.signal,
    })

    clearTimeout(timeoutId)

    if (!response.ok) {
      const errText = await response.text().catch(() => '')
      if (response.status === 401) throw new Error('API密钥无效，请联系管理员更新')
      if (response.status === 429) throw new Error('请求过于频繁（429），请等待1分钟后重试')
      if (response.status >= 500) throw new Error('AI引擎服务暂时不可用，请稍后重试')
      throw new Error(`API错误(${response.status})：${errText.substring(0, 100)}`)
    }

    const data = await response.json()
    const content = data.choices?.[0]?.message?.content

    if (!content) throw new Error('AI引擎返回内容为空，请重试')

    if (onProgress) onProgress('正在解析分析结果...')

    let result
    try {
      result = JSON.parse(content)
    } catch {
      const jsonMatch = content.match(/\{[\s\S]*\}/)
      if (jsonMatch) {
        result = JSON.parse(jsonMatch[0])
      } else {
        throw new Error('无法解析分析结果，原始返回格式异常。请重试')
      }
    }

    if (!result.dimensions) result.dimensions = {}
    framework.forEach(dim => {
      if (!result.dimensions[dim.id]) result.dimensions[dim.id] = {}
      dim.fields.forEach(field => {
        if (result.dimensions[dim.id][field.key] === undefined) {
          result.dimensions[dim.id][field.key] = field.type === 'list' || field.type === 'tags' || field.type === 'table' ? [] : field.type === 'keyvalue' ? {} : field.type === 'chart' ? { labels: [], series: [], unit: '' } : ''
        }
      })
    })

    if (!result.category) result.category = category
    if (!result.generatedAt) result.generatedAt = new Date().toISOString().split('T')[0]

    if (onProgress) onProgress('分析完成！正在渲染报告...')

    return result
  } catch (err) {
    clearTimeout(timeoutId)
    if (err.name === 'AbortError') {
      throw new Error('分析请求超时（超过120秒），可能因为网络较慢或品类信息较复杂。建议：①切换WiFi重试 ②使用更精确的品类关键词')
    }
    throw err
  }
}
