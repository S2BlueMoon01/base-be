export class ApiEnvelope<T> {
  constructor(
    readonly data: T,
    readonly meta?: Record<string, unknown>,
  ) {}
}

export function envelope<T>(data: T, meta?: Record<string, unknown>): ApiEnvelope<T> {
  return new ApiEnvelope(data, meta);
}
