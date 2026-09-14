import { ConfigService } from '@nestjs/config';
import { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';

/**
 * '*' selects public, non-credentialed CORS, even alongside explicit origins.
 * This mode does not support browser credentials: 'include'. Credentialed
 * browsers must use an explicit origin allowlist instead.
 */
export function createCorsOptions(config: ConfigService): CorsOptions {
  const configuredOrigins = config
    .get<string>('CORS_ALLOWED_ORIGINS', '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  if (configuredOrigins.includes('*')) {
    return { origin: '*', credentials: false };
  }

  return {
    origin: (
      requestOrigin: string | undefined,
      callback: (err: Error | null, allow?: boolean | string) => void,
    ) => {
      if (!requestOrigin) {
        // Continue normal server-to-server handling without adding CORS headers.
        callback(null, false);
        return;
      }
      if (requestOrigin === 'null') {
        callback(null, false);
        return;
      }
      if (configuredOrigins.includes(requestOrigin)) {
        callback(null, requestOrigin);
        return;
      }
      // Dev convenience: any localhost / 127.0.0.1 port
      if (
        process.env.NODE_ENV !== 'production' &&
        /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(requestOrigin)
      ) {
        callback(null, requestOrigin);
        return;
      }
      callback(null, false);
    },
    credentials: true,
  };
}
