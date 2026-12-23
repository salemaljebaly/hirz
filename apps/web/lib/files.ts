import { saveBytes } from "./save-file";

export type GivenFile = { name: string; size: number; data: string };

/** What is in a file, in base64, the way a secret holds it. It is read here and not sent anywhere yet. */
export const readFile = (file: File) =>
  new Promise<GivenFile>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () =>
      resolve({ name: file.name, size: file.size, data: String(reader.result).split(",")[1] ?? "" });
    reader.readAsDataURL(file);
  });

/** Gives a secret that is a file back as that file. */
export const saveHeld = (name: string, base64: string) =>
  saveBytes(
    name,
    Uint8Array.from(atob(base64), (one) => one.charCodeAt(0)),
  );
