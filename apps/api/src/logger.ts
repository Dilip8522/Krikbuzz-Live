export type LogLevel = 'info' | 'warn' | 'error' | 'debug';

function emit(level: LogLevel, msg: string, meta?: Record<string, unknown>): void {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    msg,
    ...meta,
  });
  if (level === 'error') {
    process.stderr.write(line + '\n');
  } else if (process.env.NODE_ENV !== 'test' || level === 'warn') {
    process.stdout.write(line + '\n');
  }
}

export const logger = {
  info: (msg: string, meta?: Record<string, unknown>) => emit('info', msg, meta),
  warn: (msg: string, meta?: Record<string, unknown>) => emit('warn', msg, meta),
  error: (msg: string, meta?: Record<string, unknown>) => emit('error', msg, meta),
  debug: (msg: string, meta?: Record<string, unknown>) => emit('debug', msg, meta),
};
