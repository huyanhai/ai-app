/** Convert a configured context window in K to tokens. */
export const contextWindowTokens = (value: unknown = 128) =>
  Number(value) * 1024;
