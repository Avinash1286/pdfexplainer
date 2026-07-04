"use node";

export interface RetryOptions {
  label: string;
  attempts?: number;
  baseDelayMs?: number;
  shouldRetry?: (error: unknown) => boolean;
}

export async function retryOperation<T>(
  operation: (attempt: number) => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? 3);
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? 1000);
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await operation(attempt);
    } catch (error) {
      lastError = error;
      if (options.shouldRetry && !options.shouldRetry(error)) {
        throw error;
      }
      if (attempt >= attempts) break;

      const jitterMs = Math.floor(Math.random() * 400);
      const delayMs = baseDelayMs * Math.pow(2, attempt - 1) + jitterMs;
      console.warn(
        `${options.label} failed on attempt ${attempt}/${attempts}; retrying in ${delayMs}ms: ${serializeError(error)}`,
      );
      await delay(delayMs);
    }
  }

  throw new Error(
    `${options.label} failed after ${attempts} attempts: ${serializeError(lastError)}`,
  );
}

export function serializeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
