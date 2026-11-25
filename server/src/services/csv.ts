export function toSafeCsv(
  headers: Array<string | number>,
  rows: Array<Array<string | number>>
): string {
  const escape = (value: string | number) => {
    let text = String(value);
    if (/^\s*[=+\-@]/.test(text)) {
      text = `'${text}`;
    }
    if (text.includes(',') || text.includes('"') || text.includes('\n')) {
      return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
  };

  return [headers, ...rows]
    .map((row) => row.map((cell) => escape(cell)).join(','))
    .join('\n');
}
