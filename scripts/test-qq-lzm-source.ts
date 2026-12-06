/**
 * 明明音乐 QQ 音源适配器自检脚本
 * 用法：node --experimental-strip-types scripts/test-qq-lzm-source.ts
 */
import { resolveQqPlayUrlFromLzm, isLzmQqSourceEnabled } from '../server/utils/qq_lzm_source.ts'

const cases = [
  ['0039MnYb0qxYhV', '晴天'],
  ['0027oMO61wWi55', '发如雪'],
  ['004Z8Ihr0JIu5s', '七里香']
]

console.log('lzm 音源启用:', isLzmQqSourceEnabled())
for (const [mid, name] of cases) {
  const startedAt = Date.now()
  try {
    const url = await resolveQqPlayUrlFromLzm({ songmid: mid })
    const head = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(15000) })
    console.log(`✓ ${name} ${mid} ${Date.now() - startedAt}ms -> ${head.status} ${head.headers.get('content-length')} bytes`)
    console.log(`  ${url}`)
  } catch (error: any) {
    console.log(`✗ ${name} ${mid} -> ${error?.message}`)
  }
}
