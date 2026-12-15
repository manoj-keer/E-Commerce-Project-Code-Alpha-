/**
 * Service layer for application liveness and readiness evaluations.
 */
export function createHealthService({ checkDatabase }) {
  /**
   * Returns current process liveness state.
   */
  function getLivenessStatus() {
    return {
      status: 'UP',
      service: 'codealpha-ecommerce-backend',
      timestamp: new Date().toISOString()
    };
  }

  /**
   * Evaluates readiness of critical infrastructure dependencies (PostgreSQL pool).
   */
  async function getReadinessStatus() {
    const dbCheck = await checkDatabase();
    const isReady = Boolean(dbCheck?.connected);

    return {
      isReady,
      status: isReady ? 'READY' : 'NOT_READY',
      checks: {
        database: isReady ? 'UP' : 'DOWN'
      }
    };
  }

  return {
    getLivenessStatus,
    getReadinessStatus
  };
}
