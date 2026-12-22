/**
 * Fills a printf-style format, like a small `util.format` that also runs in web extensions: `%s` as text,
 * `%d` as a number, `%o`, `%O` and `%j` as JSON, and `%%` as a percent sign. Extra arguments are appended.
 */
export function formatMessage(format: string, ...args: unknown[]): string {
  const remaining = [...args];
  const filled = format.replace(/%[sdoOj%]/g, (specifier) => {
    if (specifier === "%%") {
      return "%";
    }

    if (remaining.length === 0) {
      return specifier;
    }

    const value = remaining.shift();
    switch (specifier) {
      case "%s":
        return String(value);
      case "%d":
        return String(Number(value));
      default:
        return JSON.stringify(value);
    }
  });
  return [filled, ...remaining.map(String)].join(" ");
}
