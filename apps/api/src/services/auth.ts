import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { Request, Response, NextFunction } from 'express';
import type { Role } from '@krikbuzz/shared';
import type { AppConfig } from '../config.js';
import type { Repositories } from '../db/repositories.js';
import { logger } from '../logger.js';

export interface AuthTokenPayload {
  sub: string;
  email: string;
  name: string;
  role: Role;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthTokenPayload;
    }
  }
}

export class AuthService {
  constructor(
    private readonly config: AppConfig,
    private readonly repos: Repositories,
  ) {}

  async hashPassword(password: string): Promise<string> {
    return bcrypt.hash(password, 10);
  }

  async verifyPassword(password: string, hash: string): Promise<boolean> {
    return bcrypt.compare(password, hash);
  }

  signToken(user: { id: string; email: string; name: string; role: Role }): string {
    const payload: AuthTokenPayload = {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    };
    return jwt.sign(payload, this.config.jwtSecret, {
      expiresIn: this.config.jwtExpiresIn as jwt.SignOptions['expiresIn'],
    });
  }

  verifyToken(token: string): AuthTokenPayload {
    const decoded = jwt.verify(token, this.config.jwtSecret) as AuthTokenPayload;
    if (!decoded.sub || !decoded.role) {
      throw new Error('Invalid token payload');
    }
    return decoded;
  }

  async seedAdmin(): Promise<void> {
    const existing = await this.repos.findUserByEmail(this.config.adminEmail);
    if (existing) {
      return;
    }
    const passwordHash = await this.hashPassword(this.config.adminPassword);
    await this.repos.createUser({
      email: this.config.adminEmail,
      passwordHash,
      name: this.config.adminName,
      role: 'admin',
    });
    logger.info('Seeded admin account', { email: this.config.adminEmail });
  }

  requireAuth = (req: Request, res: Response, next: NextFunction): void => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const token = header.slice('Bearer '.length).trim();
    if (!token) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    try {
      req.user = this.verifyToken(token);
      next();
    } catch {
      res.status(401).json({ error: 'Invalid or expired token' });
    }
  };

  optionalAuth = (req: Request, _res: Response, next: NextFunction): void => {
    const header = req.headers.authorization;
    if (header && header.startsWith('Bearer ')) {
      const token = header.slice('Bearer '.length).trim();
      if (token) {
        try {
          req.user = this.verifyToken(token);
        } catch {
          // Ignore invalid optional token
        }
      }
    }
    next();
  };

  requireRole = (role: Role) => {
    return (req: Request, res: Response, next: NextFunction): void => {
      if (!req.user) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }
      if (req.user.role !== role) {
        res.status(403).json({ error: `Forbidden: requires ${role} role` });
        return;
      }
      next();
    };
  };
}
