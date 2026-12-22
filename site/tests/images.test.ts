import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareImage } from '../src/core/images';

const png = [137, 80, 78, 71, 13, 10, 26, 10];
const webp = [82, 73, 70, 70, 24, 0, 0, 0, 87, 69, 66, 80];
const maxBytes = 1024 * 1024;
const prefix = 'assets/2026/test/uid-img-1';

afterEach(() => vi.unstubAllGlobals());

describe('screenshot preprocessing', () => {
  it.each([
    { signature: png, suffix: '.png', type: 'image/png' },
    { signature: webp, suffix: '.webp', type: 'image/webp' },
    { signature: [255, 216, 255], suffix: '.jpg', type: 'image/jpeg' },
  ])('preserves the bytes and type of small $type screenshots', async ({ signature, suffix, type }) => {
    const input = new File([new Uint8Array(signature)], 'original.bin', { type });
    const result = await prepareImage(input, prefix);
    expect(result).toEqual({ path: prefix + suffix, blob: input, name: 'original.bin' });
    const withoutType = await prepareImage(new File([input], input.name), prefix);
    expect(withoutType.blob.type).toBe(type);
  });

  it('rejects SVG, disguised files, and an unsafe output path', async () => {
    for (const type of ['image/svg+xml', 'image/png', '']) {
      await expect(prepareImage(new File(['<svg/>'], 'unsafe.svg', { type }), prefix)).rejects.toThrow('不支持 SVG');
    }
    await expect(prepareImage(new File([new Uint8Array(png)], 'file.png'), '../oops')).rejects.toThrow('路径无效');
  });

  it('scales large input to width 1400 or less and shrinks again to fit the byte budget', async () => {
    const close = vi.fn();
    const bitmap = { width: 2800, height: 1600, close };
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap));
    const drawImage = vi.fn();
    const encodings: { width: number; height: number; mime: string }[] = [];
    const canvas = {
      width: 0, height: 0,
      getContext: () => ({ drawImage }),
      toBlob(callback: BlobCallback, type: string) {
        encodings.push({ width: this.width, height: this.height, mime: type });
        const size = encodings.length === 1 ? maxBytes * 2 : maxBytes / 2;
        callback(new Blob([new Uint8Array(size)], { type }));
      },
    };
    vi.stubGlobal('document', { createElement: vi.fn().mockReturnValue(canvas) });
    const input = new File([new Uint8Array(webp), new Uint8Array(maxBytes)], 'original.webp', { type: 'image/webp' });
    const result = await prepareImage(input, prefix);
    expect(result.path).toBe(prefix + '.webp');
    expect(result.blob.size).toBeLessThanOrEqual(maxBytes);
    expect(encodings[0]).toEqual({ width: 1400, height: 800, mime: 'image/webp' });
    expect(encodings[1]!.width).toBeLessThan(1400);
    expect(encodings[1]!.mime).toBe('image/webp');
    expect(drawImage).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(1);
  });
});
