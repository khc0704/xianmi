// Minimal structured logger: one JSON object per line on stdout/stderr. No dependencies.
import type { LogLevel } from './config';

export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(event: string, fields?: LogFields): void;
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  /** A logger that adds `fields` to every line. */
  child(fields: LogFields): Logger;
}

const RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

export interface LoggerOptions {
  level: LogLevel;
  base?: LogFields;
  /** Line sink; defaults to stdout (debug/info) and stderr (warn/error). */
  write?: (line: string, level: Exclude<LogLevel, 'silent'>) => void;
}

const defaultWrite = (line: string, level: Exclude<LogLevel, 'silent'>) => {
  (level === 'warn' || level === 'error' ? process.stderr : process.stdout).write(line + '\n');
};

export function createLogger(opts: LoggerOptions): Logger {
  const min = RANK[opts.level];
  const base = opts.base ?? {};
  const write = opts.write ?? defaultWrite;
  const emit = (level: Exclude<LogLevel, 'silent'>, event: string, fields?: LogFields) => {
    if (RANK[level] < min) return;
    let line: string;
    try {
      line = JSON.stringify({ ts: new Date().toISOString(), lvl: level, ev: event, ...base, ...fields }, errorReplacer);
    } catch {
      line = JSON.stringify({ ts: new Date().toISOString(), lvl: level, ev: event, note: 'unserializable fields' });
    }
    write(line, level);
  };
  return {
    debug: (e, f) => emit('debug', e, f),
    info: (e, f) => emit('info', e, f),
    warn: (e, f) => emit('warn', e, f),
    error: (e, f) => emit('error', e, f),
    child: (fields) => createLogger({ ...opts, base: { ...base, ...fields } }),
  };
}

export const silentLogger: Logger = createLogger({ level: 'silent' });

function errorReplacer(_key: string, value: unknown): unknown {
  if (value instanceof Error) return { name: value.name, message: value.message, stack: value.stack };
  return value;
}
