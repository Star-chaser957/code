import type { FastifyPluginAsync } from 'fastify';
import { requireAdmin, requireAuth } from '../auth';
import { repository } from '../db/repository';
import { parseHeatTreatmentWorkbook } from '../services/heat-treatment-import';
import type { HeatTreatmentRecipeUpdateRequest } from '../../shared/types';

export const heatTreatmentRecipeRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/', async (request, reply) => {
    const user = await requireAuth(request, reply);
    if (!user) {
      return;
    }
    const { keyword = '', material = '', standardNo = '', includeInactive = '' } = request.query as {
      keyword?: string;
      material?: string;
      standardNo?: string;
      includeInactive?: string;
    };
    return {
      items: repository.listHeatTreatmentRecipes({
        keyword,
        material,
        standardNo,
        includeInactive: user.role === 'admin' && includeInactive === 'true',
      }),
    };
  });

  fastify.post('/import', async (request, reply) => {
    const user = await requireAdmin(request, reply);
    if (!user) {
      return;
    }
    const body = request.body;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      reply.code(400);
      return { message: '请选择有效的 XLSX 文件。' };
    }
    const fileNameHeader = request.headers['x-file-name'];
    const fileName = decodeURIComponent(Array.isArray(fileNameHeader) ? fileNameHeader[0] ?? '' : fileNameHeader ?? '');
    if (!fileName.toLowerCase().endsWith('.xlsx')) {
      reply.code(400);
      return { message: '当前仅支持 XLSX 格式的热处理标准工艺表。' };
    }

    const recipes = await parseHeatTreatmentWorkbook(body);
    if ((request.query as { preview?: string }).preview === 'true') {
      return { items: recipes };
    }
    return {
      summary: await repository.replaceHeatTreatmentRecipes(recipes, user, request.ip),
    };
  });

  fastify.post('/', async (request, reply) => {
    const user = await requireAdmin(request, reply);
    if (!user) return;
    return { item: await repository.updateHeatTreatmentRecipe('', request.body as HeatTreatmentRecipeUpdateRequest, user, request.ip) };
  });

  fastify.get('/:id/versions', async (request, reply) => {
    const user = await requireAuth(request, reply);
    if (!user) return;
    return { items: repository.getHeatTreatmentRecipeVersions((request.params as { id: string }).id) };
  });

  fastify.put('/:id', async (request, reply) => {
    const user = await requireAdmin(request, reply);
    if (!user) {
      return;
    }
    const { id } = request.params as { id: string };
    const item = await repository.updateHeatTreatmentRecipe(
      id,
      request.body as HeatTreatmentRecipeUpdateRequest,
      user,
      request.ip,
    );
    return { item };
  });
  fastify.put('/:id/active', async (request, reply) => {
    const user = await requireAdmin(request, reply);
    if (!user) return;
    const body = request.body as { active?: boolean };
    if (typeof body?.active !== 'boolean') return reply.code(400).send({ message: '请指定启用状态。' });
    return repository.setHeatTreatmentRecipeActive((request.params as { id: string }).id, body.active, user, request.ip);
  });
};
