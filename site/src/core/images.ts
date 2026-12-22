import { isSafePath } from './github';
import type { Attachment } from './types';

const MAX_BYTES = 1024 * 1024;
const MAX_WIDTH = 1400;
const MAX_HEIGHT = 8192;
const MAX_PIXELS = 8_000_000;
const FORMATS = { 'image/png': 'png', 'image/webp': 'webp', 'image/jpeg': 'jpg' } as const;
type Format = keyof typeof FORMATS;

function matches(bytes: Uint8Array, offset: number, signature: number[]): boolean {
  return signature.every((value, index) => value === bytes[offset + index]);
}

async function imageType(file: File): Promise<Format> {
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const detected = matches(bytes, 0, [137, 80, 78, 71, 13, 10, 26, 10]) ? 'image/png'
    : matches(bytes, 0, [82, 73, 70, 70]) && matches(bytes, 8, [87, 69, 66, 80]) ? 'image/webp'
    : matches(bytes, 0, [255, 216, 255]) ? 'image/jpeg' : undefined;
  if (!detected || (file.type && file.type !== detected)) {
    throw new Error('仅支持有效的 PNG、WebP 或 JPEG 截图（不支持 SVG）。');
  }
  return detected;
}

interface DecodedImage {
  image: CanvasImageSource;
  width: number;
  height: number;
  close(): void;
}

async function decode(blob: Blob): Promise<DecodedImage> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    return { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
  }
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return { image, width: image.naturalWidth, height: image.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

function encode(canvas: HTMLCanvasElement, type: Format): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob || blob.type !== type || !blob.size) {
        reject(new Error('浏览器无法以截图原格式导出，请更换图片或浏览器。'));
      } else {
        resolve(blob);
      }
    }, type, type === 'image/png' ? undefined : 0.88);
  });
}

export async function prepareImage(file: File, pathPrefix: string): Promise<Attachment> {
  if (!isSafePath(pathPrefix)) throw new Error('截图保存路径无效。');
  const type = await imageType(file);
  const path = `${pathPrefix}.${FORMATS[type]}`;
  const original = file.type === type ? file : file.slice(0, file.size, type);
  if (original.size <= MAX_BYTES) return { path, name: file.name, blob: original };

  let decoded: DecodedImage;
  try {
    decoded = await decode(original);
  } catch {
    throw new Error('无法解码截图，请检查文件是否损坏。');
  }

  const canvas = document.createElement('canvas');
  try {
    const { width, height, image } = decoded;
    if (width < 1 || height < 1) throw new Error('截图的尺寸无效。');
    let scale = Math.min(1, MAX_WIDTH / width, MAX_HEIGHT / height, Math.sqrt(MAX_PIXELS / (width * height)));
    for (let attempt = 0; attempt < 12; attempt++) {
      canvas.width = Math.max(1, Math.floor(width * scale));
      canvas.height = Math.max(1, Math.floor(height * scale));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('浏览器无法处理截图。');
      context.imageSmoothingQuality = 'high';
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await encode(canvas, type);
      if (blob.size <= MAX_BYTES) return { path, name: file.name, blob };
      if (canvas.width === 1 && canvas.height === 1) break;
      scale *= Math.max(0.25, Math.min(0.85, 0.95 * Math.sqrt(MAX_BYTES / blob.size)));
    }
    throw new Error('截图缩小后仍超过 1 MB，请手动压缩后再试。');
  } finally {
    decoded.close();
    canvas.width = canvas.height = 0;
  }
}
