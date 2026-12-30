interface CompressedImage {
  dataUrl: string;
  width: number;
  height: number;
}

const MAX_FILE_BYTES = 30 * 1024 * 1024;
const MAX_DIMENSION = 1400;
const JPEG_QUALITY = 0.82;

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not read that image. Try a JPEG or PNG photo.'));
    img.src = url;
  });
}

/**
 * Turn a receipt photo into a compressed JPEG data URL.
 * Longest side is capped at 1400px so receipts stay legible while keeping
 * IndexedDB, backups and PDFs reasonably small.
 */
export async function compressReceiptImage(file: File): Promise<CompressedImage> {
  const type = (file.type || '').toLowerCase();
  const name = (file.name || '').toLowerCase();
  const looksLikeImage = type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif|gif|bmp)$/.test(name);
  if (!looksLikeImage) {
    throw new Error('Choose an image file (a photo or scan of the receipt).');
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new Error('That image is larger than 30 MB. Try a smaller photo or screenshot.');
  }

  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const naturalWidth = img.naturalWidth;
    const naturalHeight = img.naturalHeight;
    if (!naturalWidth || !naturalHeight) {
      throw new Error('Could not read that image. Try a JPEG or PNG photo.');
    }
    const scale = Math.min(1, MAX_DIMENSION / Math.max(naturalWidth, naturalHeight));
    const width = Math.max(1, Math.round(naturalWidth * scale));
    const height = Math.max(1, Math.round(naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This device could not prepare the receipt image.');
    // White background protects against transparent PNGs turning black in JPEG.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
    if (!dataUrl.startsWith('data:image/jpeg')) {
      throw new Error('Could not convert that image. Try a JPEG or PNG photo.');
    }
    return { dataUrl, width, height };
  } finally {
    URL.revokeObjectURL(url);
  }
}
