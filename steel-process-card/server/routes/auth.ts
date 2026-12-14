import { z } from 'zod';
import type { FastifyPluginAsync } from 'fastify';
import type { LoginRequest, UserOwnPasswordChangeRequest } from '../../shared/types';
import { getBearerToken, requireAuth } from '../auth';
import { repository } from '../db/repository';

const loginSchema = z.object({
  username: z.string().trim().min(1),
  password: z.string().min(1),
});

export const authRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post('/desktop-ticket', async (request, reply) => {
    reply.header('Cache-Control','no-store');
    const user=await requireAuth(request,reply);
    if(!user)return;
    const {target}=z.object({target:z.string().max(128)}).parse(request.body);
    return repository.issueDesktopTicket(user,getBearerToken(request)!,target);
  });

  fastify.post('/desktop-exchange', async (request, reply) => {
    reply.header('Cache-Control','no-store');
    const parsed=z.object({ticket:z.string().regex(/^[a-f0-9]{64}$/)}).safeParse(request.body);
    const result=parsed.success ? await repository.exchangeDesktopTicket(parsed.data.ticket,request.ip) : null;
    if(!result)return reply.code(401).send({message:'链接已失效或待办已变更，请从桌面助手重新打开。'});
    return result;
  });

  fastify.post('/login', async (request, reply) => {
    const payload = loginSchema.parse(request.body as LoginRequest);

    try {
      const session = await repository.login(payload.username, payload.password, request.ip);

      if (!session) {
        reply.code(401);
        return { message: '账号或密码错误，请重新输入。' };
      }

      return session;
    } catch (error) {
      reply.code(401);
      return {
        message: error instanceof Error ? error.message : '登录失败，请稍后再试。',
      };
    }
  });

  fastify.get('/me', async (request, reply) => {
    const user = await requireAuth(request, reply);
    if (!user) {
      return;
    }

    return { user };
  });

  fastify.post('/logout', async (request, reply) => {
    const user = await requireAuth(request, reply);
    if (!user) {
      return;
    }

    const token = getBearerToken(request);
    if (token) {
      await repository.logout(token, user, request.ip);
    }

    return { success: true };
  });

  fastify.post('/password', async (request, reply) => {
    const user = await requireAuth(request, reply);
    if (!user) {
      return;
    }

    try {
      const payload = request.body as UserOwnPasswordChangeRequest;
      return await repository.changeOwnPassword(payload, user, request.ip);
    } catch (error) {
      reply.code(400);
      return {
        message: error instanceof Error ? error.message : '修改密码失败，请稍后再试。',
      };
    }
  });
};
