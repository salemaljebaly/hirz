/** Hands bytes to the browser as a file to keep. */
export function saveBytes(name: string, content: BlobPart, type = "application/octet-stream") {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
export const saveFile = (name: string, content: string) => saveBytes(name, content, "text/plain");
