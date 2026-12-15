import { Router } from 'express';
import { createHealthController } from '../controllers/health.controller.js';

/**
 * Builds the health & readiness router (`/api/health` and `/api/ready`).
 *
 * @param {object} dependencies
 * @param {() => Promise<{ connected: boolean, latencyMs: number }>} dependencies.checkDatabase
 * @returns {import('express').Router}
 */
export function createHealthRouter({ checkDatabase }) {
  const router = Router();
  const healthController = createHealthController({ checkDatabase });

  router.get('/health', healthController.getHealth);
  router.get('/ready', healthController.getReadiness);

  return router;
}
