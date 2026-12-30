export interface LogSink {
  write(chunk: string): unknown;
}

export interface RequestLogEntry {
  method: string;
  url: string;
  statusCode: number;
  durationMs: number;
  errorCategory?: string;
}

/**
 * 脱敏访问日志：仅写 method、去掉 query 的 path、状态码、耗时和错误类别。
 */
export function writeAccessLog(sink: LogSink, entry: RequestLogEntry): void {
  const cleanPath = entry.url.split('?')[0]?.split('#')[0] || '/';
  const line: Record<string, unknown> = {
    method: entry.method,
    path: cleanPath,
    statusCode: entry.statusCode,
    durationMs: Math.round(entry.durationMs * 100) / 100,
  };
  if (entry.errorCategory) line.errorCategory = entry.errorCategory;
  sink.write(`${JSON.stringify(line)}\n`);
}
