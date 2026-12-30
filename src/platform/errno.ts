export const isErrno = (error: unknown, ...codes: string[]) =>
  error instanceof Error && "code" in error && codes.includes(error.code as string);
