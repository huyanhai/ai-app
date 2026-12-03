import { generationMediaUrl } from "./api";

export async function downloadGenerationMedia(url: string, filename: string) {
  const response = await fetch(generationMediaUrl(url));
  if (!response.ok) throw new Error("图片下载失败，请稍后重试");
  const objectUrl = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}
