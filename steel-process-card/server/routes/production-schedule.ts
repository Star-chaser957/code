import type { FastifyPluginAsync } from 'fastify';
import { requireAuth } from '../auth';
import { repository } from '../db/repository';
import type {
  ProductionProgressUpdateRequest,
  ProductionScheduleFilters,
} from '../../shared/types';

export const productionScheduleRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/', async (request, reply) => {
    const user = await requireAuth(request, reply);
    if (!user) {
      return;
    }
    return repository.getProductionSchedule(request.query as ProductionScheduleFilters, user);
  });

  fastify.put('/progress', async (request, reply) => {
    const user = await requireAuth(request, reply);
    if (!user) {
      return;
    }
    return repository.updateProductionProgress(
      request.body as ProductionProgressUpdateRequest,
      user,
      request.ip,
    );
  });
};
