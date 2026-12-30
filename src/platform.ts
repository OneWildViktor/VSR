export function createBinaryFileUrl(bytes: Uint8Array, mimeType: string): string {
  const blob = new Blob([bytes as unknown as BlobPart], { type: mimeType });
  return URL.createObjectURL(blob);
}

export function triggerBinaryFileDownload(url: string, filename: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/** Save a file via the standard browser download flow. */
export function saveBinaryFile(options: {
  bytes: Uint8Array;
  filename: string;
  mimeType: string;
}): void {
  const { bytes, filename, mimeType } = options;
  const url = createBinaryFileUrl(bytes, mimeType);
  triggerBinaryFileDownload(url, filename);
  window.setTimeout(() => URL.revokeObjectURL(url), 15_000);
}
