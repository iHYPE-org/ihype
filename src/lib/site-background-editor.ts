import { profileMicrositeThemePalettes } from '@/lib/profile-design';
import type { SiteConfig } from '@/lib/profile-site';

const rgb = (hex: string) => [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255);

function lum(channels: number[]) {
  return channels.reduce((sum, color, i) => {
    const linear = color <= .04045 ? color / 12.92 : ((color + .055) / 1.055) ** 2.4;
    return sum + linear * [.2126, .7152, .0722][i];
  }, 0);
}

export function siteArtworkContrast(theme: SiteConfig['theme'], overlay = 87) {
  const palette = profileMicrositeThemePalettes[theme];
  const base = rgb(palette.background);
  // Match the background image opacity in site.css. Black and white bound
  // the luminance of any pixel, including after cropping.
  return Math.min(...[0, 1].flatMap(pixel => {
    const backdrop = lum(base.map(channel => (channel * overlay + pixel * (100 - overlay)) / 100));
    return [palette.ink, palette.muted].map(color => {
      const text = lum(rgb(color));
      return (Math.max(backdrop, text) + .05) / (Math.min(backdrop, text) + .05);
    });
  }));
}

export async function compressSiteGraphic(file: File): Promise<File> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) return file;
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const scale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
      if (scale === 1 && file.size <= 480 * 1024) return file;
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d');
      if (!context) return file;
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', .85));
      if (!blob || blob.type !== 'image/webp' || (scale === 1 && blob.size >= file.size)) return file;
      return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.webp', { type: blob.type });
    } finally {
      bitmap.close();
    }
  } catch {
    return file;
  }
}
