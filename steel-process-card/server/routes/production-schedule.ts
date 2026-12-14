import type { FastifyPluginAsync } from 'fastify';
import { requireAuth } from '../auth';
import { repository } from '../db/repository';
import type {
  ProductionProgressUpdateRequest,
  ProductionScheduleFilters,
} from '../../shared/types';

export const productionScheduleRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook('onError', async (request,reply,error) => {
    if (error.statusCode !== 409) return;
    const actor = await requireAuth(request,reply);
    if (actor) repository.recordConflict((request.body as ProductionProgressUpdateRequest).cardId,actor,request.ip);
  });
  fastify.get('/', async (request, reply) => {
    const user = await requireAuth(request, reply);
    if (!user) {
      return;
    }
    return repository.getProductionSchedule(request.query as ProductionScheduleFilters, user);
  });

  fastify.get('/history', async (request, reply) => {
    if (!await requireAuth(request, reply)) return;
    return repository.scheduleHistory(String((request.query as {keyword?:string}).keyword ?? ''));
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
