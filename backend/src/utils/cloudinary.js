import crypto from 'node:crypto';
import { AppError } from './app-error.js';

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp'
]);

export const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

/**
 * Inspects binary magic-byte file headers to determine the true image format.
 * Never trusts file extensions or client-supplied Content-Type headers alone.
 *
 * Supported signatures:
 * - JPEG: FF D8 FF
 * - PNG:  89 50 4E 47 0D 0A 1A 0A
 * - WEBP: "RIFF" (bytes 0..3) + "WEBP" (bytes 8..11)
 *
 * @param {Buffer} buffer
 * @returns {'image/jpeg' | 'image/png' | 'image/webp' | null}
 */
export function detectImageMimeFromMagicBytes(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    return null;
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WEBP: RIFF....WEBP
  const riffHeader = buffer.subarray(0, 4).toString('ascii');
  const webpHeader = buffer.subarray(8, 12).toString('ascii');
  if (riffHeader === 'RIFF' && webpHeader === 'WEBP') {
    return 'image/webp';
  }

  return null;
}

/**
 * Decodes a base64 or data-URI image payload, enforces size limits, and verifies
 * that its binary magic bytes match an allowed image format (JPEG, PNG, or WEBP).
 *
 * @param {string} rawBase64Input
 * @param {string} [declaredMimeType]
 * @returns {{ buffer: Buffer, detectedMimeType: string, byteLength: number }}
 */
export function validateAndDecodeImageBuffer(rawBase64Input, declaredMimeType) {
  if (typeof rawBase64Input !== 'string' || rawBase64Input.trim().length === 0) {
    throw new AppError('Image file content is required', 400, {
      code: 'IMAGE_CONTENT_MISSING'
    });
  }

  let base64Payload = rawBase64Input.trim();
  const dataUriMatch = base64Payload.match(/^data:([^;]+);base64,(.+)$/i);
  if (dataUriMatch) {
    if (!declaredMimeType) {
      declaredMimeType = dataUriMatch[1].toLowerCase();
    }
    base64Payload = dataUriMatch[2];
  }

  if (declaredMimeType && !ALLOWED_IMAGE_MIME_TYPES.has(declaredMimeType.toLowerCase())) {
    throw new AppError(
      'Unsupported image format. Only JPEG, PNG, and WEBP images are permitted',
      400,
      { code: 'UNSUPPORTED_IMAGE_MIME' }
    );
  }

  const buffer = Buffer.from(base64Payload, 'base64');

  if (buffer.length === 0) {
    throw new AppError('Decoded image payload is empty', 400, {
      code: 'EMPTY_IMAGE_PAYLOAD'
    });
  }

  if (buffer.length > MAX_IMAGE_SIZE_BYTES) {
    throw new AppError('Image size exceeds the 5 MB maximum limit', 400, {
      code: 'IMAGE_TOO_LARGE'
    });
  }

  const detectedMimeType = detectImageMimeFromMagicBytes(buffer);
  if (!detectedMimeType) {
    throw new AppError(
      'Invalid image binary signature. File content does not match a valid JPEG, PNG, or WEBP image',
      400,
      { code: 'INVALID_IMAGE_MAGIC_BYTES' }
    );
  }

  if (declaredMimeType && declaredMimeType.toLowerCase() !== detectedMimeType) {
    throw new AppError(
      `Declared image MIME type (${declaredMimeType}) does not match actual binary format (${detectedMimeType})`,
      400,
      { code: 'IMAGE_MIME_MISMATCH' }
    );
  }

  return {
    buffer,
    detectedMimeType,
    byteLength: buffer.length
  };
}

/**
 * Validates that an image URL points exclusively to a trusted HTTPS Cloudinary asset
 * and has a supported image extension (`.jpg`, `.jpeg`, `.png`, `.webp`).
 * Rejects arbitrary external image hosts, non-HTTPS URLs, and unsupported extensions.
 *
 * @param {string} imageUrl
 * @param {string} [configuredCloudName]
 * @returns {string}
 */
