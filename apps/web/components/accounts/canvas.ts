/** Four numbers of two bytes, left, top, width and height, and then a PNG. */
export async function draw(canvas: HTMLCanvasElement, bytes: Uint8Array<ArrayBuffer>) {
  const at = new DataView(bytes.buffer, bytes.byteOffset);
  const picture = await createImageBitmap(new Blob([bytes.subarray(8)], { type: "image/png" }));
  canvas.getContext("2d")!.drawImage(picture, at.getUint16(0), at.getUint16(2));
  picture.close();
}
/** Whether a picture shows the whole screen, so nothing before it matters. */
export function isWhole(canvas: { width: number; height: number }, bytes: Uint8Array) {
  const at = new DataView(bytes.buffer, bytes.byteOffset);
  return at.getUint16(4) >= canvas.width && at.getUint16(6) >= canvas.height;
}
