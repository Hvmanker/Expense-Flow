import { Request, Response } from 'express';
import { z } from 'zod';
import { SyncPushPayloadSchema } from '@expenseflow/shared-types';
import { SyncService } from './sync.service.js';

const SyncPullRequestSchema = z.object({
  lastSyncTimestamp: z
    .string()
    .refine((val) => val === '' || !Number.isNaN(Date.parse(val)), {
      message: 'lastSyncTimestamp must be a valid ISO timestamp',
    })
    .optional(),
});

export class SyncController {
  private service = new SyncService();

  push = async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ success: false, error: 'Unauthorized user session' });
        return;
      }

      const parsed = SyncPushPayloadSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ success: false, error: 'Invalid sync push payload', details: parsed.error.format() });
        return;
      }

      const result = await this.service.processPushChanges(userId, parsed.data.changes);
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message || 'Internal server error' });
    }
  };

  pull = async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ success: false, error: 'Unauthorized user session' });
        return;
      }

      const parsed = SyncPullRequestSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ success: false, error: 'Invalid lastSyncTimestamp', details: parsed.error.format() });
        return;
      }

      const result = await this.service.getPullDeltas(userId, parsed.data.lastSyncTimestamp || '');
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message || 'Internal server error' });
    }
  };

  status = async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ success: false, error: 'Unauthorized user session' });
        return;
      }

      const result = await this.service.getSyncStatus(userId);
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message || 'Internal server error' });
    }
  };
}