export function validateTrustedCloudinaryUrl(imageUrl, configuredCloudName) {
  let parsed;
  try {
    parsed = new URL(imageUrl);
  } catch {
    throw new AppError('Product image URL must be a valid URL', 400, {
      code: 'INVALID_IMAGE_URL'
    });
  }

  if (parsed.protocol !== 'https:' || parsed.hostname !== 'res.cloudinary.com') {
    throw new AppError(
      'Arbitrary external image URLs are forbidden; product images must be hosted on https://res.cloudinary.com',
      400,
      { code: 'UNTRUSTED_IMAGE_HOST' }
    );
  }

  if (
    configuredCloudName &&
    !parsed.pathname.startsWith(`/${configuredCloudName}/image/upload/`)
  ) {
    throw new AppError(
      'Product image URL does not belong to the configured Cloudinary cloud account',
      400,
      { code: 'UNTRUSTED_CLOUDINARY_ACCOUNT' }
    );
  }

  if (!/\.(jpe?g|png|webp)$/i.test(parsed.pathname)) {
    throw new AppError(
      'Product image URL must reference a supported image format (.jpg, .jpeg, .png, or .webp)',
      400,
      { code: 'UNSUPPORTED_IMAGE_EXTENSION' }
    );
  }

  return parsed.toString();
}

/**
 * Checks whether Cloudinary server-side credentials are configured in the environment.
 *
 * @param {object} env
 * @returns {boolean}
 */
export function isCloudinaryConfigured(env) {
  return Boolean(
    env?.CLOUDINARY_CLOUD_NAME &&
      env?.CLOUDINARY_API_KEY &&
      env?.CLOUDINARY_API_SECRET
  );
}

/**
 * Creates the server-side Cloudinary media storage service boundary.
 * Never fakes uploads when credentials are absent; fails safely with 503.
 *
 * @param {object} env
 */
export function createCloudinaryMediaService(env) {
  /**
   * Validates and uploads a base64-encoded image buffer to Cloudinary using
   * signed server-side credentials.
   *
   * @param {{ fileBase64: string, mimeType?: string, folder?: string }} input
   * @returns {Promise<{ imageUrl: string, publicId: string }>}
   */
  async function uploadProductImage({ fileBase64, mimeType, folder = 'codealpha_products' }) {
    // 1. Always validate binary magic bytes and size first
    const { buffer, detectedMimeType } = validateAndDecodeImageBuffer(
      fileBase64,
      mimeType
    );

    // 2. Verify Cloudinary credentials are present (never fake an upload)
    if (!isCloudinaryConfigured(env)) {
      throw new AppError(
        'Cloudinary media storage is not configured in this environment. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET to enable direct binary uploads.',
        503,
        { code: 'CLOUDINARY_NOT_CONFIGURED' }
      );
    }

    const timestamp = Math.floor(Date.now() / 1000);
    const paramsToSign = `folder=${folder}&timestamp=${timestamp}${env.CLOUDINARY_API_SECRET}`;
    const signature = crypto.createHash('sha1').update(paramsToSign, 'utf8').digest('hex');

    const dataUri = `data:${detectedMimeType};base64,${buffer.toString('base64')}`;
    const formData = new URLSearchParams({
      file: dataUri,
      api_key: env.CLOUDINARY_API_KEY,
      timestamp: String(timestamp),
      folder,
      signature
    });

    const uploadEndpoint = `https://api.cloudinary.com/v1_1/${env.CLOUDINARY_CLOUD_NAME}/image/upload`;

    let response;
    try {
      response = await fetch(uploadEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: formData.toString(),
        signal: AbortSignal.timeout(10000)
      });
    } catch {
      throw new AppError('Cloudinary upload request timed out or failed to connect', 502, {
        code: 'CLOUDINARY_UPSTREAM_ERROR'
      });
    }

    if (!response.ok) {
      throw new AppError('Cloudinary rejected the image upload request', 502, {
        code: 'CLOUDINARY_UPLOAD_REJECTED'
      });
    }

    const payload = await response.json();
    if (!payload?.secure_url || !payload?.public_id) {
      throw new AppError('Invalid response received from Cloudinary media service', 502, {
        code: 'CLOUDINARY_INVALID_RESPONSE'
      });
    }

    return {
      imageUrl: payload.secure_url,
      publicId: payload.public_id
    };
  }

  return {
    uploadProductImage
  };
}
