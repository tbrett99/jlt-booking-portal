export const OFFER_FILE_ACCEPT =
  "image/jpeg,image/png,image/webp,application/pdf";
export const MAX_OFFER_FILE_BYTES = 5 * 1024 * 1024;
export type OfferFile = {
  fileName: string;
  mimeType: "image/jpeg" | "image/png" | "image/webp" | "application/pdf";
  base64: string;
};
export function fileSelectionError(
  files: File[],
  maxFiles: number,
  aggregate = maxFiles * MAX_OFFER_FILE_BYTES
): string | null {
  if (files.length > maxFiles) return `Choose at most ${maxFiles} files.`;
  if (files.some(file => !OFFER_FILE_ACCEPT.split(",").includes(file.type)))
    return "Choose JPEG, PNG, WebP or PDF files only.";
  if (files.some(file => !file.size || file.size > MAX_OFFER_FILE_BYTES))
    return "Each file must be non-empty and at most 5 MiB.";
  if (files.reduce((size, file) => size + file.size, 0) > aggregate)
    return "Source files must total at most 8 MiB.";
  return null;
}
export async function readOfferFile(file: File): Promise<OfferFile> {
  const error = fileSelectionError([file], 1);
  if (error) throw new Error(error);
  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () =>
      reject(
        new Error(
          "File could not be read. Keep the file selected and try explicitly again."
        )
      );
    reader.onabort = () => reject(new Error("File read cancelled."));
    reader.onload = () => {
      const value = reader.result;
      if (typeof value !== "string" || !value.includes(","))
        reject(new Error("File could not be read."));
      else resolve(value.slice(value.indexOf(",") + 1));
    };
    reader.readAsDataURL(file);
  });
  return {
    fileName: file.name,
    mimeType: file.type as OfferFile["mimeType"],
    base64,
  };
}
