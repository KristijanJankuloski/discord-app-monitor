export interface Logger {
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

export function createLogger(
  secrets: string[],
  write: (line: string) => void = (line: string) => console.log(line),
): Logger {
  const active: string[] = secrets.filter((s: string) => s.length > 0);

  function redact(line: string): string {
    let out: string = line;
    for (const secret of active) out = out.split(secret).join('[redacted]');
    return out;
  }

  function emit(level: string, msg: string, fields?: Record<string, unknown>): void {
    let line: string;
    try {
      line = JSON.stringify({ time: new Date().toISOString(), level, msg, ...fields });
    } catch {
      line = JSON.stringify({ time: new Date().toISOString(), level, msg });
    }
    write(redact(line));
  }

  return {
    info: (msg: string, fields?: Record<string, unknown>): void => emit('info', msg, fields),
    warn: (msg: string, fields?: Record<string, unknown>): void => emit('warn', msg, fields),
    error: (msg: string, fields?: Record<string, unknown>): void => emit('error', msg, fields),
  };
}
