/**
 * simple-scraper — 尚未接入的 connector 型 headless 设计示例
 *
 * 当前策略禁止第三方后台连接器；宿主也尚未接入此 capabilities 输入。
 * 这里只演示对显式传入数据的同步转换，不会抓取、定时运行或发布能力。
 * 可安装的 renderer 示例见相邻 hello-world 目录。
 */

/**
 * run(input) 是 QuickJS 沙箱 v1 的入口契约。
 * 必须是同步函数，返回值必须是可序列化 JSON。
 *
 * @param {{ capabilities?: Record<string, unknown> }} input
 * @returns {{ data: unknown[], generatedAt: string }}
 */
export function run(input) {
  const caps = input.capabilities ?? {};
  const scraped = [];

  // 示例：如果上游有 http 抓取结果，则转换格式
  const rawResponses = caps["demo.raw-http@1"] ?? [];
  for (const record of rawResponses) {
    if (record.data) {
      scraped.push({
        sourceId: record.providerId + ":" + String(scraped.length),
        title: "From " + (record.source ?? "unknown"),
        scrapedAt: new Date().toISOString(),
        payload: record.data
      });
    }
  }

  // 空结果也返回有效结构
  return {
    data: scraped,
    generatedAt: new Date().toISOString()
  };
}
