import { createHealthService } from '../services/health.service.js';
import { asyncHandler } from '../utils/async-handler.js';

/**
 * Creates health and readiness HTTP controllers delegating to the health service layer.
 *
 * @param {object} dependencies
 * @param {() => Promise<{ connected: boolean, latencyMs: number }>} dependencies.checkDatabase
 */
export function createHealthController({ checkDatabase }) {
  const healthService = createHealthService({ checkDatabase });

  /**
   * GET /api/health
   * Liveness probe confirming the application process is running.
   */
  const getHealth = (req, res) => {
    const liveness = healthService.getLivenessStatus();
    res.status(200).json({
      success: true,
      ...liveness,
      requestId: req.requestId
    });
  };

  /**
   * GET /api/ready
   * Readiness probe verifying database connectivity without exposing credentials or URLs.
   */
  const getReadiness = asyncHandler(async (req, res) => {
    const readiness = await healthService.getReadinessStatus();

    if (!readiness.isReady) {
      return res.status(503).json({
        success: false,
        status: readiness.status,
        message: 'Application dependencies are not ready to serve traffic',
        checks: readiness.checks,
        requestId: req.requestId
      });
    }

    return res.status(200).json({
      success: true,
      status: readiness.status,
      checks: readiness.checks,
      requestId: req.requestId
    });
  });

  return {
    getHealth,
    getReadiness
  };
}
