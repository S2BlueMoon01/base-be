export function prismaErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const candidate = error as { name?: unknown; code?: unknown };
  if (candidate.name !== 'PrismaClientKnownRequestError' || typeof candidate.code !== 'string') {
    return undefined;
  }
  return candidate.code;
}
