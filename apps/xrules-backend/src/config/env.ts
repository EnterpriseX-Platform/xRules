import { createHmac } from 'node:crypto';
import dotenv from 'dotenv';
dotenv.config();

// Without a secret of its own the refresh token gets one made from JWT_SECRET: the text below is published, and whoever knows
// the secret of refresh tokens can sign in as anybody. It is used only where JWT_SECRET is not set either (development).
const refreshSecret = () => process.env.JWT_REFRESH_SECRET
  || (process.env.JWT_SECRET ? createHmac('sha256', process.env.JWT_SECRET).update('xrules-refresh-token').digest('hex') : 'xrules-refresh-secret-key-change-in-production');

export const env = {
  port: parseInt(process.env.PORT || '4000', 10),
  databaseUrl: process.env.DATABASE_URL || 'postgresql://xrules:xrules_secret@localhost:5461/xrulesdb',
  jwtSecret: process.env.JWT_SECRET || 'xrules-shared-secret-key-change-in-production-min32',
  jwtRefreshSecret: refreshSecret(),
  // Access tokens last 1 hour by default — refresh tokens last 30 days.
  // These are accepted by jsonwebtoken's expiresIn (e.g. '15m', '1h', '7d').
  jwtTtl: process.env.JWT_TTL || '1h',
  jwtRefreshTtl: process.env.JWT_REFRESH_TTL || '30d',
  engineHubUrl: process.env.ENGINE_HUB_URL || 'http://localhost:50051',
  nodeEnv: process.env.NODE_ENV || 'development',
} as const;
